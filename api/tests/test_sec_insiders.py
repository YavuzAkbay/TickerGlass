"""Insider trades (docs/sec.md): the ticker map, the incremental refresh, the stale fallback, the
window, the summary, the routes and the MCP tool. SEC is always a fake `send`."""

import json
from collections.abc import Callable, Mapping
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcpkit import call, data, new_token
from multiuser import Multi
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from tickerglass_api import models as m
from tickerglass_api.providers.base import UpstreamUnavailable
from tickerglass_api.services.sec.config import save_user_agent, validate_user_agent
from tickerglass_api.services.sec.insiders import InsiderService, sec_ticker
from tickerglass_api.settings import Settings

FIX = Path(__file__).parent / "fixtures" / "sec"
UA = "Example Co admin@example.com"
NOW = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)
TICKERS = "https://www.sec.gov/files/company_tickers.json"
SUBS = "https://data.sec.gov/submissions/CIK0000320193.json"
ARCHIVE = "https://www.sec.gov/Archives/edgar/data/320193/"
DOCS = {
    ARCHIVE + "000100000026000003/wk-form4_1.xml": "form4_buy.xml",
    ARCHIVE + "000100000026000002/wk-form4_2.xml": "form4_sale.xml",
    ARCHIVE + "000100000026000001/wk-form4_3.xml": "form4_multi_owner.xml",
    ARCHIVE + "000100000024000009/wk-form4_4.xml": "form4_derivative.xml",
}


