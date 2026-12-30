"""SEC filings feed and new-filing alerts (docs/sec.md): the submissions parser, the form groups,
the service (freshness, the fetch shared with insiders, prune, stale), the routes, the alert
CRUD with owner isolation, the MCP tool and the alert job. SEC is always a fake `send`."""

import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcpkit import call, data, new_token
from multiuser import Multi, owner_id, system_maker
from sqlalchemy import Engine, delete, select, update
from sqlalchemy.orm import Session
from test_sec_insiders import FIX, NOW, SUBS, UA, Sec, Time

from tickerglass_api import models as m
from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.ownership import scope_to_owner
from tickerglass_api.providers.base import ProviderError, UpstreamUnavailable
from tickerglass_api.services.screener.lease import Lease
from tickerglass_api.services.sec.alert_job import FilingAlertJob, fire_id
from tickerglass_api.services.sec.filings import FilingsService
from tickerglass_api.services.sec.insiders import InsiderService
from tickerglass_api.services.sec.submissions import filing_group, parse_submissions
from tickerglass_api.settings import Settings

CIK = 320193


@pytest.fixture
def db(tmp_path: Path) -> Iterator[Engine]:
    url = f"sqlite:///{tmp_path}/f.db"
    run_migrations(url)
    eng = make_engine(url)
    yield eng
    eng.dispose()


def cfg(ua: str | None = UA) -> Settings:
    return Settings(_env_file=None, sec_user_agent=ua)


def svc(db: Engine, sec: Sec, clock: Time | None = None, ua: str | None = UA) -> FilingsService:
    return FilingsService(db, cfg(ua), send=sec, clock=clock or Time())


def forms(out: dict[str, Any]) -> list[str]:
    return [f["accession"] for f in out["filings"]]


# ------------------------------------------------------------------ parser and groups


@pytest.mark.parametrize(
    ("form", "group"),
    [
        ("10-K", "periodic"),
        ("10-Q", "periodic"),
        ("10-K/A", "periodic"),
        ("20-F", "periodic"),
        ("40-F", "periodic"),
        ("10-KT", "periodic"),
        ("8-K", "current"),
        ("8-K/A", "current"),
        ("6-K", "current"),
        ("SC 13D", "ownership"),
        ("SC 13G/A", "ownership"),
        ("SCHEDULE 13D", "ownership"),
        ("SCHEDULE 13G/A", "ownership"),
        ("DEF 14A", "proxy"),
        ("DEFA14A", "proxy"),
        ("PRE 14A", "proxy"),
        ("S-1", "offering"),
        ("S-3", "offering"),
        ("F-1", "offering"),
        ("F-3", "offering"),
        ("424B5", "offering"),
        ("424B2", "offering"),
        ("144", "other"),
        ("CORRESP", "other"),
    ],
)
def test_filing_group(form: str, group: str) -> None:
    assert filing_group(form) == group


def test_parse_submissions_all_columns() -> None:
    subs = parse_submissions(json.loads((FIX / "submissions.json").read_text()))
    assert subs.name == "Apple Inc."
    by = {f.accession: f for f in subs.filings}
    k8 = by["0000320193-26-000090"]
    assert k8.form == "8-K" and k8.items == "5.02" and k8.report_date is not None
    assert k8.accepted == datetime(2026, 12, 15, 21, 30, tzinfo=UTC)
    # the filing date order, newest first
    dates = [f.filed for f in subs.filings]
    assert dates == sorted(dates, reverse=True)
    assert by["0000320193-26-000010"].accepted is None  # no acceptance time given


def test_parse_submissions_tolerates_missing_optional_columns_and_junk() -> None:
    data_ = {
        "filings": {
            "recent": {
                "accessionNumber": ["0000320193-26-000001", "bad", "0000320193-26-000002", None],
                "form": ["10-K", "8-K", "", "10-Q"],
                "filingDate": ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"],
            }
        }
    }
    subs = parse_submissions(data_)
    assert [f.accession for f in subs.filings] == ["0000320193-26-000001"]
    only = subs.filings[0]
    assert only.accepted is None and only.items is None and only.primary_doc == ""
    assert subs.name == ""


@pytest.mark.parametrize("bad", [{}, {"filings": {}}, {"filings": {"recent": {"form": []}}}, []])
def test_parse_submissions_rejects_an_unexpected_answer(bad: Any) -> None:
    with pytest.raises(ProviderError):
        parse_submissions(bad)


# ------------------------------------------------------------------ service


def test_statuses_make_no_calls_when_unsupported_or_not_configured(db: Engine) -> None:
    sec = Sec()
    assert svc(db, sec).get("VOD.L")["status"] == "unsupported"
    assert svc(db, sec, ua=None).get("AAPL")["status"] == "not_configured"
    assert sec.calls == []
    assert svc(db, sec).get("ZZZZ")["status"] == "unknown"
    assert sec.count(SUBS) == 0


