"""Institutional holders from SEC's 13F data sets (docs/sec.md): the parser on small synthetic
ZIPs (amendments, notices, options, units, period choice, layout drift, ZIP safety), the streaming
download, the ingest job, the CUSIP lookup, the payload math, the routes and the MCP tool. SEC is
always a fake: `send` for pages and JSON, `open_stream` for the ZIPs."""

import asyncio
import errno
import http.client
import io
import tempfile
import threading
import time
import zipfile
from collections.abc import Callable, Iterator, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcpkit import call, data, new_token
from multiuser import Multi
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session
from test_sec_insiders import NOW, UA, Sec, Time

from tickerglass_api import models as m
from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.providers.base import ProviderError, UpstreamUnavailable
from tickerglass_api.services.screener.lease import Lease
from tickerglass_api.services.sec import f13
from tickerglass_api.services.sec.client import LocalDiskError, SecClient, _Limiter
from tickerglass_api.services.sec.config import (
    holders_enabled,
    save_holders,
    save_user_agent,
)
from tickerglass_api.services.sec.cusip import (
    check_digit,
    extract_cusips,
    is_common_class,
    normalize_name,
    valid_cusip,
)
from tickerglass_api.services.sec.holders import HoldersService
from tickerglass_api.services.sec.holders_job import HoldersJob
from tickerglass_api.settings import Settings

AAPL = "037833100"
MSFT = "594918104"
TSLA = "88160R101"
PAGE = f13.PAGE_URL
BASE = "https://www.sec.gov/files/structureddata/data/form-13f-data-sets/"
CUR_ZIP = "01sep2026-30nov2026_form13f.zip"
PREV_ZIP = "01jun2026-31aug2026_form13f.zip"
SUB_H = ["ACCESSION_NUMBER", "FILING_DATE", "SUBMISSIONTYPE", "CIK", "PERIODOFREPORT"]
COV_H = ["ACCESSION_NUMBER", "ISAMENDMENT", "AMENDMENTTYPE", "FILINGMANAGER_NAME"]
INFO_H = [
    "ACCESSION_NUMBER",
    "INFOTABLE_SK",
    "NAMEOFISSUER",
    "TITLEOFCLASS",
    "CUSIP",
    "FIGI",
    "VALUE",
    "SSHPRNAMT",
    "SSHPRNAMTTYPE",
    "PUTCALL",
]

Row = Sequence[Any]


def tsv(header: Sequence[str], rows: Sequence[Row]) -> bytes:
    lines = ["\t".join(header)] + ["\t".join(str(c) for c in r) for r in rows]
    return ("\n".join(lines) + "\n").encode()


def pos(
    acc: str,
    cusip: str,
    shares: int,
    value: int = 0,
    *,
    issuer: str = "APPLE INC",
    title: str = "COM",
    kind: str = "SH",
    putcall: str = "",
) -> Row:
    return (acc, 1, issuer, title, cusip, "", value, shares, kind, putcall)


def make_zip(
    subs: Sequence[Row],
    covers: Sequence[Row],
    info: Sequence[Row],
    *,
    sub_header: Sequence[str] = SUB_H,
    info_header: Sequence[str] = INFO_H,
    extra: Mapping[str, bytes] | None = None,
) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("SUBMISSION.tsv", tsv(sub_header, subs))
        zf.writestr("COVERPAGE.tsv", tsv(COV_H, covers))
        zf.writestr("INFOTABLE.tsv", tsv(info_header, info))
        zf.writestr("OTHERMANAGER.tsv", b"ACCESSION_NUMBER\tNAME\n")
        for name, body in (extra or {}).items():
            zf.writestr(name, body)
    return buf.getvalue()


def current_zip() -> bytes:
    """Period 2026-09-30. A, B plain; C: original + restatement + two NEW HOLDINGS amendments
    (one older than the restatement); D only a notice; E a late filing for an older period; F
    holds only TSLA now; H files in the old unit (thousands)."""
    subs = [
        ("a1", "14-NOV-2026", "13F-HR", 1, "30-SEP-2026"),
        ("b1", "13-NOV-2026", "13F-HR", 2, "30-SEP-2026"),
        ("c1", "10-NOV-2026", "13F-HR", 3, "30-SEP-2026"),
        ("c0", "11-NOV-2026", "13F-HR/A", 3, "30-SEP-2026"),
        ("c2", "12-NOV-2026", "13F-HR/A", 3, "30-SEP-2026"),
        ("c3", "2026-11-14", "13F-HR/A", 3, "2026-09-30"),
        ("d1", "12-NOV-2026", "13F-NT", 4, "30-SEP-2026"),
        ("e1", "01-OCT-2026", "13F-HR", 5, "30-JUN-2026"),
        ("f1", "13-NOV-2026", "13F-HR", 6, "30-SEP-2026"),
        ("h1", "30-DEC-2022", "13F-HR", 8, "30-SEP-2026"),
        ("x1", "13-NOV-2026", "N-PORT", 9, "30-SEP-2026"),
    ]
    covers = [
        ("a1", "N", "", "ALPHA CAPITAL"),
        ("b1", "N", "", "BETA FUND LP"),
        ("c1", "N", "", "CHARLIE ADVISORS"),
        ("c0", "Y", "NEW HOLDINGS", "CHARLIE ADVISORS"),
        ("c2", "Y", "RESTATEMENT", "CHARLIE ADVISORS"),
        ("c3", "Y", "NEW HOLDINGS", "CHARLIE ADVISORS"),
        ("d1", "N", "", "DELTA NOTICE"),
        ("e1", "N", "", "ECHO LATE"),
        ("f1", "N", "", "FOXTROT"),
        ("h1", "N", "", "HOTEL OLD UNITS"),
    ]
    info = [
        pos("a1", AAPL, 1000, 200000),
        pos("a1", MSFT, 500, 150000, issuer="MICROSOFT CORP"),
        pos("b1", AAPL, 300, 60000),
        pos("b1", AAPL, 999, 1, putcall="Put"),
        pos("b1", MSFT, 40, 1, issuer="MICROSOFT CORP", kind="PRN"),
        pos("c1", AAPL, 100, 20000),
        pos("c0", MSFT, 9999, 1, issuer="MICROSOFT CORP"),
        pos("c2", AAPL, 150, 30000),
        pos("c3", MSFT, 70, 21000, issuer="MICROSOFT CORP"),
        pos("e1", AAPL, 7777, 1),
        pos("f1", TSLA, 10, 2500, issuer="TESLA INC"),
        pos("h1", TSLA, 4, 5, issuer="TESLA INC"),
        pos("h1", "BADCUSIP", 4, 5),
        pos("a1", AAPL, 0, 5),
    ]
    return make_zip(subs, covers, info)