class Sec:
    """A fake EDGAR: serves the fixtures, records the URLs and the User-Agents."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.agents: list[str] = []
        self.down = False

    def __call__(
        self, url: str, headers: Mapping[str, str], timeout: float
    ) -> tuple[int, Mapping[str, str], bytes]:
        self.calls.append(url)
        self.agents.append(headers["User-Agent"])
        if self.down:
            raise OSError("down")
        if url == TICKERS:
            return 200, {}, (FIX / "company_tickers.json").read_bytes()
        if url == SUBS:
            return 200, {}, (FIX / "submissions.json").read_bytes()
        if url in DOCS:
            return 200, {}, (FIX / DOCS[url]).read_bytes()
        return 404, {}, b""

    def count(self, prefix: str) -> int:
        return sum(1 for c in self.calls if c.startswith(prefix))


class Time:
    def __init__(self) -> None:
        self.now = NOW

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def engine(client: TestClient) -> Engine:
    eng: Engine = client.app.state.engine  # type: ignore[attr-defined]
    return eng


def service(
    engine: Engine, sec: Sec, clock: Time | None = None, ua: str | None = UA
) -> InsiderService:
    return InsiderService(
        engine,
        Settings(_env_file=None, sec_user_agent=ua),
        send=sec,
        clock=clock or Time(),  # type: ignore[call-arg]
    )


# ------------------------------------------------------------------ symbols


@pytest.mark.parametrize(
    ("symbol", "expected"),
    [
        ("AAPL", "AAPL"),
        ("aapl", "AAPL"),
        ("BRK.B", "BRK-B"),
        ("BRK-B", "BRK-B"),
        ("VOD.L", None),
        ("^GSPC", None),
        ("EURUSD=X", None),
        ("BTC-USD", None),
        ("BTC/USD", None),
        ("BREADTH:SP500.ABOVE50", None),
        ("LOCAL:FOO", None),
        ("TOOLONGSYMBOL", None),
        ("", None),
    ],
)
def test_sec_ticker(symbol: str, expected: str | None) -> None:
    assert sec_ticker(symbol) == expected


def test_user_agent_validation() -> None:
    assert validate_user_agent("  Example Co admin@example.com ") == UA
    for bad in [
        "short@x",
        "no contact here at all",
        "Exämple Co admin@example.com",
        "x" * 201 + "@",
    ]:
        with pytest.raises(ValueError):
            validate_user_agent(bad)


# ------------------------------------------------------------------ service


def test_not_configured_and_unsupported_make_no_calls(engine: Engine) -> None:
    sec = Sec()
    out = service(engine, sec, ua=None).get("AAPL")
    assert out["status"] == "not_configured" and out["trades"] == []
    assert service(engine, sec).get("VOD.L")["status"] == "unsupported"
    assert sec.calls == []


def test_unknown_ticker(engine: Engine) -> None:
    out = service(engine, Sec()).get("ZZZZ")
    assert out["status"] == "unknown" and out["cik"] is None


def test_payload_window_summary_and_order(engine: Engine) -> None:
    sec = Sec()
    out = service(engine, sec).get("aapl", 365)
    assert (out["symbol"], out["status"], out["cik"], out["name"], out["stale"]) == (
        "AAPL",
        "ok",
        320193,
        "Apple Inc.",
        False,
    )
    assert set(sec.agents) == {UA}
    # The 2024 filing is outside the window and the 8-K is not a Form 4: never downloaded.
    assert sec.count(ARCHIVE) == 3
    assert [(t["date"], t["code"], t["shares"]) for t in out["trades"]] == [
        ("2026-12-08", "P", 1000.0),
        ("2026-12-01", "S", 400.0),
        ("2026-12-01", "S", 100.0),
        ("2026-11-18", "P", 2500.0),
    ]
    first = out["trades"][0]
    assert first == {
        "accession": "0001000000-26-000003",
        "filed": "2026-12-10",
        "date": "2026-12-08",
        "t": int(datetime(2026, 12, 8, tzinfo=UTC).timestamp()),
        "owner": "Doe Jane",
        "role": "Chief Financial Officer",
        "code": "P",
        "acquired": True,
        "shares": 1000.0,
        "price": 150.25,
        "value": 150250.0,
        "owned_after": 5000.0,
        "derivative": False,
        "url": "https://www.sec.gov/Archives/edgar/data/320193/000100000026000003/"
        "0001000000-26-000003-index.htm",
    }
    assert out["trades"][3]["owner"] == "Roe Richard; Example Capital LP"
    assert out["updated_at"] == NOW.isoformat()
    # 90 days from 2026-12-16 reaches back to 2026-09-17: all four lines count.
    assert out["summary"] == {
        "days": 90,
        "buys": 2,
        "sells": 2,
        "buy_shares": 3500.0,
        "sell_shares": 500.0,
        "net_shares": 3000.0,
        "buy_value": 175250.0,
        "sell_value": 80150.0,
        "net_value": 95100.0,
        "buyers": 2,
        "sellers": 1,
    }


def test_days_narrows_the_trades_but_not_the_summary(engine: Engine) -> None:
    svc = service(engine, Sec())
    out = svc.get("AAPL", 10)
    assert [t["date"] for t in out["trades"]] == ["2026-12-08"]
    assert out["summary"]["buys"] == 2 and out["summary"]["sells"] == 2  # still the 90 days


def test_ticker_map_is_cached_and_refreshed_after_a_day(engine: Engine) -> None:
    sec, clock = Sec(), Time()
    svc = service(engine, sec, clock)
    svc.get("AAPL")
    svc.get("ZZZZ")
    assert sec.count(TICKERS) == 1
    with Session(engine) as s:
        assert s.get(m.SecTicker, "BRK-B") is not None  # `.` and `-` spellings share one key
    clock.now += timedelta(hours=25)
    svc.get("AAPL")
    assert sec.count(TICKERS) == 2


def test_incremental_refresh_downloads_only_new_accessions(engine: Engine) -> None:
    sec, clock = Sec(), Time()
    svc = service(engine, sec, clock)
    svc.get("AAPL")
    svc.get("AAPL")
    assert (sec.count(SUBS), sec.count(ARCHIVE)) == (1, 3)  # fresh within 6 h: no new calls
    clock.now += timedelta(hours=7)
    out = svc.get("AAPL")
    assert (sec.count(SUBS), sec.count(ARCHIVE)) == (2, 3)  # list checked again, nothing new
    assert len(out["trades"]) == 4
    with Session(engine) as s:
        state = s.get(m.SecFetchState, 320193)
        assert state is not None and state.last_accession == "0001000000-26-000003"


def test_stale_rows_are_served_when_sec_is_down(engine: Engine) -> None:
    sec, clock = Sec(), Time()
    svc = service(engine, sec, clock)
    svc.get("AAPL")
    clock.now += timedelta(hours=7)
    sec.down = True
    out = svc.get("AAPL")
    assert out["stale"] is True and out["status"] == "ok" and len(out["trades"]) == 4


def test_failure_without_stored_rows_raises(engine: Engine) -> None:
    sec = Sec()
    sec.down = True
    with pytest.raises(UpstreamUnavailable):
        service(engine, sec).get("AAPL")


def test_failure_after_the_map_loaded_without_rows_raises(engine: Engine) -> None:
    sec = Sec()
    svc = service(engine, sec)
    svc.get("ZZZZ")  # loads the ticker map only
    sec.down = True
    with pytest.raises(UpstreamUnavailable):
        svc.get("AAPL")


def test_a_failed_download_keeps_what_was_stored_and_retries_the_rest(engine: Engine) -> None:
    sec, clock = Sec(), Time()
    real = sec.__call__
    flaky = {"fail": True}

    def send(url: str, headers: Mapping[str, str], timeout: float) -> Any:
        if url.endswith("000100000026000002/wk-form4_2.xml") and flaky["fail"]:
            raise OSError("reset")
        return real(url, headers, timeout)

    svc = InsiderService(
        engine,
        Settings(_env_file=None, sec_user_agent=UA),
        send=send,
        clock=clock,  # type: ignore[call-arg]
    )
    out = svc.get("AAPL")  # newest filing stored, the second fails, SEC "down" mid-way
    assert out["stale"] is True and [t["code"] for t in out["trades"]] == ["P"]
    flaky["fail"] = False
    clock.now += timedelta(minutes=6)
    out = svc.get("AAPL")  # no state yet: refresh runs again, only the missing ones are fetched
    assert out["stale"] is False and len(out["trades"]) == 4


def test_a_bad_filing_is_skipped(engine: Engine, tmp_path: Path) -> None:
    sec = Sec()
    real = sec.__call__

    def send(url: str, headers: Mapping[str, str], timeout: float) -> Any:
        if url.endswith("wk-form4_3.xml"):
            return 200, {}, (FIX / "form4_doctype.xml").read_bytes()
        return real(url, headers, timeout)

    svc = InsiderService(
        engine,
        Settings(_env_file=None, sec_user_agent=UA),
        send=send,
        clock=Time(),  # type: ignore[call-arg]
    )
    assert len(svc.get("AAPL")["trades"]) == 3


def test_filings_are_capped_per_refresh(engine: Engine, monkeypatch: pytest.MonkeyPatch) -> None:
    from tickerglass_api.services.sec import insiders

    monkeypatch.setattr(insiders, "MAX_FILINGS", 1)
    sec = Sec()
    service(engine, sec).get("AAPL")
    assert sec.count(ARCHIVE) == 1


def test_stored_user_agent_is_used_when_the_environment_has_none(engine: Engine) -> None:
    sec = Sec()
    save_user_agent(engine, "Stored Co ops@stored.example")
    service(engine, sec, ua=None).get("ZZZZ")
    assert sec.agents == ["Stored Co ops@stored.example"]


def test_environment_wins_over_the_stored_value(engine: Engine) -> None:
    sec = Sec()
    save_user_agent(engine, "Stored Co ops@stored.example")
    service(engine, sec).get("ZZZZ")
    assert sec.agents == [UA]


# ------------------------------------------------------------------ routes


def wire(client: TestClient, sec: Sec, ua: str | None = UA) -> Sec:
    app = client.app
    app.state.insiders = InsiderService(  # type: ignore[attr-defined]
        app.state.engine,
        Settings(_env_file=None, sec_user_agent=ua),
        send=sec,
        clock=Time(),  # type: ignore[attr-defined, call-arg]
    )
    return sec


def test_route_ok_unsupported_not_configured(client: TestClient) -> None:
    sec = wire(client, Sec())
    res = client.get("/api/insiders/AAPL", params={"days": 365})
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok" and len(body["trades"]) == 4
    assert set(body["summary"]) >= {
        "days",
        "buys",
        "sells",
        "buy_shares",
        "sell_shares",
        "buy_value",
        "sell_value",
        "net_value",
        "buyers",
    }
    assert client.get("/api/insiders/VOD.L").json()["status"] == "unsupported"
    assert client.get("/api/insiders/ZZZZ").json()["status"] == "unknown"
    assert sec.count(ARCHIVE) == 3
    wire(client, Sec(), ua=None)
    assert client.get("/api/insiders/AAPL").json()["status"] == "not_configured"


def test_route_validates_days_and_symbol(client: TestClient) -> None:
    wire(client, Sec())
    assert client.get("/api/insiders/AAPL", params={"days": 0}).status_code == 422
    assert client.get("/api/insiders/AAPL", params={"days": 731}).status_code == 422
    assert client.get("/api/insiders/A%20B").status_code == 422


def test_route_reports_sec_down_as_503(client: TestClient) -> None:
    sec = Sec()
    sec.down = True
    wire(client, sec)
    assert client.get("/api/insiders/AAPL").status_code == 503


def test_config_is_admin_only_and_validated(multi: Multi) -> None:
    for user in (multi.alice,):
        assert user.get("/api/sec/config").status_code == 403
        assert user.put("/api/sec/config", json={"userAgent": UA}).status_code == 403
    owner = multi.owner
    assert owner.get("/api/sec/config").json() == {
        "userAgent": None,
        "source": "none",
        "configured": False,
        "locked": False,
        "holders": {
            "enabled": False,
            "period": None,
            "prevPeriod": None,
            "window": None,
            "ingestedAt": None,
            "filers": 0,
            "securities": 0,
            "running": False,
            "error": None,
        },
        "screenerInsiders": {
            "enabled": False,
            "symbols": 0,
            "swept": 0,
            "pending": 0,
            "lastRunAt": None,
            "running": False,
            "error": None,
        },
    }
    assert owner.put("/api/sec/config", json={"userAgent": "no contact"}).status_code == 422
    res = owner.put("/api/sec/config", json={"userAgent": f"  {UA} "})
    body = res.json()
    assert body["userAgent"] == UA and body["source"] == "app" and body["configured"] is True
    assert body["locked"] is False
    assert owner.get("/api/sec/config").json()["userAgent"] == UA
    assert owner.put("/api/sec/config", json={"userAgent": None}).json()["configured"] is False


def test_config_is_locked_by_the_environment(
    make_client: Callable[..., TestClient],
) -> None:
    c = make_client(sec_user_agent=UA)
    assert c.get("/api/sec/config").json()["source"] == "env"
    assert c.get("/api/sec/config").json()["locked"] is True
    assert c.put("/api/sec/config", json={"userAgent": "Other Co x@y.example"}).status_code == 409


def test_insiders_needs_sign_in(multi: Multi) -> None:
    assert multi.new_client().get("/api/insiders/AAPL").status_code == 401


# ------------------------------------------------------------------ MCP


def test_mcp_tool(mcp_multi: Multi) -> None:
    root = mcp_multi.root
    wire(root, Sec())
    token = new_token(mcp_multi.alice, "claude")
    payload = data(call(root, token, "get_insider_trades", symbol="aapl", days=365))
    assert (
        payload["status"] == "ok" and len(payload["trades"]) == 4 and payload["truncated"] is False
    )


# ------------------------------------------------------------------ amendments, skipped filings


def test_an_amendment_replaces_the_original_it_amends(engine: Engine) -> None:
    sec = Sec()
    subs = json.loads((FIX / "submissions.json").read_text())
    # The 4/A (accession ...02, a copy of the buy with other shares) is filed after the original.
    subs["filings"]["recent"]["filingDate"][1] = "2026-12-12"
    amended = (
        (FIX / "form4_amendment.xml")
        .read_bytes()
        .replace(b"<value>1,000</value>", b"<value>1,200</value>")
    )
    real = sec.__call__

    def send(url: str, headers: Mapping[str, str], timeout: float) -> Any:
        if url == SUBS:
            return 200, {}, json.dumps(subs).encode()
        if url.endswith("000100000026000002/wk-form4_2.xml"):
            return 200, {}, amended
        return real(url, headers, timeout)

    svc = InsiderService(
        engine,
        Settings(_env_file=None, sec_user_agent=UA),
        send=send,
        clock=Time(),  # type: ignore[call-arg]
    )
    out = svc.get("AAPL")
    buys = [t for t in out["trades"] if t["code"] == "P" and t["owner"] == "Doe Jane"]
    assert [(t["accession"], t["shares"]) for t in buys] == [("0001000000-26-000002", 1200.0)]
    assert out["summary"]["buys"] == 2  # Doe's amended buy and the November one, not three


def test_an_original_filed_after_its_amendment_wins(engine: Engine) -> None:
    out = service(engine, Sec()).get("AAPL")  # fixture: the 4/A is filed before ...03
    assert sum(1 for t in out["trades"] if t["owner"] == "Doe Jane" and t["code"] == "P") == 1


def test_unusable_filings_are_fetched_once_but_network_errors_retry(engine: Engine) -> None:
    sec, clock = Sec(), Time()
    real = sec.__call__
    calls: dict[str, int] = {}
    flaky = {"fail": True}
    empty = b"<ownershipDocument><issuer><issuerCik>320193</issuerCik></issuer></ownershipDocument>"

    def send(url: str, headers: Mapping[str, str], timeout: float) -> Any:
        calls[url] = calls.get(url, 0) + 1
        if url.endswith("wk-form4_2.xml"):
            return 200, {}, empty  # no usable line
        if url.endswith("wk-form4_3.xml") and flaky["fail"]:
            raise OSError("reset")
        return real(url, headers, timeout)

    svc = InsiderService(
        engine,
        Settings(_env_file=None, sec_user_agent=UA),
        send=send,
        clock=clock,  # type: ignore[call-arg]
    )
    first = svc.get("AAPL")  # ...02 is skipped, ...01 fails at the network (retried later)
    assert first["stale"] is True
    flaky["fail"] = False
    clock.now += timedelta(hours=7)
    out = svc.get("AAPL")
    clock.now += timedelta(hours=7)
    svc.get("AAPL")
    assert len(out["trades"]) == 2
    assert calls[ARCHIVE + "000100000026000002/wk-form4_2.xml"] == 1
    assert calls[ARCHIVE + "000100000026000003/wk-form4_1.xml"] == 1
    assert calls[ARCHIVE + "000100000026000001/wk-form4_3.xml"] == 2


# ------------------------------------------------------------------ review fixes


def make_svc(engine: Engine, send: Any, clock: Time | None = None) -> InsiderService:
    return InsiderService(
        engine,
        Settings(_env_file=None, sec_user_agent=UA),  # type: ignore[call-arg]
        send=send,
        clock=clock or Time(),
    )


def test_two_originals_of_the_same_owner_and_period_both_stay(engine: Engine) -> None:
    sec = Sec()
    real = sec.__call__
    second = (
        (FIX / "form4_buy.xml").read_bytes().replace(b"<value>1,000</value>", b"<value>50</value>")
    )

    def send(url: str, headers: Mapping[str, str], timeout: float) -> Any:
        if url.endswith("000100000026000002/wk-form4_2.xml"):
            return 200, {}, second  # the fixture lists it as a 4/A: make it an original
        return real(url, headers, timeout)

    subs = json.loads((FIX / "submissions.json").read_text())
    subs["filings"]["recent"]["form"][1] = "4"

    def send2(url: str, headers: Mapping[str, str], timeout: float) -> Any:
        if url == SUBS:
            return 200, {}, json.dumps(subs).encode()
        return send(url, headers, timeout)

    out = make_svc(engine, send2).get("AAPL")
    shares = sorted(
        t["shares"] for t in out["trades"] if t["owner"] == "Doe Jane" and t["code"] == "P"
    )
    assert shares == [50.0, 1000.0]


def test_an_amendment_replaces_every_earlier_original(engine: Engine) -> None:
    # The earlier test's setup, plus a second original: the 4/A (filed last) replaces both.
    sec = Sec()
    subs = json.loads((FIX / "submissions.json").read_text())
    subs["filings"]["recent"]["filingDate"][1] = "2026-12-12"
    amended = (
        (FIX / "form4_amendment.xml")
        .read_bytes()
        .replace(b"<value>1,000</value>", b"<value>7</value>")
    )

    def send(url: str, headers: Mapping[str, str], timeout: float) -> Any:
        if url == SUBS:
            return 200, {}, json.dumps(subs).encode()
        if url.endswith("000100000026000002/wk-form4_2.xml"):
            return 200, {}, amended
        return sec(url, headers, timeout)

    out = make_svc(engine, send).get("AAPL")
    assert [
        t["shares"] for t in out["trades"] if t["owner"] == "Doe Jane" and t["code"] == "P"
    ] == [7.0]


def test_the_cap_counts_unknown_filings_and_a_backfill_continues(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tickerglass_api.services.sec import insiders

    monkeypatch.setattr(insiders, "MAX_FILINGS", 1)
    sec = Sec()
    svc = service(engine, sec)
    for expected in (1, 2, 3, 3):
        svc.get("AAPL")
        assert sec.count(ARCHIVE) == expected
    assert sec.count(SUBS) == 3  # the third read finished the backfill; the fourth found it fresh


def test_a_wider_window_refetches_even_when_fresh(engine: Engine) -> None:
    sec = Sec()
    svc = service(engine, sec)
    svc.get("AAPL", 90)
    svc.get("AAPL", 90)
    assert sec.count(SUBS) == 1
    svc.get("AAPL", 730)
    assert sec.count(SUBS) == 2
    svc.get("AAPL", 365)
    assert sec.count(SUBS) == 2


def test_another_process_storing_the_same_rows_first_is_not_an_error(engine: Engine) -> None:
    sec = Sec()
    other = service(engine, Sec())
    fired = {"done": False}

    def send(url: str, headers: Mapping[str, str], timeout: float) -> Any:
        if url.endswith("000100000026000003/wk-form4_1.xml") and not fired["done"]:
            fired["done"] = True
            other.get("AAPL")  # stores the ticker map, every filing and the state first
        return sec(url, headers, timeout)

    out = make_svc(engine, send).get("AAPL")
    assert len(out["trades"]) == 4
    with Session(engine) as s:
        assert s.scalar(select(func.count()).select_from(m.InsiderTrade)) == 4


def test_the_ticker_map_written_by_another_process_first_is_not_an_error(engine: Engine) -> None:
    sec = Sec()
    other = service(engine, Sec())
    fired = {"done": False}

    def send(url: str, headers: Mapping[str, str], timeout: float) -> Any:
        if url == TICKERS and not fired["done"]:
            fired["done"] = True
            other.get("ZZZZ")
        return sec(url, headers, timeout)

    # `other` has stored the map by the time this one writes its own copy.
    assert make_svc(engine, send).get("ZZZZ")["status"] == "unknown"


def test_a_failed_refresh_is_not_retried_for_five_minutes(engine: Engine) -> None:
    sec, clock = Sec(), Time()
    svc = service(engine, sec, clock)
    svc.get("AAPL")
    clock.now += timedelta(hours=7)
    sec.down = True
    assert svc.get("AAPL")["stale"] is True
    calls = len(sec.calls)
    clock.now += timedelta(minutes=2)
    assert svc.get("AAPL")["stale"] is True
    assert len(sec.calls) == calls  # no new request
    clock.now += timedelta(minutes=4)
    assert svc.get("AAPL")["stale"] is True
    assert len(sec.calls) > calls
    sec.down = False
    clock.now += timedelta(minutes=6)
    assert svc.get("AAPL")["stale"] is False


def test_old_trades_are_pruned_on_refresh(engine: Engine) -> None:
    sec, clock = Sec(), Time()
    svc = service(engine, sec, clock)
    svc.get("AAPL")
    with Session(engine) as s, s.begin():
        s.add(
            m.InsiderTrade(
                accession="0000000000-20-000001",
                seq=0,
                cik=320193,
                filed=NOW.date(),
                trade_date=NOW.date() - timedelta(days=900),
                owner="Old",
                owner_key="",
                role="",
                code="P",
                acquired=True,
                shares=1.0,
                derivative=False,
                amendment=False,
            )
        )
    clock.now += timedelta(hours=7)
    svc.get("AAPL")
    with Session(engine) as s:
        assert s.get(m.InsiderTrade, ("0000000000-20-000001", 0)) is None


def test_buyers_are_counted_by_owner_cik_key(engine: Engine) -> None:
    out = service(engine, Sec()).get("AAPL")
    assert out["summary"]["buyers"] == 2 and out["summary"]["sellers"] == 1