def test_payload_lists_the_feed_without_insider_forms_or_old_rows(db: Engine) -> None:
    out = svc(db, Sec()).get("AAPL")
    assert out["status"] == "ok" and out["cik"] == CIK and out["name"] == "Apple Inc."
    assert out["stale"] is False and out["updated_at"] is not None
    assert forms(out) == [
        "0000320193-26-000090",  # 8-K 2026-12-15
        "0001000000-26-000004",  # 8-K 2026-11-01
        "0000320193-26-000100",  # 10-K 2026-10-31
        "0000320193-26-000070",  # 10-Q
        "0000320193-26-000020",  # 424B5
        "0000902664-26-000500",  # SC 13G/A
        "0000320193-26-000010",  # DEF 14A
    ]  # no 3 / 4 / 4/A, and the 2024-10-31 10-K is older than two years
    first = out["filings"][0]
    assert set(first) == {
        "accession",
        "form",
        "group",
        "filed",
        "accepted",
        "report_date",
        "description",
        "items",
        "url",
        "doc_url",
    }
    assert first["group"] == "current" and first["items"] == ["5.02"]
    assert first["accepted"] == "2026-12-15T21:30:00+00:00"
    assert first["url"].endswith("/320193/000032019326000090/0000320193-26-000090-index.htm")
    assert first["doc_url"].endswith("/320193/000032019326000090/aapl-8k.htm")
    two = out["filings"][1]
    assert two["items"] == ["2.02", "9.01"]
    tenk = out["filings"][2]
    assert tenk["report_date"] == "2026-09-26" and tenk["items"] == []


def test_limit_and_group_filter(db: Engine) -> None:
    service = svc(db, Sec())
    assert len(service.get("AAPL", 3)["filings"]) == 3
    only = service.get("AAPL", 100, "periodic")
    assert [f["form"] for f in only["filings"]] == ["10-K", "10-Q"]


def test_freshness_one_hour(db: Engine) -> None:
    sec, clock = Sec(), Time()
    service = svc(db, sec, clock)
    service.get("AAPL")
    service.get("AAPL")
    assert sec.count(SUBS) == 1
    clock.now = NOW + timedelta(minutes=59)
    service.get("AAPL")
    assert sec.count(SUBS) == 1
    clock.now = NOW + timedelta(hours=1, minutes=1)
    service.get("AAPL")
    assert sec.count(SUBS) == 2


def test_an_insider_refresh_also_refreshes_the_feed(db: Engine) -> None:
    sec, clock = Sec(), Time()
    InsiderService(db, cfg(), send=sec, clock=clock).get("AAPL")
    assert sec.count(SUBS) == 1
    out = svc(db, sec, clock).get("AAPL")
    assert sec.count(SUBS) == 1  # served from what the insider fetch stored
    assert len(out["filings"]) == 7


def test_the_feed_refresh_prunes_old_rows(db: Engine) -> None:
    with Session(db) as s, s.begin():
        s.add(
            m.SecFiling(
                accession="0000320193-22-000001",
                cik=CIK,
                form="10-K",
                filed=datetime(2022, 1, 1).date(),
                primary_doc="",
            )
        )
    out = svc(db, Sec()).get("AAPL")
    assert "0000320193-22-000001" not in forms(out)
    with Session(db) as s:
        assert s.get(m.SecFiling, "0000320193-22-000001") is None


def test_stale_when_sec_is_down_and_503_style_error_without_data(db: Engine) -> None:
    sec, clock = Sec(), Time()
    service = svc(db, sec, clock)
    sec.down = True
    with pytest.raises(UpstreamUnavailable):
        service.get("AAPL")
    sec.down = False
    clock.now = NOW + timedelta(minutes=10)  # past the 5 minute back-off
    assert service.get("AAPL")["stale"] is False
    sec.down = True
    clock.now = NOW + timedelta(hours=3)
    out = service.get("AAPL")
    assert out["stale"] is True and len(out["filings"]) == 7
    # and no new try inside the back-off
    calls = len(sec.calls)
    clock.now = NOW + timedelta(hours=3, minutes=1)
    assert service.get("AAPL")["stale"] is True
    assert len(sec.calls) == calls


# ------------------------------------------------------------------ routes


def wire(client: TestClient, sec: Sec, ua: str | None = UA) -> Sec:
    app = client.app
    app.state.filings = FilingsService(  # type: ignore[attr-defined]
        app.state.engine,  # type: ignore[attr-defined]
        cfg(ua),
        send=sec,
        clock=Time(),
    )
    return sec


def test_filings_route(client: TestClient) -> None:
    wire(client, Sec())
    res = client.get("/api/filings/AAPL", params={"limit": 2})
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok" and len(body["filings"]) == 2
    assert client.get("/api/filings/VOD.L").json()["status"] == "unsupported"
    assert client.get("/api/filings/ZZZZ").json()["status"] == "unknown"
    assert client.get("/api/filings/AAPL", params={"limit": 0}).status_code == 422
    assert client.get("/api/filings/AAPL", params={"limit": 301}).status_code == 422
    assert client.get("/api/filings/A%20B").status_code == 422
    wire(client, Sec(), ua=None)
    assert client.get("/api/filings/AAPL").json()["status"] == "not_configured"