def previous_zip() -> bytes:
    """Period 2026-06-30: A 800 (+MSFT 500), B 300, C 200, F 400 AAPL (closed since), G 50 AAPL
    (never filed again)."""
    subs = [
        ("pa", "14-AUG-2026", "13F-HR", 1, "30-JUN-2026"),
        ("pb", "13-AUG-2026", "13F-HR", 2, "30-JUN-2026"),
        ("pc", "12-AUG-2026", "13F-HR", 3, "30-JUN-2026"),
        ("pf", "12-AUG-2026", "13F-HR", 6, "30-JUN-2026"),
        ("pg", "12-AUG-2026", "13F-HR", 7, "30-JUN-2026"),
    ]
    covers = [
        ("pa", "N", "", "ALPHA CAPITAL"),
        ("pb", "N", "", "BETA FUND LP"),
        ("pc", "N", "", "CHARLIE ADVISORS"),
        ("pf", "N", "", "FOXTROT"),
        ("pg", "N", "", "GOLF GONE"),
    ]
    info = [
        pos("pa", AAPL, 800, 100000),
        pos("pa", MSFT, 500, 100000, issuer="MICROSOFT CORP"),
        pos("pb", AAPL, 300, 50000),
        pos("pc", AAPL, 200, 40000),
        pos("pf", AAPL, 400, 80000),
        pos("pg", AAPL, 50, 10000),
    ]
    return make_zip(subs, covers, info)


PAGE_HTML = (
    f'<html><a href="/files/structureddata/data/form-13f-data-sets/{CUR_ZIP}">cur</a>'
    f'<a href="/files/structureddata/data/form-13f-data-sets/{PREV_ZIP}">prev</a>'
    '<a href="/files/structureddata/data/form-13f-data-sets/2013q2_form13f.zip">old</a></html>'
).encode()


class Streams:
    """A fake `open_stream`: serves ZIP bytes by URL."""

    def __init__(self) -> None:
        self.files: dict[str, bytes] = {
            BASE + CUR_ZIP: current_zip(),
            BASE + PREV_ZIP: previous_zip(),
        }
        self.calls: list[str] = []
        self.agents: list[str] = []
        self.status = 200
        self.headers: dict[str, str] = {}
        self.fail: Exception | None = None
        self.body: Any = None

    def __call__(
        self, url: str, headers: Mapping[str, str], timeout: float
    ) -> tuple[int, Mapping[str, str], io.BytesIO]:
        self.calls.append(url)
        self.agents.append(headers["User-Agent"])
        if self.fail is not None:
            raise self.fail
        if self.body is not None:
            return self.status, self.headers, self.body
        return self.status, self.headers, io.BytesIO(self.files.get(url, b""))


class Fake(Sec):
    """`Sec` plus the data-sets page and the 13G document of the fixture submissions."""

    def __init__(self) -> None:
        super().__init__()
        self.extra: dict[str, bytes] = {PAGE: PAGE_HTML}

    def __call__(
        self, url: str, headers: Mapping[str, str], timeout: float
    ) -> tuple[int, Mapping[str, str], bytes]:
        if url in self.extra and not self.down:
            self.calls.append(url)
            self.agents.append(headers["User-Agent"])
            return 200, {}, self.extra[url]
        return super().__call__(url, headers, timeout)


TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
DOC_13G = "https://www.sec.gov/Archives/edgar/data/320193/000090266426000500/primary_doc.xml"


@pytest.fixture
def db(tmp_path: Path) -> Iterator[Engine]:
    url = f"sqlite:///{tmp_path}/h.db"
    run_migrations(url)
    eng = make_engine(url)
    yield eng
    eng.dispose()


def make(
    db: Engine,
    sec: Fake | None = None,
    streams: Streams | None = None,
    clock: Time | None = None,
    ua: str | None = UA,
    enabled: bool = True,
) -> tuple[HoldersService, Fake, Streams, Time]:
    sec, streams, clock = sec or Fake(), streams or Streams(), clock or Time()
    if enabled:
        save_holders(db, True)
    svc = HoldersService(
        db,
        Settings(_env_file=None, sec_user_agent=ua),
        send=sec,
        open_stream=streams,
        clock=clock,  # type: ignore[call-arg]
    )
    return svc, sec, streams, clock


def loaded(db: Engine) -> tuple[HoldersService, Fake, Streams, Time]:
    out = make(db)
    assert out[0].ingest() is not None
    return out


# ------------------------------------------------------------------ helpers


def test_dates_and_windows() -> None:
    assert f13.parse_date("14-NOV-2026") == date(2026, 11, 14)
    assert f13.parse_date("14-nov-2026") == date(2026, 11, 14)
    assert f13.parse_date("2026-11-14") == date(2026, 11, 14)
    assert f13.parse_date("31-FEB-2026") is None
    assert f13.parse_date("xx") is None and f13.parse_date("") is None
    wins = f13.parse_windows(PAGE_HTML)
    assert [w.name for w in wins] == [CUR_ZIP, PREV_ZIP]  # the old-style name is ignored
    assert wins[0].url == BASE + CUR_ZIP and wins[0].end == date(2026, 11, 30)
    assert f13.parse_windows(b"<html>nothing</html>") == []


def test_cusip_check_digit_and_text() -> None:
    assert check_digit("03783310") == "0" and valid_cusip(AAPL) and valid_cusip(TSLA)
    assert not valid_cusip("037833101") and not valid_cusip("ABCDEFGHI")
    assert not valid_cusip("12345") and not valid_cusip("")
    assert normalize_name("Apple Inc.") == normalize_name("APPLE INC") == "APPLE"
    assert normalize_name("Tesla, Inc.") == "TESLA"
    assert normalize_name("Foo & Bar Co., Ltd.") == "FOO AND BAR"
    assert is_common_class("COM") and is_common_class("CL A") and is_common_class("ORD SHS")
    assert not is_common_class("PFD CONV") and not is_common_class("NOTE 1.5%")