def test_filings_route_reports_sec_down_as_503(client: TestClient) -> None:
    sec = Sec()
    sec.down = True
    wire(client, sec)
    assert client.get("/api/filings/AAPL").status_code == 503


def test_filings_route_needs_sign_in(multi: Multi) -> None:
    wire(multi.root, Sec())
    assert multi.new_client().get("/api/filings/AAPL").status_code == 401
    assert multi.alice.get("/api/filings/AAPL").status_code == 200


def test_mcp_tool(mcp_multi: Multi) -> None:
    wire(mcp_multi.root, Sec())
    token = new_token(mcp_multi.alice, "claude")
    out = data(call(mcp_multi.root, token, "get_sec_filings", symbol="AAPL", group="periodic"))
    assert out["status"] == "ok" and [f["form"] for f in out["filings"]] == ["10-K", "10-Q"]
    out = data(call(mcp_multi.root, token, "get_sec_filings", symbol="VOD.L"))
    assert out["status"] == "unsupported"


# ------------------------------------------------------------------ alert CRUD

BODY = {"groups": ["current", "periodic"], "notify": {"toast": True, "ntfy": True}}


def test_alert_crud_camel_case_and_isolation(multi: Multi) -> None:
    wire(multi.root, Sec())
    alice, bob = multi.alice, multi.bob
    assert alice.get("/api/filing-alerts").json() == {"alerts": []}
    res = alice.put("/api/filing-alerts/aapl", json=BODY)
    assert res.status_code == 200, res.text
    one = res.json()
    assert set(one) == {"id", "symbol", "groups", "notify", "active", "createdAt", "updatedAt"}
    assert one["symbol"] == "AAPL" and one["groups"] == ["current", "periodic"]
    assert one["active"] is True and one["notify"]["ntfy"] is True and "webhookUrl" in one["notify"]
    # update keeps the id; groups are de-duplicated
    upd = alice.put(
        "/api/filing-alerts/AAPL",
        json={"groups": ["proxy", "proxy"], "notify": {}, "active": False},
    ).json()
    assert upd["id"] == one["id"] and upd["groups"] == ["proxy"] and upd["active"] is False
    assert [a["id"] for a in alice.get("/api/filing-alerts").json()["alerts"]] == [one["id"]]
    # bob sees nothing and has his own alert of the same symbol
    assert bob.get("/api/filing-alerts").json() == {"alerts": []}
    assert bob.delete("/api/filing-alerts/AAPL").status_code == 404
    other = bob.put("/api/filing-alerts/AAPL", json=BODY).json()
    assert other["id"] != one["id"]
    assert alice.delete("/api/filing-alerts/AAPL").status_code == 204
    assert alice.delete("/api/filing-alerts/AAPL").status_code == 404
    assert [a["id"] for a in bob.get("/api/filing-alerts").json()["alerts"]] == [other["id"]]


def test_alert_validation(multi: Multi) -> None:
    wire(multi.root, Sec())
    alice = multi.alice
    put = alice.put
    assert put("/api/filing-alerts/VOD.L", json=BODY).status_code == 422  # not US
    assert put("/api/filing-alerts/ZZZZ", json=BODY).status_code == 422  # SEC does not know it
    assert put("/api/filing-alerts/AAPL", json={"groups": [], "notify": {}}).status_code == 422
    assert (
        put("/api/filing-alerts/AAPL", json={"groups": ["nope"], "notify": {}}).status_code == 422
    )
    assert put("/api/filing-alerts/AAPL", json={"notify": {}}).status_code == 422
    bad_url = {
        "groups": ["current"],
        "notify": {"webhook": True, "webhookUrl": "http://127.0.0.1/x"},
    }
    assert put("/api/filing-alerts/AAPL", json=bad_url).status_code == 422
    assert alice.get("/api/filing-alerts").json() == {"alerts": []}
    wire(multi.root, Sec(), ua=None)
    assert put("/api/filing-alerts/AAPL", json=BODY).status_code == 422  # not configured


def test_alert_limit_per_user(multi: Multi, monkeypatch: pytest.MonkeyPatch) -> None:
    from tickerglass_api.routes import filing_alerts

    wire(multi.root, Sec())
    monkeypatch.setattr(filing_alerts, "MAX_FILING_ALERTS", 1)
    assert multi.alice.put("/api/filing-alerts/AAPL", json=BODY).status_code == 200
    assert multi.alice.put("/api/filing-alerts/TSLA", json=BODY).status_code == 422
    # updating the existing one is still fine, and bob has his own quota
    assert multi.alice.put("/api/filing-alerts/AAPL", json=BODY).status_code == 200
    assert multi.bob.put("/api/filing-alerts/TSLA", json=BODY).status_code == 200


def test_reactivating_restarts_from_now(multi: Multi) -> None:
    wire(multi.root, Sec())
    one = multi.alice.put("/api/filing-alerts/AAPL", json={**BODY, "active": False}).json()
    engine: Engine = multi.root.app.state.engine  # type: ignore[attr-defined]
    old = datetime(2020, 1, 1, tzinfo=UTC)
    with system_maker(engine)() as s, s.begin():
        row = s.execute(select(m.FilingAlert)).scalar_one()
        row.cursor = row.since = old
    multi.alice.put("/api/filing-alerts/AAPL", json={**BODY, "active": True})
    with system_maker(engine)() as s:
        cursor = s.scalar(select(m.FilingAlert.cursor).where(m.FilingAlert.id == one["id"]))
    assert cursor is not None and cursor.replace(tzinfo=UTC) > old


# ------------------------------------------------------------------ the job


class Hub:
    def __init__(self) -> None:
        self.frames: list[tuple[str, dict[str, Any], str | None]] = []

    def publish_threadsafe(
        self, topic: str, frame: dict[str, Any], owner_id: str | None = None
    ) -> None:
        self.frames.append((topic, frame, owner_id))


class Wake:
    def __init__(self) -> None:
        self.n = 0

    def wake(self) -> None:
        self.n += 1


def make_user(db: Engine, name: str) -> str:
    uid = name.ljust(32, "0")
    with Session(db) as s:
        s.add(m.User(id=uid, name=name, role="user", created_at=NOW))
        s.commit()
    return uid


def add_alert(
    db: Engine,
    owner: str,
    *,
    symbol: str = "AAPL",
    groups: list[str] | None = None,
    cursor: datetime = datetime(2026, 12, 1, tzinfo=UTC),
    active: bool = True,
    cik: int = CIK,
    notify: dict[str, Any] | None = None,
) -> str:
    aid = f"{owner[:4]}-{symbol}".ljust(36, "x")[:36]
    with Session(db) as s:
        scope_to_owner(s, owner)
        s.add(
            m.FilingAlert(
                id=aid,
                symbol=symbol,
                cik=cik,
                groups=groups or ["current", "periodic"],
                notify=notify or {"toast": True},
                active=active,
                since=cursor,
                cursor=cursor,
                created_at=NOW,
                updated_at=NOW,
            )
        )
        s.commit()
    return aid


def make_job(db: Engine, sec: Sec, clock: Time, ua: str | None = UA, **kw: Any) -> FilingAlertJob:
    service = svc(db, sec, clock, ua)
    return FilingAlertJob(
        db,
        cfg(ua),
        filings=lambda: service,
        hub=lambda: Hub(),  # type: ignore[arg-type,return-value]
        dispatcher=lambda: Wake(),  # type: ignore[arg-type,return-value]
        now=clock,
        **kw,
    )


def log_rows(db: Engine) -> list[m.AlertLog]:
    with system_maker(db)() as s:
        return list(s.scalars(select(m.AlertLog).order_by(m.AlertLog.id)))


def cursor_of(db: Engine, aid: str) -> datetime:
    with system_maker(db)() as s:
        value = s.scalar(select(m.FilingAlert.cursor).where(m.FilingAlert.id == aid))
    assert value is not None
    return value.replace(tzinfo=UTC)


def test_fire_id_fits_the_column() -> None:
    fid = fire_id("a" * 36, "0000320193-26-000090")
    assert len(fid) == 36 and fid.startswith("filing:")
    assert fid != fire_id("b" * 36, "0000320193-26-000090")


def test_job_fires_new_filings_once_oldest_first_and_moves_the_cursor(db: Engine) -> None:
    owner = owner_id(db)
    aid = add_alert(db, owner, cursor=datetime(2026, 10, 1, tzinfo=UTC))
    sec, clock = Sec(), Time()
    job = make_job(db, sec, clock)
    assert job.tick() == 3
    rows = log_rows(db)
    assert [r.kind for r in rows] == ["filing"] * 3
    assert [r.values["accession"] for r in rows] == [
        "0000320193-26-000100",  # 10-K 10-31
        "0001000000-26-000004",  # 8-K 11-01
        "0000320193-26-000090",  # 8-K 12-15
    ]
    first = rows[0]
    assert first.owner_id == owner and first.symbol == "AAPL" and first.alert_id is None
    assert first.message == "AAPL filed 10-K" and first.interval == "1d" and not first.read
    # idempotent: a second pass and a fresh job fire nothing
    assert job.tick() == 0
    assert make_job(db, sec, clock).tick() == 0
    assert len(log_rows(db)) == 3
    assert cursor_of(db, aid) == datetime(2026, 12, 15, 21, 30, tzinfo=UTC)