def test_extract_cusips() -> None:
    xml = (
        b'<?xml version="1.0"?><edgarSubmission xmlns="http://x"><issuerInfo>'
        b"<issuerCusip>037833100</issuerCusip><issuerCik>1</issuerCik>"
        b"<other>037833101</other></issuerInfo></edgarSubmission>"
    )
    assert extract_cusips(xml) == [AAPL]
    html = (
        b"<html><body><p>(Title of Class of Securities) Common Stock</p>"
        b"<p>CUSIP Number: 037-833-100</p><p>594918104 (CUSIP Number)</p>"
        b"<p>CUSIP No. 12345678X</p></body></html>"
    )
    assert extract_cusips(html) == [AAPL, MSFT]
    assert extract_cusips(b"nothing here, CUSIP 037833101") == []
    evil = b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><x><cusip>037833100</cusip></x>'
    assert extract_cusips(evil) == []  # not parsed as XML; no CUSIP text either


# ------------------------------------------------------------------ parser and ingest


def test_ingest_stores_totals_holders_and_state(
    db: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    svc, sec, streams, _ = make(db)
    out = svc.ingest()
    assert out is not None and out.period == date(2026, 9, 30)
    assert out.prev_period == date(2026, 6, 30)
    assert streams.calls == [BASE + CUR_ZIP, BASE + PREV_ZIP] and set(streams.agents) == {UA}
    state = f13.load_state(db)
    assert state["window"] == CUR_ZIP and state["period"] == "2026-09-30"
    assert state["prev_period"] == "2026-06-30" and state["error"] is None
    assert state["filers"] == 5 and state["securities"] == 3
    with Session(db) as s:
        aapl = s.get(m.F13Security, (1, AAPL))
        msft = s.get(m.F13Security, (1, MSFT))
        tsla = s.get(m.F13Security, (1, TSLA))
        assert aapl is not None and msft is not None and tsla is not None
        # A 1000, B 300 (put dropped), C 150 (restatement; the older amendment and original out)
        assert (aapl.holders, aapl.shares, aapl.value) == (3, 1450, 290000)
        assert (aapl.holders_prev, aapl.shares_prev) == (5, 1750)
        # closed: F only (G did not file this quarter); one up, one down
        assert (aapl.new, aapl.closed, aapl.increased, aapl.decreased) == (0, 1, 1, 1)
        assert aapl.issuer == "APPLE INC" and aapl.title == "COM"
        # A 500, C 70 (NEW HOLDINGS after the restatement; the PRN row is dropped)
        assert (msft.holders, msft.shares, msft.value, msft.new, msft.closed) == (
            2,
            570,
            171000,
            1,
            0,
        )
        # F 10 + H 4 (filed 2022: value in thousands -> 5 * 1000); the bad CUSIP row is dropped
        assert (tsla.holders, tsla.shares, tsla.value) == (2, 14, 7500)
        rows = {(r.cusip, r.filer_cik): r for r in s.scalars(select(m.F13Holder))}
        assert rows[(AAPL, 1)].rank == 1 and rows[(AAPL, 2)].rank == 2
        assert rows[(AAPL, 3)].shares == 150 and rows[(AAPL, 3)].prev_shares == 200
        closed = rows[(AAPL, 6)]
        assert (closed.shares, closed.prev_shares) == (0, 400)
        assert (AAPL, 7) not in rows and (AAPL, 4) not in rows and (AAPL, 5) not in rows
        names = {f.cik: f.name for f in s.scalars(select(m.F13Filer))}
        assert names[1] == "ALPHA CAPITAL" and names[3] == "CHARLIE ADVISORS"
        assert names[6] == "FOXTROT"
    assert not list(tmp_path.glob("tickerglass-13f-*"))


def test_only_the_newest_window_is_ingested_unless_forced(db: Engine) -> None:
    svc, sec, streams, _ = loaded(db)
    assert svc.ingest() is None and len(streams.calls) == 2
    assert svc.ingest(force=True) is not None and len(streams.calls) == 4
    with Session(db) as s:  # re-ingesting the same period does not duplicate anything
        assert s.scalar(select(func.count()).select_from(m.F13Security)) == 3


def test_a_new_window_replaces_the_old_period(db: Engine) -> None:
    svc, sec, streams, _ = loaded(db)
    nxt = "01dec2026-28feb2027_form13f.zip"
    sec.extra[PAGE] = PAGE_HTML + f'<a href="/x/{nxt}">n</a>'.encode()
    cur = make_zip(
        [("n1", "10-FEB-2027", "13F-HR", 1, "31-DEC-2026")],
        [("n1", "N", "", "ALPHA CAPITAL")],
        [pos("n1", AAPL, 2000, 1)],
    )
    streams.files["https://www.sec.gov/x/" + nxt] = cur
    out = svc.ingest()
    assert out is not None and out.period == date(2026, 12, 31)
    assert out.prev_period == date(2026, 9, 30)
    with Session(db) as s:
        periods = set(s.scalars(select(m.F13Security.period)))
        assert periods == {date(2026, 12, 31)}
        assert {r.period for r in s.scalars(select(m.F13Holder))} == {date(2026, 12, 31)}
    aapl = svc.get("AAPL")
    assert aapl["summary"]["shares"] == 2000 and aapl["summary"]["shares_prev"] == 1450


@pytest.mark.parametrize(
    ("bad", "needle"),
    [
        (
            make_zip(
                [("a", "14-NOV-2026", "13F-HR", 1, "30-SEP-2026")],
                [("a", "N", "", "A")],
                [],
                info_header=[h for h in INFO_H if h != "PUTCALL"],
            ),
            "PUTCALL",
        ),
        (
            make_zip(
                [("a", "14-NOV-2026", "13F-HR", 1, "30-SEP-2026")],
                [("a", "N", "", "A")],
                [],
                sub_header=[h for h in SUB_H if h != "PERIODOFREPORT"],
            ),
            "PERIODOFREPORT",
        ),
        (
            make_zip([("a", "14-NOV-2026", "13F-NT", 1, "30-SEP-2026")], [], []),
            "no 13F-HR",
        ),
    ],
)
def test_layout_drift_fails_loudly(db: Engine, tmp_path: Path, bad: bytes, needle: str) -> None:
    path = tmp_path / "bad.zip"
    path.write_bytes(bad)
    stage = f13._new_stage(tmp_path / "s.sqlite")
    with pytest.raises(f13.F13Error, match=needle):
        f13.stage_zip(path, stage, "cur")


def test_missing_file_damaged_and_unsafe_zips(tmp_path: Path) -> None:
    stage = f13._new_stage(tmp_path / "s.sqlite")

    def stage_of(body: bytes) -> None:
        path = tmp_path / "z.zip"
        path.write_bytes(body)
        f13.stage_zip(path, stage, "cur")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("SUBMISSION.tsv", tsv(SUB_H, []))
    with pytest.raises(f13.F13Error, match="COVERPAGE|no 13F-HR"):
        stage_of(buf.getvalue())
    with pytest.raises(f13.F13Error, match="unreadable"):
        stage_of(b"PK\x03\x04 this is not a zip")
    with pytest.raises(f13.F13Error, match="unsafe"):
        stage_of(make_zip([], [], [], extra={"../evil.tsv": b"x"}))
    with pytest.raises(f13.F13Error, match="unsafe"):
        stage_of(make_zip([], [], [], extra={"dir/INFOTABLE.tsv": b"x"}))


def test_zip_bomb_is_refused(tmp_path: Path) -> None:
    stage = f13._new_stage(tmp_path / "s.sqlite")
    path = tmp_path / "z.zip"
    path.write_bytes(current_zip())
    with pytest.raises(f13.F13Error, match="larger than allowed"):
        f13.stage_zip(path, stage, "cur", cap=200)


def test_a_failed_ingest_keeps_the_old_data_and_the_job_records_it(db: Engine) -> None:
    svc, sec, streams, _ = loaded(db)
    streams.files[BASE + CUR_ZIP] = b"PK\x03\x04 broken"
    job = HoldersJob(db, Settings(_env_file=None, sec_user_agent=UA), holders=lambda: svc)
    assert job._begin() and job._run(True) is False
    state = f13.load_state(db)
    assert "unreadable" in state["error"] and state["period"] == "2026-09-30"
    assert svc.get("AAPL")["status"] == "ok"  # still served
    assert not job.running
    streams.files[BASE + CUR_ZIP] = current_zip()
    assert job._begin() and job._run(True) is True
    assert f13.load_state(db)["error"] is None


def test_the_progress_callback_aborts_the_ingest(db: Engine) -> None:
    svc, *_ = make(db)

    def stop() -> None:
        raise f13.F13Error("stop")

    with pytest.raises(f13.F13Error):
        svc.ingest(progress=stop)
    assert f13.load_state(db).get("period") is None


# ------------------------------------------------------------------ download


def client_for(streams: Streams, ua: str | None = UA) -> SecClient:
    # Its own limiter: a 429 must not block the process-wide one other tests use.
    return SecClient(lambda: ua, open_stream=streams, limiter=_Limiter(1000.0))


def test_download_streams_to_a_file_with_the_user_agent(tmp_path: Path) -> None:
    streams = Streams()
    dest = tmp_path / "x.zip"
    calls = []
    size = client_for(streams).download(BASE + CUR_ZIP, dest, progress=lambda: calls.append(1))
    assert size == dest.stat().st_size == len(streams.files[BASE + CUR_ZIP]) and calls
    assert streams.agents == [UA]


def test_download_cap_removes_the_partial_file(tmp_path: Path) -> None:
    streams = Streams()
    dest = tmp_path / "x.zip"
    with pytest.raises(ProviderError, match="too large"):
        client_for(streams).download(BASE + CUR_ZIP, dest, max_bytes=100)
    assert not dest.exists()


def test_download_checks_host_agent_and_status(tmp_path: Path) -> None:
    streams, dest = Streams(), tmp_path / "x.zip"
    with pytest.raises(ProviderError, match="host not allowed"):
        client_for(streams).download("https://evil.example/a.zip", dest)
    with pytest.raises(ProviderError, match="host not allowed"):
        client_for(streams).download("http://www.sec.gov/a.zip", dest)
    with pytest.raises(ProviderError, match="no User-Agent"):
        client_for(streams, ua=None).download(BASE + CUR_ZIP, dest)
    assert streams.calls == []
    streams.status = 404
    with pytest.raises(ProviderError, match="HTTP 404"):
        client_for(streams).download(BASE + CUR_ZIP, dest)
    streams.status = 503
    with pytest.raises(UpstreamUnavailable):
        client_for(streams).download(BASE + CUR_ZIP, dest)
    streams.status = 200
    streams.fail = OSError("down")
    with pytest.raises(UpstreamUnavailable):
        client_for(streams).download(BASE + CUR_ZIP, dest)
    assert not dest.exists()


def test_download_backs_off_on_429(tmp_path: Path) -> None:
    streams, dest = Streams(), tmp_path / "x.zip"
    streams.status = 429
    client = client_for(streams)
    with pytest.raises(UpstreamUnavailable, match="backing off"):
        client.download(BASE + CUR_ZIP, dest)
    streams.status = 200
    with pytest.raises(UpstreamUnavailable, match="slow down"):  # the shared limiter is blocked
        client.download(BASE + CUR_ZIP, dest)
    assert len(streams.calls) == 1


# ------------------------------------------------------------------ payload and CUSIP


def test_statuses_before_any_data(db: Engine) -> None:
    svc, sec, *_ = make(db, enabled=False)
    assert svc.get("VOD.L")["status"] == "unsupported"
    assert svc.get("AAPL")["status"] == "disabled"
    save_holders(db, True)
    assert svc.get("AAPL")["status"] == "no_data"
    off, off_sec, *_ = make(db, ua=None)
    assert off.get("AAPL")["status"] == "not_configured" and off_sec.calls == []
    save_holders(db, False)
    assert svc.get("AAPL")["status"] == "disabled"
    assert not holders_enabled(db)


def test_payload_math_and_cusip_from_the_name(db: Engine) -> None:
    svc, sec, *_ = loaded(db)
    sec.extra[DOC_13G] = b"no cusip in here"  # the 13G has none: fall back to the name
    out = svc.get("AAPL", 10)
    assert out["status"] == "ok" and out["cusip"] == AAPL and out["cusip_source"] == "name"
    assert out["issuer"] == "APPLE INC"
    assert out["period"] == "2026-09-30" and out["prev_period"] == "2026-06-30"
    assert out["summary"] == {
        "holders": 3,
        "holders_prev": 5,
        "shares": 1450,
        "shares_prev": 1750,
        "value": 290000,
        "new": 0,
        "closed": 1,
        "increased": 1,
        "decreased": 1,
    }
    rows = {h["cik"]: h for h in out["holders"]}
    assert [h["cik"] for h in out["holders"]] == [1, 2, 3]
    assert rows[1] == {
        "cik": 1,
        "name": "ALPHA CAPITAL",
        "shares": 1000,
        "value": 200000,
        "prev_shares": 800,
        "change": 200,
        "change_pct": 25.0,
        "status": "added",
    }
    assert rows[2]["status"] == "unchanged" and rows[2]["change"] == 0
    assert rows[3]["status"] == "reduced" and rows[3]["change_pct"] == -25.0
    assert out["closed"] == [{"cik": 6, "name": "FOXTROT", "prev_shares": 400}]
    msft = svc.get("MSFT")  # not in the ticker map
    assert msft["status"] == "unknown"
    assert [h["status"] for h in svc.get("AAPL", 1)["holders"]] == ["added"]  # limit
    # the lookup is cached: no second ticker-map / filing / document call
    before = len(sec.calls)
    svc.get("AAPL")
    assert len(sec.calls) == before


def test_new_position_status(db: Engine) -> None:
    svc, *_ = loaded(db)
    out = svc.set_cusip("TSLA", TSLA)
    assert out == {"symbol": "TSLA", "cusip": TSLA, "source": "manual"}
    tsla = svc.get("TSLA")
    assert tsla["cusip_source"] == "manual" and {h["status"] for h in tsla["holders"]} == {"new"}
    assert tsla["summary"]["new"] == 2
    assert all(h["change_pct"] is None for h in tsla["holders"])


def test_cusip_from_the_13g_document(db: Engine) -> None:
    svc, sec, *_ = loaded(db)
    sec.extra[DOC_13G] = (
        b'<?xml version="1.0"?><edgarSubmission><issuerInfo><issuerCusip>037833100'
        b"</issuerCusip></issuerInfo></edgarSubmission>"
    )
    out = svc.get("AAPL")
    assert out["cusip"] == AAPL and out["cusip_source"] == "13g" and out["status"] == "ok"
    assert DOC_13G in sec.calls


def add_security(
    db: Engine, cusip: str, issuer: str, title: str, holders: int, gen: int = 1
) -> None:
    with Session(db) as s, s.begin():
        s.add(
            m.F13Security(
                gen=gen,
                period=date(2026, 9, 30),
                cusip=cusip,
                issuer=issuer,
                title=title,
                holders=holders,
                shares=1,
                value=1,
                holders_prev=0,
                shares_prev=0,
                new=0,
                closed=0,
                increased=0,
                decreased=0,
            )
        )


def test_13g_cusip_resolves_to_the_common_class_of_its_issuer(db: Engine) -> None:
    svc, sec, *_ = loaded(db)
    pref = "03783320" + check_digit("03783320")
    other = "03783330" + check_digit("03783330")
    add_security(db, pref, "APPLE INC", "PFD CONV", 900)
    # a 13G naming the preferred class or a class 13F does not list: the common class of the
    # issuer prefix is the only common-stock candidate
    for named in (pref, other):
        sec.extra[DOC_13G] = f"<p>CUSIP No. {named}</p>".encode()
        svc.set_cusip("AAPL", None)
        out = svc.get("AAPL")
        assert out["cusip"] == AAPL and out["cusip_source"] == "13g"


MULTI_TICKERS = (
    b'{"0": {"cik_str": 1652044, "ticker": "GOOGL", "title": "Alphabet Inc."},'
    b' "1": {"cik_str": 1652044, "ticker": "GOOG", "title": "Alphabet Inc."},'
    b' "2": {"cik_str": 1067983, "ticker": "BRK-A", "title": "BERKSHIRE HATHAWAY INC"},'
    b' "3": {"cik_str": 1067983, "ticker": "BRK-B", "title": "BERKSHIRE HATHAWAY INC"}}'
)


def test_multi_class_issuers_map_by_ticker_suffix_else_ambiguous(db: Engine) -> None:
    svc, sec, *_ = loaded(db)
    sec.extra[TICKERS_URL] = MULTI_TICKERS
    add_security(db, "02079K305", "ALPHABET INC", "CAP STK CL A", 50)
    add_security(db, "02079K107", "ALPHABET INC", "CAP STK CL C", 40)
    add_security(db, "084670108", "BERKSHIRE HATHAWAY INC DEL", "CL A", 10)
    add_security(db, "084670702", "BERKSHIRE HATHAWAY INC DEL", "CL B NEW", 30)
    brk_a, brk_b = svc.get("BRK.A"), svc.get("BRK-B")
    assert (brk_a["cusip"], brk_a["cusip_source"]) == ("084670108", "name")
    assert (brk_b["cusip"], brk_b["cusip_source"]) == ("084670702", "name")
    goog, googl = svc.get("GOOG"), svc.get("GOOGL")
    # no class suffix to tell them apart: flagged, not silently one class for both
    assert goog["cusip_source"] == googl["cusip_source"] == "ambiguous"
    assert goog["status"] == googl["status"] == "ok"
    # the admin override wins
    assert svc.set_cusip("GOOG", "02079K107")["source"] == "manual"
    pinned = svc.get("GOOG")
    assert (pinned["cusip"], pinned["cusip_source"]) == ("02079K107", "manual")
    assert svc.get("GOOGL")["cusip_source"] == "ambiguous"


def test_unmapped_is_cached_and_retried_after_a_new_ingest(db: Engine) -> None:
    svc, sec, streams, clock = loaded(db)
    out = svc.get("BRK.B")  # in the ticker map, nothing in 13F matches its name
    assert out["status"] == "unmapped" and out["cusip"] is None
    calls = len(sec.calls)
    assert svc.get("BRK-B")["status"] == "unmapped" and len(sec.calls) == calls
    clock.now += timedelta(hours=1)
    svc.ingest(force=True)  # a newer ingest: tried again
    calls = len(sec.calls)
    svc.get("BRK-B")
    assert len(sec.calls) > calls


def test_resolution_failures_are_not_cached(db: Engine) -> None:
    svc, sec, _, clock = loaded(db)
    svc.get("ZZZZ")  # loads the ticker map
    sec.down = True
    with pytest.raises(UpstreamUnavailable):
        svc.get("BRK-B")  # nothing found and SEC failed on the way
    out = svc.get("AAPL")  # the name matches, but the 13G could not be read
    assert out["cusip_source"] == "name"
    with Session(db) as s:
        assert s.get(m.SecCusip, "AAPL") is None and s.get(m.SecCusip, "BRK-B") is None
    sec.down = False
    sec.extra[DOC_13G] = b"CUSIP 037833100"
    clock.now += timedelta(minutes=6)  # past the filings back-off
    assert svc.get("AAPL")["cusip_source"] == "13g"


def test_a_pinned_cusip_without_13f_rows_is_no_data(db: Engine) -> None:
    svc, *_ = loaded(db)
    svc.set_cusip("AAPL", "38259P508")
    out = svc.get("AAPL")
    assert out["status"] == "no_data" and out["cusip"] == "38259P508"
    assert out["cusip_source"] == "manual"


def test_set_cusip_validates(db: Engine) -> None:
    svc, *_ = loaded(db)
    with pytest.raises(ValueError, match="check digit"):
        svc.set_cusip("AAPL", "037833101")
    with pytest.raises(ValueError, match="US tickers"):
        svc.set_cusip("VOD.L", AAPL)
    assert svc.set_cusip("aapl", f" {AAPL.lower()} ")["cusip"] == AAPL
    assert svc.set_cusip("AAPL", None) == {"symbol": "AAPL", "cusip": None, "source": None}
    with Session(db) as s:
        assert s.get(m.SecCusip, "AAPL") is None


def test_config_keeps_holders_when_the_user_agent_changes(db: Engine) -> None:
    save_holders(db, True)
    save_user_agent(db, UA)
    save_user_agent(db, None)
    assert holders_enabled(db)
    save_holders(db, False)
    with Session(db) as s:
        assert s.get(m.AppMeta, "sec_config") is None


# ------------------------------------------------------------------ job


def job_for(db: Engine, svc: HoldersService, ua: str | None = UA, **kw: Any) -> HoldersJob:
    return HoldersJob(
        db, Settings(_env_file=None, sec_user_agent=ua), holders=lambda: svc, now=Time(), **kw
    )


def test_job_is_idle_when_off_or_not_configured(db: Engine) -> None:
    svc, sec, streams, _ = make(db, enabled=False)
    job = job_for(db, svc)
    assert job.unavailable() == "institutional holders are not enabled"
    assert job.tick() is False
    save_holders(db, True)
    nojob = job_for(db, svc, ua=None)
    assert "User-Agent" in (nojob.unavailable() or "") and nojob.tick() is False
    assert sec.calls == [] and streams.calls == []


def test_job_ingests_a_new_window_only_once(db: Engine) -> None:
    svc, sec, streams, _ = make(db)
    job = job_for(db, svc)
    assert job.unavailable() is None
    assert job.tick() is True
    assert job.tick() is False  # same window: only the page was read
    assert sec.count(PAGE) == 2 and len(streams.calls) == 2
    assert not job.running


class SlowHolders:
    """A stand-in for `HoldersService.ingest` that works for a while without progress calls."""

    def __init__(self, seconds: float = 0.3, *, until_aborted: bool = False) -> None:
        self.seconds = seconds
        self.until_aborted = until_aborted
        self.started = threading.Event()

    def ingest(self, *, force: bool = False, progress: Any = None) -> None:
        self.started.set()
        if self.until_aborted:
            for _ in range(500):
                time.sleep(0.01)
                progress()
        else:
            time.sleep(self.seconds)


def test_job_respects_the_lease(db: Engine) -> None:
    svc, sec, streams, _ = make(db)
    Lease(db, "sec-13f", owner="other").acquire(NOW)
    job = job_for(db, svc)
    assert job.tick() is False and sec.calls == []
    assert not job.running  # the claim was released
    assert job.active()  # but someone holds the lease
    Lease(db, "sec-13f", owner="other").release()


def test_the_lease_is_renewed_during_a_phase_without_progress_calls(db: Engine) -> None:
    renewals: list[int] = []

    class Counting(Lease):
        def acquire(self, now: Any = None) -> bool:
            renewals.append(1)
            return super().acquire(now)

    slow = SlowHolders(0.4)
    job = HoldersJob(
        db,
        Settings(_env_file=None, sec_user_agent=UA),
        holders=lambda: slow,  # type: ignore[arg-type, return-value]
        now=Time(),
        lease=Counting(db, "sec-13f"),
        renew_every_s=0.02,
    )
    save_holders(db, True)
    assert job.tick() is False
    assert len(renewals) >= 5  # taken, then renewed by the heartbeat
    assert job.lease.holder(NOW) is None  # released at the end


def test_losing_the_lease_aborts_the_ingest(db: Engine) -> None:
    class Losing(Lease):
        calls = 0

        def acquire(self, now: Any = None) -> bool:
            Losing.calls += 1
            return Losing.calls == 1

    slow = SlowHolders(until_aborted=True)
    job = HoldersJob(
        db,
        Settings(_env_file=None, sec_user_agent=UA),
        holders=lambda: slow,  # type: ignore[arg-type, return-value]
        now=Time(),
        lease=Losing(db, "sec-13f"),
        renew_every_s=0.02,
    )
    save_holders(db, True)
    assert job.tick() is False
    state = f13.load_state(db)
    assert "lease" in state["error"] and "failed_window" not in state  # not the window's fault


def test_stop_waits_for_a_scheduled_ingest_and_aborts_it(db: Engine) -> None:
    slow = SlowHolders(until_aborted=True)
    job = HoldersJob(
        db,
        Settings(_env_file=None, sec_user_agent=UA),
        holders=lambda: slow,  # type: ignore[arg-type, return-value]
        now=Time(),
        first_delay_s=0.0,
    )
    save_holders(db, True)

    async def go() -> None:
        job.start()
        for _ in range(200):
            if slow.started.is_set():
                break
            await asyncio.sleep(0.01)
        assert slow.started.is_set() and job.running
        await job.stop()
        assert not job.running  # the ingest saw the stop flag and finished

    asyncio.run(go())
    assert "shutting down" in f13.load_state(db)["error"]


def test_job_run_now_forces_and_refuses_a_second_start(db: Engine) -> None:
    svc, sec, streams, _ = loaded(db)
    job = job_for(db, svc)

    async def go() -> None:
        assert await job.run_now() is True
        assert await job.run_now() is False  # still running
        assert job._manual is not None
        await asyncio.to_thread(job._manual.join, 30)

    asyncio.run(go())
    assert len(streams.calls) == 4  # forced although the window is stored
    assert not job.running


# ------------------------------------------------------------------ routes and MCP


def wire(client: TestClient, svc: HoldersService | None = None, **kw: Any) -> HoldersService:
    app = client.app
    if svc is None:
        svc = HoldersService(
            app.state.engine,  # type: ignore[attr-defined]
            Settings(_env_file=None, sec_user_agent=kw.get("ua", UA)),
            send=kw.get("sec") or Fake(),
            open_stream=kw.get("streams") or Streams(),
            clock=Time(),  # type: ignore[call-arg]
        )
    app.state.holders = svc  # type: ignore[attr-defined]
    return svc


def test_holders_route(multi: Multi) -> None:
    owner = multi.owner
    wire(owner)
    assert owner.get("/api/holders/VOD.L").json()["status"] == "unsupported"
    assert owner.get("/api/holders/AAPL").json()["status"] == "disabled"
    assert owner.get("/api/holders/AAPL", params={"limit": 0}).status_code == 422
    assert owner.get("/api/holders/AAPL", params={"limit": 51}).status_code == 422
    assert multi.new_client().get("/api/holders/AAPL").status_code == 401
    assert multi.alice.get("/api/holders/VOD.L").status_code == 200
    assert owner.put("/api/sec/config", json={"holders": True}).json()["holders"]["enabled"]
    assert owner.get("/api/holders/AAPL").json()["status"] == "no_data"


def test_config_put_is_partial(multi: Multi) -> None:
    owner = multi.owner
    assert owner.put("/api/sec/config", json={"userAgent": UA}).json()["configured"] is True
    res = owner.put("/api/sec/config", json={"holders": True}).json()
    assert res["userAgent"] == UA and res["holders"]["enabled"] is True
    res = owner.put("/api/sec/config", json={}).json()
    assert res["userAgent"] == UA and res["holders"]["enabled"] is True
    res = owner.put("/api/sec/config", json={"userAgent": None}).json()
    assert res["userAgent"] is None and res["holders"]["enabled"] is True
    assert (
        owner.put("/api/sec/config", json={"holders": False}).json()["holders"]["enabled"] is False
    )
    assert multi.alice.put("/api/sec/config", json={"holders": True}).status_code == 403


def test_holders_toggle_works_when_the_user_agent_is_locked(
    make_client: Callable[..., TestClient],
) -> None:
    c = make_client(sec_user_agent=UA)
    assert c.put("/api/sec/config", json={"userAgent": "Other Co x@y.example"}).status_code == 409
    assert c.put("/api/sec/config", json={"holders": True}).json()["holders"]["enabled"] is True


def test_ingest_route(multi: Multi) -> None:
    owner = multi.owner
    svc = wire(owner)
    assert multi.alice.post("/api/sec/holders/ingest").status_code == 403
    res = owner.post("/api/sec/holders/ingest")
    assert res.status_code == 409 and "User-Agent" in res.json()["detail"]
    owner.put("/api/sec/config", json={"userAgent": UA})
    res = owner.post("/api/sec/holders/ingest")
    assert res.status_code == 409 and "not enabled" in res.json()["detail"]
    owner.put("/api/sec/config", json={"holders": True})
    res = owner.post("/api/sec/holders/ingest")
    assert res.status_code == 202 and res.json() == {"started": True}
    holders: dict[str, Any] = {}
    for _ in range(100):
        holders = owner.get("/api/sec/config").json()["holders"]
        if holders["period"]:
            break
        time.sleep(0.1)
    assert holders["period"] == "2026-09-30" and holders["prevPeriod"] == "2026-06-30"
    assert holders["window"] == CUR_ZIP and holders["filers"] == 5 and holders["securities"] == 3
    assert holders["ingestedAt"] and holders["error"] is None
    assert svc.get("AAPL")["status"] in {"ok", "unknown", "unmapped"}
    # The 200 MB are not downloaded again at once, whoever clicks.
    for _ in range(100):
        if not owner.get("/api/sec/config").json()["holders"]["running"]:
            break
        time.sleep(0.1)
    engine = owner.app.state.engine  # type: ignore[attr-defined]
    f13.update_state(engine, datetime.now(UTC), ingested_at=datetime.now(UTC).isoformat())
    res = owner.post("/api/sec/holders/ingest")
    assert res.status_code == 409 and "less than an hour ago" in res.json()["detail"]


def test_an_interrupted_download_is_not_repeated_at_once(db: Engine) -> None:
    svc, streams, *_ = make(db)

    def stop() -> None:
        raise f13.F13Aborted("the app was closed")

    with pytest.raises(f13.F13Aborted):
        svc.ingest(progress=stop)
    calls = len(streams.calls)
    assert calls == 1
    assert svc.ingest() is None and len(streams.calls) == calls


def test_cusip_override_route(multi: Multi) -> None:
    owner = multi.owner
    wire(owner)
    assert multi.alice.put("/api/sec/cusip/AAPL", json={"cusip": AAPL}).status_code == 403
    res = owner.put("/api/sec/cusip/AAPL", json={"cusip": AAPL})
    assert res.json() == {"symbol": "AAPL", "cusip": AAPL, "source": "manual"}
    assert owner.put("/api/sec/cusip/AAPL", json={"cusip": "037833101"}).status_code == 422
    assert owner.put("/api/sec/cusip/VOD.L", json={"cusip": AAPL}).status_code == 422
    res = owner.put("/api/sec/cusip/AAPL", json={"cusip": None})
    assert res.json() == {"symbol": "AAPL", "cusip": None, "source": None}


def test_mcp_tool(mcp_multi: Multi) -> None:
    root = mcp_multi.root
    svc = wire(root)
    save_holders(root.app.state.engine, True)  # type: ignore[attr-defined]
    svc.ingest()
    svc.set_cusip("AAPL", AAPL)
    token = new_token(mcp_multi.alice, "claude")
    out = data(call(root, token, "get_institutional_holders", symbol="aapl", limit=2))
    assert out["status"] == "ok" and len(out["holders"]) == 2 and out["cusip"] == AAPL
    assert data(call(root, token, "get_institutional_holders", symbol="VOD.L"))["status"] == (
        "unsupported"
    )


# ------------------------------------------------------------------ write-then-swap, failures


def fail_once_published(db: Engine, exc: Exception) -> Any:
    """A progress hook that raises once the new generation has holder rows in the database."""

    def hook() -> None:
        with Session(db) as s:
            n = s.scalar(select(func.count()).select_from(m.F13Holder).where(m.F13Holder.gen == 2))
        if n:
            raise exc

    return hook


@pytest.mark.parametrize("exc", [f13.F13Error("boom"), f13.F13Aborted("shutdown")])
def test_a_failure_mid_publish_keeps_serving_the_old_data(db: Engine, exc: Exception) -> None:
    svc, *_ = loaded(db)
    before = svc.get("AAPL")
    with pytest.raises(type(exc)):
        svc.ingest(force=True, progress=fail_once_published(db, exc))
    with Session(db) as s:
        for model in (m.F13Security, m.F13Holder, m.F13Filer):
            assert set(s.scalars(select(model.gen))) == {1}  # the new generation is gone
    assert f13.load_state(db)["gen"] == 1
    assert svc.get("AAPL") == before
    failed = "failed_window" in f13.load_state(db)
    assert failed is (not isinstance(exc, f13.F13Aborted))
    assert svc.ingest(force=True) is not None  # and the next ingest works: gen 2
    assert f13.load_state(db)["gen"] == 2 and "failed_window" not in f13.load_state(db)
    with Session(db) as s:
        assert set(s.scalars(select(m.F13Security.gen))) == {2}
    assert svc.get("AAPL")["summary"] == before["summary"]


def test_rows_of_a_crashed_ingest_are_swept(db: Engine) -> None:
    svc, *_ = loaded(db)
    add_security(db, "ZZZZZZZZ0", "GHOST", "COM", 1, gen=7)
    svc.ingest(force=True)
    with Session(db) as s:
        assert set(s.scalars(select(m.F13Security.gen))) == {2}


def test_a_failed_window_is_not_retried_by_the_scheduled_pass_for_a_day(db: Engine) -> None:
    svc, sec, streams, clock = make(db)
    streams.files[BASE + CUR_ZIP] = b"PK\x03\x04 broken"
    with pytest.raises(f13.F13Error):
        svc.ingest()
    state = f13.load_state(db)
    assert state["failed_window"] == CUR_ZIP and "period" not in state  # an empty prior state
    assert svc.get("AAPL")["status"] == "no_data"
    calls = len(streams.calls)
    assert svc.ingest() is None and len(streams.calls) == calls  # skipped
    clock.now += timedelta(hours=25)
    with pytest.raises(f13.F13Error):
        svc.ingest()
    assert len(streams.calls) > calls
    calls = len(streams.calls)
    with pytest.raises(f13.F13Error):
        svc.ingest(force=True)  # "Run now" always tries
    assert len(streams.calls) > calls
    streams.files[BASE + CUR_ZIP] = current_zip()
    assert svc.ingest(force=True) is not None
    assert "failed_window" not in f13.load_state(db)


def test_job_records_a_failure_with_an_empty_prior_state(db: Engine) -> None:
    svc, _, streams, _ = make(db)
    streams.files[BASE + CUR_ZIP] = b"PK\x03\x04 broken"
    job = job_for(db, svc)
    assert job.tick() is False
    state = f13.load_state(db)
    assert "unreadable" in state["error"] and state["failed_window"] == CUR_ZIP
    assert svc.get("AAPL")["status"] == "no_data"


def test_a_csv_error_is_a_clean_failure(tmp_path: Path) -> None:
    stage = f13._new_stage(tmp_path / "s.sqlite")
    path = tmp_path / "z.zip"
    path.write_bytes(
        make_zip(
            [("a", "14-NOV-2026", "13F-HR", 1, "30-SEP-2026")],
            [("a", "N", "", "X" * 300_000)],
            [],
        )
    )
    with pytest.raises(f13.F13Error, match="unreadable table"):
        f13.stage_zip(path, stage, "cur")


def test_blank_amendment_types_count_as_restatements_only_without_an_original() -> None:
    day = date(2026, 9, 30)
    subs = {
        "o1": (1, "13F-HR", date(2026, 11, 1), day),
        "a1": (1, "13F-HR/A", date(2026, 11, 5), day),  # blank type, filer has an original
        "a2": (2, "13F-HR/A", date(2026, 11, 3), day),  # blank type, no original
        "a3": (2, "13F-HR/A", date(2026, 11, 6), day),  # other type, no original: the newest
    }
    covers = {"o1": ("", "ONE"), "a1": ("", "ONE"), "a2": ("", "TWO"), "a3": ("OTHER", "TWO")}
    chosen, names = f13._choose(subs, covers, day)
    assert chosen == {"o1": 1, "a3": 2} and names == {1: "ONE", 2: "TWO"}


# ------------------------------------------------------------------ download details, disk


def test_download_detects_truncated_bodies(tmp_path: Path) -> None:
    streams, dest = Streams(), tmp_path / "x.zip"

    class Broken(io.BytesIO):
        def read(self, size: int | None = -1) -> bytes:
            raise http.client.IncompleteRead(b"partial")

    streams.body = Broken(b"")
    with pytest.raises(UpstreamUnavailable, match="IncompleteRead"):
        client_for(streams).download(BASE + CUR_ZIP, dest)
    assert not dest.exists()
    streams.body = None
    streams.headers = {"Content-Length": str(len(current_zip()) + 10)}
    with pytest.raises(UpstreamUnavailable, match="incomplete"):
        client_for(streams).download(BASE + CUR_ZIP, dest)
    assert not dest.exists()
    streams.headers = {"Content-Length": str(len(current_zip()))}
    assert client_for(streams).download(BASE + CUR_ZIP, dest) == len(current_zip())


def test_a_download_that_cannot_be_written_is_a_disk_error_not_an_outage(tmp_path: Path) -> None:
    with pytest.raises(LocalDiskError, match="disk"):
        client_for(Streams()).download(BASE + CUR_ZIP, tmp_path / "missing" / "x.zip")
    assert f13._is_disk_full(OSError(errno.ENOSPC, "full"))
    assert f13._is_disk_full(LocalDiskError("x"))
    assert not f13._is_disk_full(OSError(errno.EIO, "io"))


def test_ingest_needs_free_disk_and_works_under_the_data_directory(
    db: Engine, tmp_path: Path
) -> None:
    svc, _, streams, _ = make(db)
    client = svc.client()
    assert client is not None
    with pytest.raises(f13.F13Error, match="not enough disk"):
        f13.run_ingest(db, client, NOW, min_free_bytes=10**18, work_parent=tmp_path)
    assert streams.calls == []
    leftover = tmp_path / "tickerglass-13f-crashed"
    leftover.mkdir()
    (leftover / "stage.sqlite").write_bytes(b"x")
    assert svc._work_parent() == tmp_path.resolve()
    assert svc.ingest(force=True) is not None  # (the failed run marked the window)
    assert not list(tmp_path.glob("tickerglass-13f-*"))  # swept, and its own removed


def test_running_in_the_config_view_includes_other_workers(multi: Multi) -> None:
    owner = multi.owner
    assert owner.get("/api/sec/config").json()["holders"]["running"] is False
    engine = owner.app.state.engine  # type: ignore[attr-defined]
    other = Lease(engine, "sec-13f", owner="other-worker")
    assert other.acquire() is True
    assert owner.get("/api/sec/config").json()["holders"]["running"] is True
    other.release()
    assert owner.get("/api/sec/config").json()["holders"]["running"] is False