def test_job_groups_filter_and_no_backfill(db: Engine) -> None:
    owner = owner_id(db)
    # cursor before every filing of the fixture: only the group decides
    add_alert(db, owner, groups=["periodic"], cursor=datetime(2026, 1, 1, tzinfo=UTC))
    job = make_job(db, Sec(), Time())
    assert job.tick() == 2  # 10-K and 10-Q
    assert sorted(r.values["form"] for r in log_rows(db)) == ["10-K", "10-Q"]
    assert all(r.values["group"] == "periodic" for r in log_rows(db))


def test_job_new_alert_starts_from_now_without_backfill(db: Engine) -> None:
    owner = owner_id(db)
    add_alert(db, owner, cursor=NOW)  # created "now": the fixture's filings are all older
    assert make_job(db, Sec(), Time()).tick() == 0
    assert log_rows(db) == []


def test_job_message_values_and_delivery(db: Engine) -> None:
    owner = owner_id(db)
    add_alert(
        db,
        owner,
        groups=["current"],
        cursor=datetime(2026, 10, 1, tzinfo=UTC),
        notify={"toast": True, "ntfy": True},
    )
    sec, clock = Sec(), Time()
    job = make_job(db, sec, clock)
    assert job.tick() == 2
    newest, oldest = log_rows(db)[1], log_rows(db)[0]
    assert oldest.message == "AAPL filed 8-K · Items 2.02, 9.01"
    assert newest.message == "AAPL filed 8-K · Items 5.02"
    assert newest.values == {
        "form": "8-K",
        "group": "current",
        "accession": "0000320193-26-000090",
        "url": "https://www.sec.gov/Archives/edgar/data/320193/000032019326000090/0000320193-26-000090-index.htm",
        "items": ["5.02"],
    }
    with system_maker(db)() as s:
        channels = [d.channel for d in s.scalars(select(m.AlertDelivery))]
    assert channels == ["ntfy", "ntfy"]  # recorded (failed when the channel is not configured)


def test_job_caps_ten_per_alert_and_continues_next_pass(db: Engine) -> None:
    owner = owner_id(db)
    aid = add_alert(db, owner, groups=["other"], cursor=datetime(2026, 1, 1, tzinfo=UTC))
    with Session(db) as s, s.begin():
        for i in range(25):
            s.add(
                m.SecFiling(
                    accession=f"0000320193-26-9{i:05d}",
                    cik=CIK,
                    form="CORRESP",
                    filed=datetime(2026, 12, 10).date(),
                    accepted_at=datetime(2026, 12, 10, 12, i, tzinfo=UTC),
                    primary_doc="",
                )
            )
    sec, clock = Sec(), Time()
    job = make_job(db, sec, clock)
    assert job.tick() == 10
    accessions = [r.values["accession"] for r in log_rows(db)]
    assert accessions == sorted(accessions) and len(accessions) == 10
    assert job.tick() == 10
    assert job.tick() == 5
    assert job.tick() == 0
    assert len({r.values["accession"] for r in log_rows(db)}) == 25
    assert cursor_of(db, aid) == datetime(2026, 12, 10, 12, 24, tzinfo=UTC)


def test_job_without_acceptance_time_uses_the_filing_date(db: Engine) -> None:
    owner = owner_id(db)
    add_alert(db, owner, groups=["proxy"], cursor=datetime(2026, 1, 9, 12, 0, tzinfo=UTC))
    assert make_job(db, Sec(), Time()).tick() == 1  # DEF 14A filed 2026-01-10, no time
    add_alert(
        db, make_user(db, "bob"), groups=["proxy"], cursor=datetime(2026, 1, 10, 0, 0, tzinfo=UTC)
    )
    # a filing without a time counts as arrived at the end of its day: same-day still fires
    assert make_job(db, Sec(), Time()).tick() == 1


def test_job_idle_when_not_configured_or_nothing_active(db: Engine) -> None:
    owner = owner_id(db)
    sec = Sec()
    assert make_job(db, sec, Time()).tick() == 0  # no alerts at all
    add_alert(db, owner, cursor=datetime(2026, 1, 1, tzinfo=UTC))
    assert make_job(db, sec, Time(), ua=None).tick() == 0
    assert sec.calls == [] and log_rows(db) == []
    with Session(db) as s:
        scope_to_owner(s, owner)
        alert = s.scalars(select(m.FilingAlert)).one()
        alert.active = False
        s.commit()
    assert make_job(db, sec, Time()).tick() == 0
    assert sec.calls == []


def test_job_refreshes_each_cik_once_and_only_when_older_than_ten_minutes(db: Engine) -> None:
    alice, bob = owner_id(db), make_user(db, "bob")
    add_alert(db, alice)
    add_alert(db, bob)
    sec, clock = Sec(), Time()
    job = make_job(db, sec, clock)
    job.tick()
    assert sec.count(SUBS) == 1
    clock.now = NOW + timedelta(minutes=5)
    job.tick()
    assert sec.count(SUBS) == 1
    clock.now = NOW + timedelta(minutes=11)
    job.tick()
    assert sec.count(SUBS) == 2


def test_job_serves_stored_rows_when_sec_is_down(db: Engine) -> None:
    owner = owner_id(db)
    add_alert(db, owner, cursor=datetime(2026, 12, 1, tzinfo=UTC))
    sec = Sec()
    sec.down = True
    job = make_job(db, sec, Time())
    assert job.tick() == 0  # nothing stored, nothing fires, no exception
    sec.down = False
    clock = Time()
    clock.now = NOW + timedelta(minutes=10)
    assert make_job(db, sec, clock).tick() == 1


def test_users_are_isolated_and_one_failure_does_not_stop_the_rest(
    db: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    alice, bob = owner_id(db), make_user(db, "bob")
    old = datetime(2026, 12, 1, tzinfo=UTC)
    alice_alert = add_alert(db, alice, cursor=old)
    add_alert(db, bob, cursor=old)
    sec, clock = Sec(), Time()
    job = make_job(db, sec, clock)
    real = job._fire_alert

    def flaky(session: Session, alert_id: str) -> int:
        if alert_id == alice_alert:
            raise RuntimeError("boom")
        return real(session, alert_id)

    monkeypatch.setattr(job, "_fire_alert", flaky)
    assert job.tick() == 1
    rows = log_rows(db)
    assert len(rows) == 1 and rows[0].owner_id == bob  # alice's pass failed, bob's went on
    monkeypatch.undo()
    assert job.tick() == 1  # alice's catches up on the next pass
    assert {r.owner_id for r in log_rows(db)} == {alice, bob}


def test_each_user_gets_only_their_own_alert_entries(db: Engine) -> None:
    alice, bob = owner_id(db), make_user(db, "bob")
    add_alert(db, alice, groups=["periodic"], cursor=datetime(2026, 1, 1, tzinfo=UTC))
    add_alert(db, bob, groups=["current"], cursor=datetime(2026, 12, 1, tzinfo=UTC))
    assert make_job(db, Sec(), Time()).tick() == 3
    by_owner: dict[str, list[str]] = {}
    for r in log_rows(db):
        by_owner.setdefault(r.owner_id, []).append(r.values["form"])
    assert sorted(by_owner[alice]) == ["10-K", "10-Q"] and by_owner[bob] == ["8-K"]


def test_disabled_users_get_nothing(db: Engine) -> None:
    bob = make_user(db, "bob")
    add_alert(db, bob, cursor=datetime(2026, 1, 1, tzinfo=UTC))
    with Session(db) as s:
        user = s.get(m.User, bob)
        assert user is not None
        user.disabled = True
        s.commit()
    assert make_job(db, Sec(), Time()).tick() == 0


def test_lease_held_elsewhere_skips_the_pass(db: Engine) -> None:
    add_alert(db, owner_id(db), cursor=datetime(2026, 1, 1, tzinfo=UTC))
    assert Lease(db, "sec-filings", owner="other").acquire(NOW)
    sec = Sec()
    assert make_job(db, sec, Time()).tick() == 0
    assert sec.calls == [] and log_rows(db) == []


def test_filing_entries_come_back_from_the_alert_log_route(multi: Multi) -> None:
    wire(multi.root, Sec())
    engine: Engine = multi.root.app.state.engine  # type: ignore[attr-defined]
    multi.alice.put("/api/filing-alerts/AAPL", json={**BODY, "groups": ["current"]})
    with system_maker(engine)() as s, s.begin():
        row = s.execute(select(m.FilingAlert)).scalar_one()
        row.cursor = row.since = datetime(2026, 12, 1, tzinfo=UTC)
    service = multi.root.app.state.filings  # type: ignore[attr-defined]
    job = FilingAlertJob(
        engine,
        cfg(),
        filings=lambda: service,
        hub=lambda: multi.root.app.state.live_hub,  # type: ignore[attr-defined]
        dispatcher=lambda: multi.root.app.state.dispatcher,  # type: ignore[attr-defined]
        now=Time(),
    )
    assert job.tick() == 1
    log = multi.alice.get("/api/alerts/log").json()
    [entry] = log["entries"]
    assert entry["symbol"] == "AAPL" and entry["values"]["form"] == "8-K"
    assert entry["alertId"] is None and entry["message"].startswith("AAPL filed 8-K")
    assert multi.bob.get("/api/alerts/log").json()["entries"] == []


# ------------------------------------------------------------------ cursor look-back


def seed_filings(
    db: Engine, stamps: list[datetime | None], form: str = "CORRESP", day: int = 10
) -> list[str]:
    out: list[str] = []
    with Session(db) as s, s.begin():
        for i, stamp in enumerate(stamps):
            acc = f"0000320193-26-8{day:02d}{i:03d}"
            out.append(acc)
            s.add(
                m.SecFiling(
                    accession=acc,
                    cik=CIK,
                    form=form,
                    filed=datetime(2026, 12, day).date(),
                    accepted_at=stamp,
                    primary_doc="",
                )
            )
    return out


def test_eleven_filings_with_one_stamp_all_fire_once_across_two_passes(db: Engine) -> None:
    add_alert(db, owner_id(db), groups=["other"], cursor=datetime(2026, 12, 1, tzinfo=UTC))
    seed_filings(db, [datetime(2026, 12, 10, 12, 0, tzinfo=UTC)] * 11)
    job = make_job(db, Sec(), Time())
    assert job.tick() == 10
    assert job.tick() == 1
    assert job.tick() == 0
    assert len({r.values["accession"] for r in log_rows(db)}) == 11 == len(log_rows(db))


def test_a_late_arriving_earlier_accepted_filing_fires(db: Engine) -> None:
    aid = add_alert(db, owner_id(db), groups=["other"], cursor=datetime(2026, 12, 1, tzinfo=UTC))
    seed_filings(db, [datetime(2026, 12, 10, 12, 0, tzinfo=UTC)])
    job = make_job(db, Sec(), Time())
    assert job.tick() == 1
    # stored later, but accepted earlier than the cursor (within a day)
    with Session(db) as s, s.begin():
        s.add(
            m.SecFiling(
                accession="0000320193-26-870001",
                cik=CIK,
                form="CORRESP",
                filed=datetime(2026, 12, 10).date(),
                accepted_at=datetime(2026, 12, 10, 9, 0, tzinfo=UTC),
                primary_doc="",
            )
        )
    assert job.tick() == 1
    assert job.tick() == 0  # and no re-fire of either
    assert len(log_rows(db)) == 2
    assert cursor_of(db, aid) == datetime(2026, 12, 10, 12, 0, tzinfo=UTC)


def test_a_filing_older_than_the_lookback_or_before_the_start_does_not_fire(db: Engine) -> None:
    add_alert(db, owner_id(db), groups=["other"], cursor=datetime(2026, 12, 10, 12, 0, tzinfo=UTC))
    seed_filings(
        db, [datetime(2026, 12, 8, 12, 0, tzinfo=UTC), datetime(2026, 12, 10, 11, 0, tzinfo=UTC)]
    )
    assert make_job(db, Sec(), Time()).tick() == 0  # both are not after `since` (= the cursor)


def test_a_same_day_filing_without_a_time_fires(db: Engine) -> None:
    add_alert(db, owner_id(db), groups=["other"], cursor=datetime(2026, 12, 10, 9, 0, tzinfo=UTC))
    seed_filings(db, [None])
    job = make_job(db, Sec(), Time())
    assert job.tick() == 1
    assert job.tick() == 0


def test_the_job_refreshes_at_most_500_issuers_per_pass_oldest_first(
    db: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tickerglass_api.services.sec import alert_job

    monkeypatch.setattr(alert_job, "MAX_CIKS_PER_PASS", 2)
    owner = owner_id(db)
    for i, cik in enumerate([CIK, 1067983, 1318605]):
        add_alert(db, owner, symbol=["AAPL", "BRK-B", "TSLA"][i], cik=cik)
    with Session(db) as s, s.begin():
        s.add(m.SecFetchState(cik=CIK, filings_checked_at=NOW - timedelta(hours=2)))
    job = make_job(db, Sec(), Time())
    assert job._due_ciks({CIK, 1067983, 1318605}) == [1067983, 1318605]


# ------------------------------------------------------------------ edits


def test_adding_groups_restarts_from_now_but_removing_does_not(multi: Multi) -> None:
    wire(multi.root, Sec())
    engine: Engine = multi.root.app.state.engine  # type: ignore[attr-defined]
    multi.alice.put("/api/filing-alerts/AAPL", json={**BODY, "groups": ["current", "periodic"]})
    old = datetime(2020, 1, 1, tzinfo=UTC)

    def reset() -> None:
        with system_maker(engine)() as s, s.begin():
            row = s.execute(select(m.FilingAlert)).scalar_one()
            row.cursor = row.since = old

    def since() -> datetime:
        with system_maker(engine)() as s:
            v = s.scalar(select(m.FilingAlert.since))
        assert v is not None
        return v.replace(tzinfo=UTC)

    reset()
    multi.alice.put("/api/filing-alerts/AAPL", json={**BODY, "groups": ["current"]})
    assert since() == old
    multi.alice.put("/api/filing-alerts/AAPL", json={**BODY, "groups": ["current", "proxy"]})
    assert since() > old
    reset()
    multi.alice.patch("/api/filing-alerts/AAPL", json={"groups": ["proxy"]})
    assert since() == old
    multi.alice.patch("/api/filing-alerts/AAPL", json={"groups": ["proxy", "offering"]})
    assert since() > old


def test_patch_changes_only_the_given_fields(multi: Multi) -> None:
    wire(multi.root, Sec())
    alice = multi.alice
    assert alice.patch("/api/filing-alerts/AAPL", json={"active": False}).status_code == 404
    one = alice.put("/api/filing-alerts/AAPL", json=BODY).json()
    res = alice.patch("/api/filing-alerts/aapl", json={"active": False})
    assert res.status_code == 200
    got = res.json()
    assert got["id"] == one["id"] and got["active"] is False
    assert got["groups"] == one["groups"] and got["notify"] == one["notify"]
    got = alice.patch("/api/filing-alerts/AAPL", json={"notify": {"email": True}}).json()
    assert got["notify"]["email"] is True and got["active"] is False
    got = alice.patch("/api/filing-alerts/AAPL", json={"groups": ["other"], "active": True}).json()
    assert got["groups"] == ["other"] and got["active"] is True
    assert alice.patch("/api/filing-alerts/AAPL", json={"groups": []}).status_code == 422
    assert alice.patch("/api/filing-alerts/AAPL", json={"groups": ["x"]}).status_code == 422
    assert alice.patch("/api/filing-alerts/AAPL", json={"bogus": 1}).status_code == 422
    assert multi.bob.patch("/api/filing-alerts/AAPL", json={"active": True}).status_code == 404


# ------------------------------------------------------------------ bundle


def test_bundle_round_trip_and_lenient_import(multi: Multi) -> None:
    wire(multi.root, Sec())
    alice, bob = multi.alice, multi.bob
    alice.put("/api/filing-alerts/AAPL", json={**BODY, "active": False})
    bundle = alice.get("/api/export").json()
    [item] = bundle["filingAlerts"]
    assert item["symbol"] == "AAPL" and item["groups"] == ["current", "periodic"]
    assert item["active"] is False and item["cik"] == CIK and item["notify"]["ntfy"] is True
    # into another user
    res = bob.post("/api/import", json={"version": 1, "app": "tickerglass", "filingAlerts": [item]})
    assert res.status_code == 200, res.text
    assert res.json()["filingAlerts"] == {"created": 1, "updated": 0, "deleted": 0, "skipped": 0}
    [mine] = bob.get("/api/filing-alerts").json()["alerts"]
    assert mine["symbol"] == "AAPL" and mine["active"] is False
    assert [a["id"] for a in alice.get("/api/filing-alerts").json()["alerts"]] != [mine["id"]]
    # again: an update, not a duplicate
    again = bob.post(
        "/api/import", json={"version": 1, "app": "tickerglass", "filingAlerts": [item]}
    )
    assert again.json()["filingAlerts"]["updated"] == 1
    assert len(bob.get("/api/filing-alerts").json()["alerts"]) == 1
    # a non-US symbol and one without a known CIK are skipped, counted, not an error
    odd = {**item, "symbol": "VOD.L"}
    nocik = {**item, "symbol": "ZZZZ", "cik": None}
    res = bob.post(
        "/api/import", json={"version": 1, "app": "tickerglass", "filingAlerts": [odd, nocik]}
    )
    assert res.status_code == 200 and res.json()["filingAlerts"]["skipped"] == 2
    # replace mode with the section removes what is not in it
    res = bob.post(
        "/api/import?mode=replace&confirm=true",
        json={"version": 1, "app": "tickerglass", "filingAlerts": []},
    )
    assert res.status_code == 200 and res.json()["filingAlerts"]["deleted"] == 1
    assert bob.get("/api/filing-alerts").json() == {"alerts": []}
    dup = bob.post(
        "/api/import", json={"version": 1, "app": "tickerglass", "filingAlerts": [item, item]}
    )
    assert dup.status_code == 422


def test_clearing_the_alert_log_does_not_announce_filings_again(db: Engine) -> None:
    add_alert(db, owner_id(db), groups=["other"])
    seed_filings(db, [datetime(2026, 12, 10, 12, 0, tzinfo=UTC)] * 11)
    job = make_job(db, Sec(), Time())

    def clear() -> None:
        with system_maker(db)() as s:
            s.execute(delete(m.AlertLog))
            s.commit()

    assert job.tick() == 10
    clear()
    assert job.tick() == 1  # only the one over the cap
    clear()
    assert job.tick() == 0


def test_an_alert_from_before_the_upgrade_does_not_announce_again(db: Engine) -> None:
    stamp = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
    # As upgraded: the cursor is on an announced filing, nothing recorded, the log cleared.
    aid = add_alert(db, owner_id(db), groups=["other"], cursor=stamp)
    with system_maker(db)() as s:
        s.execute(update(m.FilingAlert).values(since=stamp - timedelta(days=30)))
        s.commit()
    seed_filings(db, [stamp - timedelta(hours=2), stamp, stamp + timedelta(hours=2)])
    job = make_job(db, Sec(), Time())
    assert job.tick() == 1
    assert job.tick() == 0
    assert cursor_of(db, aid) == stamp + timedelta(hours=2)
