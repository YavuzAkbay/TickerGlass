"""Economic calendar: parsers on trimmed real documents, the BLS table, storage, the job, the
route and the digest section. No network: the job gets a fake client or a fake `send`."""

from collections import Counter
from collections.abc import Callable, Iterator, Mapping
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from tickerglass_api import models as m
from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.ownership import scope_to_owner
from tickerglass_api.providers.base import ProviderError, UpstreamUnavailable
from tickerglass_api.services.digest.build import DigestData, build_digest
from tickerglass_api.services.digest.gather import gather
from tickerglass_api.services.digest.prefs import DigestPrefs, Sections, lenient_prefs
from tickerglass_api.services.holidays import US_TZ
from tickerglass_api.services.macro.bls_schedule import BLS_RELEASES, COVERED_UNTIL, bls_events
from tickerglass_api.services.macro.catalogue import MacroEvent, bea_event, event
from tickerglass_api.services.macro.client import MAX_BODY_BYTES, MacroClient
from tickerglass_api.services.macro.job import FETCHED, SOURCES, MacroJob
from tickerglass_api.services.macro.parsers import (
    et_timestamp,
    parse_bea,
    parse_census,
    parse_fed,
    parse_fomc,
)
from tickerglass_api.services.macro.rules import jobless_claims
from tickerglass_api.services.macro.store import (
    ShrunkError,
    day_start,
    load_state,
    prune,
    record_state,
    replace_source,
)
from tickerglass_api.services.screener.lease import Lease
from tickerglass_api.settings import Settings

FIXTURES = Path(__file__).parent / "fixtures" / "macro"
NOW = datetime(2026, 12, 22, 15, 0, tzinfo=UTC)
DOCUMENTS = {"bea": "bea.ics", "census": "census.html", "fomc": "fomc.html", "fed": "fed.json"}


def fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def when(e: MacroEvent) -> str:
    return datetime.fromtimestamp(e.t, US_TZ).strftime("%Y-%m-%d %H:%M")


def utc(t: int) -> str:
    return datetime.fromtimestamp(t, UTC).strftime("%Y-%m-%d %H:%M")


# -- parsers -----------------------------------------------------------------


def test_bea_unfolds_unescapes_and_keeps_national_releases_only() -> None:
    events = parse_bea(fixture("bea.ics"))
    assert {e.slug for e in events} == {"gdp", "personal_income", "trade_balance"}
    found = {(when(e), e.slug, e.title, e.period) for e in events}
    assert ("2026-12-23 08:30", "gdp", "GDP (third estimate)", "3rd Quarter 2026") in found
    # A folded line, "4th Quarter and Year".
    assert ("2027-01-28 08:30", "gdp", "GDP (advance estimate)", "4th Quarter 2026") in found
    assert (
        "2027-02-04 08:30",
        "trade_balance",
        "U.S. International Trade",
        "December 2026",
    ) in found
    by_day = {when(e)[:10]: e for e in events if e.slug == "personal_income"}
    assert by_day["2026-12-23"].period == "November 2026"
    assert by_day["2026-12-23"].impact == "high"
    # 13:30 UTC in winter and 12:30 UTC in summer are both 08:30 in New York.
    assert {utc(e.t)[-5:] for e in events} == {"12:30", "13:30"}


@pytest.mark.parametrize(
    "title",
    [
        "GDP by County and Personal Income by County, 2025",
        "Gross Domestic Product by State and Personal Income by State, 3rd Quarter 2026",
        "Gross Domestic Product for Puerto Rico, 2025",
        "Real Personal Consumption Expenditures by State, 2025",
        "Experimental Quarterly Consumer Spending by State",
        "U.S. International Trade in Goods and Services, Annual Update",
    ],
)
def test_bea_drops_other_releases(title: str) -> None:
    assert bea_event(title, 0) is None


def test_bea_third_estimate_with_state_tail_is_gdp() -> None:
    found = bea_event(
        "GDP (Third Estimate), Industries, Corporate Profits, State GDP, and State Personal "
        "Income, 3rd Quarter 2026",
        0,
    )
    assert found is not None and (found.slug, found.period) == ("gdp", "3rd Quarter 2026")


def test_census_rows_both_sides_of_dst() -> None:
    events = parse_census(fixture("census.html"))
    by_key = {(e.slug, when(e)): e for e in events}
    retail = by_key["retail_sales", "2027-01-15 08:30"]
    assert retail.period == "December 2026" and utc(retail.t) == "2027-01-15 13:30"
    assert utc(by_key["retail_sales", "2027-07-16 08:30"].t) == "2027-07-16 12:30"
    assert {e.slug for e in events} == {
        "retail_sales",
        "durable_goods",
        "housing_starts",
        "new_home_sales",
        "construction_spending",
        "factory_orders",
        "business_inventories",
        "wholesale_trade",
    }


def test_fomc_decision_is_the_last_meeting_day() -> None:
    days = [when(e) for e in parse_fomc(fixture("fomc.html"))]
    assert "2027-01-27 14:00" in days and "2027-03-17 14:00" in days
    assert "2023-02-01 14:00" in days  # Jan/Feb 31-1
    assert "2023-11-01 14:00" in days  # Oct/Nov 31-1
    assert not [d for d in days if d.startswith("2025-08")]  # notation vote


def test_fed_json_bom_stray_spaces_and_skipped_entries() -> None:
    body = fixture("fed.json")
    assert body.startswith(b"\xef\xbb\xbf")
    events = parse_fed(body)
    found = {(e.slug, when(e)) for e in events}
    assert ("fomc_minutes", "2026-12-30 14:00") in found
    assert ("fomc_minutes", "2026-02-18 14:00") in found  # " FOMC Minutes"
    assert ("industrial_production", "2026-07-17 09:15") in found  # trailing space
    assert {e.slug for e in events} == {"fomc_minutes", "industrial_production"}


def test_fed_json_day_list_and_cancelled() -> None:
    body = (
        b'{"events": [{"title": "Beige Book", "month": "2027-03", "days": "3, 17",'
        b' "time": "2:00 p.m."}, {"title": "FOMC Minutes", "month": "2027-03", "days": "9",'
        b' "description": "Cancelled"}]}'
    )
    assert [when(e) for e in parse_fed(body)] == ["2027-03-03 14:00", "2027-03-17 14:00"]


def test_unreadable_documents() -> None:
    for parse in (parse_bea, parse_census, parse_fomc):
        assert parse(b"<html>Access Denied</html>") == []
    with pytest.raises(ValueError):
        parse_fed(b"<html>Access Denied</html>")
    with pytest.raises(ValueError):
        parse_fed(b"{}")


def test_jobless_claims_moves_off_federal_holidays() -> None:
    events = {when(e): e.period for e in jobless_claims(date(2027, 11, 1))}
    assert events["2027-11-04 08:30"] == "Week ending October 30, 2027"
    assert "2027-11-10 08:30" in events  # Veterans Day is a Thursday (NYSE trades)
    assert "2027-11-24 08:30" in events  # Thanksgiving
    assert "2027-11-11 08:30" not in events and "2027-11-25 08:30" not in events


# -- BLS table ---------------------------------------------------------------


def test_bls_table() -> None:
    assert len(BLS_RELEASES) == 72
    assert Counter(r.slug for r in BLS_RELEASES) == {
        "empsit": 12,
        "cpi": 12,
        "ppi": 12,
        "import_prices": 12,
        "jolts": 12,
        "eci": 4,
        "productivity": 8,
    }
    assert all(r.day.weekday() < 5 for r in BLS_RELEASES)
    assert len({(r.day, r.slug) for r in BLS_RELEASES}) == 72
    assert [r.day for r in BLS_RELEASES] == sorted(r.day for r in BLS_RELEASES)
    assert max(r.day for r in BLS_RELEASES) <= COVERED_UNTIL == date(2027, 12, 31)
    by_key = {(e.slug, when(e)): e for e in bls_events()}
    assert utc(by_key["empsit", "2027-01-08 08:30"].t) == "2027-01-08 13:30"
    assert utc(by_key["jolts", "2027-08-03 10:00"].t) == "2027-08-03 14:00"
    assert by_key["productivity", "2027-02-04 08:30"].period == "4th Quarter 2026 (preliminary)"


# -- client ------------------------------------------------------------------


def test_client_allowlist_status_and_size() -> None:
    seen: list[Mapping[str, str]] = []
    answers = iter([(200, b"ok"), (403, b""), (503, b""), (200, b"x" * (MAX_BODY_BYTES + 1))])

    def send(
        url: str, headers: Mapping[str, str], timeout: float
    ) -> tuple[int, Mapping[str, str], bytes]:
        seen.append(headers)
        status, body = next(answers)
        return status, {}, body

    client = MacroClient(send=send)
    for url in (
        "http://www.bea.gov/x",
        "https://www.bls.gov/x",
        "https://www.bea.gov:8443/x",
    ):
        with pytest.raises(ProviderError, match="not allowed"):
            client.get_bytes(url)
    assert not seen
    url = "https://www.bea.gov/x"
    assert client.get_bytes(url) == b"ok"
    assert set(seen[0]) == {"User-Agent", "Accept"}
    assert seen[0]["User-Agent"].startswith("TickerGlass/") and "@" not in seen[0]["User-Agent"]
    with pytest.raises(ProviderError, match="403"):
        client.get_bytes(url)
    with pytest.raises(UpstreamUnavailable):
        client.get_bytes(url)
    with pytest.raises(ProviderError, match="too large"):
        client.get_bytes(url)


# -- store and job -----------------------------------------------------------


@pytest.fixture
def engine(tmp_path: Path) -> Iterator[Engine]:
    url = f"sqlite:///{tmp_path}/macro.db"
    run_migrations(url)
    eng = make_engine(url)
    yield eng
    eng.dispose()


def rows(engine: Engine, source: str | None = None) -> list[m.MacroEventRow]:
    q = select(m.MacroEventRow).order_by(m.MacroEventRow.t)
    if source:
        q = q.where(m.MacroEventRow.source == source)
    with Session(engine) as s:
        return list(s.scalars(q))


def on(day: date, slug: str = "cpi") -> MacroEvent:
    return event(slug, et_timestamp(day, time(8, 30)))


def test_replace_keeps_the_past_and_guards_against_shrinking(engine: Engine) -> None:
    today = date(2026, 12, 22)
    future = [on(today + timedelta(days=i)) for i in range(4)]
    with Session(engine) as s, s.begin():
        for t in (day_start(today) - 60, day_start(today - timedelta(days=100))):
            s.add(m.MacroEventRow(source="bea", slug="cpi", t=t, title="CPI", impact="high"))
    assert replace_source(engine, "bea", future, NOW) == []
    before = [r.t for r in rows(engine)]
    assert len(before) == 6
    with pytest.raises(ShrunkError):
        replace_source(engine, "bea", [], NOW)
    with pytest.raises(ShrunkError):
        replace_source(engine, "bea", [on(today - timedelta(days=3))], NOW)
    with pytest.raises(ShrunkError):
        replace_source(engine, "bea", future[:1], NOW)
    assert [r.t for r in rows(engine)] == before
    assert replace_source(engine, "bea", future[:2], NOW) == []
    assert len(rows(engine)) == 4
    prune(engine, NOW)
    assert len(rows(engine)) == 3


def test_a_vanished_release_type_is_kept_until_it_ages_out(engine: Engine) -> None:
    today = date(2026, 12, 22)
    cpi = [on(today + timedelta(days=d)) for d in (3, 10, 40)]
    ppi = [on(today + timedelta(days=d), "ppi") for d in (4, 11, 41)]
    assert replace_source(engine, "bea", cpi + ppi, NOW) == []
    # "ppi" was renamed: its rows stay, the rest is replaced (here by one more date).
    renamed = [*cpi, on(today + timedelta(days=70))]
    assert replace_source(engine, "bea", renamed, NOW) == ["ppi"]
    assert Counter(r.slug for r in rows(engine)) == {"cpi": 4, "ppi": 3}
    # The other types are still guarded, and nothing changes then.
    with pytest.raises(ShrunkError):
        replace_source(engine, "bea", cpi[:1], NOW)
    assert len(rows(engine)) == 7
    # One ppi date left more than a week ahead: it goes, without an error.
    assert replace_source(engine, "bea", renamed, NOW + timedelta(days=5)) == []
    assert {r.slug for r in rows(engine) if r.t >= day_start(today + timedelta(days=5))} == {"cpi"}


class FakeClient(MacroClient):
    def __init__(self) -> None:
        super().__init__()
        self.failing: set[str] = set()
        self.urls: list[str] = []

    def get_bytes(self, url: str) -> bytes:
        self.urls.append(url)
        source = next(s for s, (u, _) in FETCHED.items() if u == url)
        if source in self.failing:
            raise ProviderError("HTTP 404")
        return fixture(DOCUMENTS[source])


def macro_job(
    engine: Engine, client: FakeClient, *, enabled: bool = True, now: datetime = NOW
) -> MacroJob:
    settings = Settings(_env_file=None, macro_calendar=enabled)  # type: ignore[call-arg]
    return MacroJob(engine, settings, client=client, now=lambda: now)


def state(engine: Engine) -> dict[str, dict[str, object]]:
    with Session(engine) as s:
        return load_state(s)


def test_job_stores_every_source_and_isolates_a_failure(engine: Engine) -> None:
    client = FakeClient()
    assert macro_job(engine, client).tick() is True
    assert {r.source for r in rows(engine)} == set(SOURCES)
    fomc = [r.t for r in rows(engine, "fomc")]
    fed = [r.t for r in rows(engine, "fed")]

    client.failing = {"fomc"}
    later = NOW + timedelta(days=1)
    assert macro_job(engine, client, now=later).tick() is False
    assert [r.t for r in rows(engine, "fomc")] == fomc
    assert [r.t for r in rows(engine, "fed")] == fed
    assert state(engine)["fomc"] == {
        "updatedAt": int(NOW.timestamp()),
        "error": "HTTP 404",
        "nextAt": int((later + timedelta(hours=5)).timestamp()),
    }
    assert state(engine)["fed"] == {
        "updatedAt": int(later.timestamp()),
        "error": None,
        "nextAt": int((later + timedelta(hours=20)).timestamp()),
    }


def test_restarts_do_not_fetch_again(engine: Engine) -> None:
    client = FakeClient()
    client.failing = {"bea"}
    macro_job(engine, client).tick()
    assert len(client.urls) == len(FETCHED)
    macro_job(engine, client, now=NOW + timedelta(minutes=5)).tick()  # the app was restarted
    assert len(client.urls) == len(FETCHED)
    client.urls.clear()
    macro_job(engine, client, now=NOW + timedelta(hours=6)).tick()
    assert client.urls == [FETCHED["bea"][0]]  # only what failed


@pytest.mark.parametrize("status", [429, 403])
def test_retry_after_of_a_source_is_honoured(engine: Engine, status: int) -> None:
    calls: list[str] = []

    def send(url: str, _headers: object, _timeout: float) -> tuple[int, dict[str, str], bytes]:
        calls.append(url)
        return status, {"retry-after": str(48 * 3600)}, b""

    settings = Settings(_env_file=None, macro_calendar=True)  # type: ignore[call-arg]

    def tick(now: datetime) -> None:
        MacroJob(engine, settings, client=MacroClient(send=send), now=lambda: now).tick()

    tick(NOW)
    tick(NOW + timedelta(hours=47))
    assert len(calls) == len(FETCHED)
    tick(NOW + timedelta(hours=49))
    assert len(calls) == 2 * len(FETCHED)


def test_job_reports_a_vanished_type_but_dates_the_stored_rows(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = FakeClient()
    assert macro_job(engine, client).tick() is True
    url, parse = FETCHED["census"]
    without_retail = lambda body: [e for e in parse(body) if e.slug != "retail_sales"]  # noqa: E731
    monkeypatch.setitem(FETCHED, "census", (url, without_retail))
    later = NOW + timedelta(days=1)
    assert macro_job(engine, client, now=later).tick() is False
    entry = state(engine)["census"]
    assert entry["updatedAt"] == int(later.timestamp()) and "retail_sales" in str(entry["error"])
    assert any(r.slug == "retail_sales" for r in rows(engine, "census"))


@pytest.mark.parametrize(("day", "warned"), [(date(2027, 11, 16), 0), (date(2027, 11, 17), 1)])
def test_job_warns_when_the_bls_table_runs_out(
    engine: Engine, caplog: pytest.LogCaptureFixture, day: date, warned: int
) -> None:
    macro_job(engine, FakeClient(), now=datetime.combine(day, time(12), US_TZ)).tick()
    assert sum("BLS dates end on" in r.getMessage() for r in caplog.records) == warned


def test_same_time_periods_are_joined() -> None:
    def vevent(period: str) -> str:
        return (
            f"BEGIN:VEVENT\nSUMMARY:Personal Income and Outlays\\, {period}\n"
            "DTSTART:20261223T133000Z\nEND:VEVENT\n"
        )

    body = vevent("September 2026") + vevent("October 2026") + vevent("October 2026")
    assert [e.period for e in parse_bea(body.encode())] == ["September 2026, October 2026"]
    long = "".join(vevent(f"{month} 2026") for month in ("January", "February", "March") * 3)
    long += "".join(vevent(f"{m} 2025") for m in ("April", "May", "June", "July", "August"))
    (only,) = parse_bea(long.encode())
    assert only.period is not None and len(only.period) == 80


def test_job_is_quiet_when_off_or_leased(engine: Engine) -> None:
    client = FakeClient()
    assert macro_job(engine, client, enabled=False).tick() is False
    other = Lease(engine, "macro", owner="other")
    assert other.acquire(NOW)
    assert macro_job(engine, client).tick() is False
    assert not client.urls and not rows(engine)


def test_bls_table_running_out_is_not_a_failure(engine: Engine) -> None:
    client = FakeClient()
    macro_job(engine, client, now=datetime(2027, 12, 20, tzinfo=UTC)).tick()
    assert state(engine)["bls"]["error"] is None and not rows(engine, "bls")


# -- route -------------------------------------------------------------------


@pytest.fixture
def no_job(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(MacroJob, "start", lambda self: None)


def test_route(make_client: Callable[..., TestClient], no_job: None) -> None:
    client = make_client(macro_calendar=True)
    engine: Engine = client.app.state.engine  # type: ignore[attr-defined]
    today = datetime.now(US_TZ).date()
    for source, slug, ahead in (
        ("fomc", "fomc_decision", 2),
        ("bea", "trade_balance", 1),
        ("census", "wholesale_trade", 1),
        ("bls", "cpi", 40),
    ):
        replace_source(engine, source, [on(today + timedelta(days=ahead), slug)], datetime.now(UTC))

    first = client.get("/api/calendar/macro").json()
    assert first["enabled"] is True
    assert first["start"] == day_start(today - timedelta(days=1))
    assert first["end"] == day_start(today + timedelta(days=31))
    assert [(i["slug"], i["source"]) for i in first["items"]] == [
        ("trade_balance", "bea"),
        ("wholesale_trade", "census"),
        ("fomc_decision", "fed"),
    ]
    item = first["items"][0]
    assert set(item) == {"slug", "title", "period", "impact", "t", "source"}
    assert isinstance(item["t"], int) and item["period"] is None and item["impact"] == "medium"
    sources = {s["id"]: s for s in first["sources"]}
    assert list(sources) == ["bea", "census", "fed", "bls", "claims"]
    assert sources["bea"] == {"id": "bea", "ok": False, "updatedAt": None, "coveredUntil": None}
    assert sources["bls"] == {
        "id": "bls",
        "ok": True,
        "updatedAt": None,
        "coveredUntil": "2027-12-31",
    }
    assert sources["claims"]["ok"] is True and sources["claims"]["coveredUntil"] is None

    now = datetime.now(UTC)
    stamp = int(now.timestamp())
    for source in ("bea", "fomc", "fed"):
        record_state(engine, source, now, None)
    ok = {s["id"]: s for s in client.get("/api/calendar/macro").json()["sources"]}
    assert ok["bea"] == {"id": "bea", "ok": True, "updatedAt": stamp, "coveredUntil": None}
    assert ok["fed"]["ok"] is True and ok["fed"]["updatedAt"] == stamp
    record_state(engine, "fomc", now, "HTTP 404")
    bad = {s["id"]: s for s in client.get("/api/calendar/macro").json()["sources"]}
    assert bad["fed"]["ok"] is False and bad["fed"]["updatedAt"] == stamp

    medium = client.get("/api/calendar/macro?impact=medium&days=90").json()["items"]
    assert [i["slug"] for i in medium] == ["trade_balance", "fomc_decision", "cpi"]
    high = client.get("/api/calendar/macro?impact=high&days=1").json()["items"]
    assert high == []
    for query in ("days=0", "days=91", "impact=urgent"):
        assert client.get(f"/api/calendar/macro?{query}").status_code == 422


def test_route_when_off(make_client: Callable[..., TestClient]) -> None:
    body = make_client(macro_calendar=False).get("/api/calendar/macro").json()
    assert body["enabled"] is False and body["items"] == [] and body["sources"] == []
    assert isinstance(body["start"], int) and isinstance(body["end"], int)


# -- digest ------------------------------------------------------------------


def test_digest_section() -> None:
    data = DigestData(
        edition="close",
        day=date(2026, 12, 22),
        macro=["08:30 ET GDP (third estimate), 3rd Quarter 2026"],
        macro_day=date(2026, 12, 23),
    )
    built = build_digest(data)
    assert built.sections == {"macro": 1}
    assert "Economic events next trading day (Wed 23 Dec)\n08:30 ET GDP" in built.body
    assert build_digest(data, Sections(macro=False)).sections == {}
    # Stored prefs from before the section read as on.
    assert lenient_prefs({"sections": {"market": False}}).sections.macro is True


def test_digest_gathers_medium_and_high_of_the_new_york_day(engine: Engine) -> None:
    day = date(2026, 12, 22)
    late = event("fomc_minutes", et_timestamp(date(2026, 12, 23), time(20, 30)))  # 24th in UTC
    replace_source(
        engine,
        "bea",
        [on(day), on(date(2026, 12, 23), "gdp"), on(date(2026, 12, 23), "beige_book"), late],
        NOW,
    )
    settings = Settings(_env_file=None, macro_calendar=True)  # type: ignore[call-arg]
    with Session(engine) as s:
        scope_to_owner(s, "a" * 32)
        close, _ = gather(s, settings, DigestPrefs(), "close", day, NOW, US_TZ)
        preopen, _ = gather(s, settings, DigestPrefs(), "preopen", day, NOW, US_TZ)
        off = settings.model_copy(update={"macro_calendar": False})
        none, _ = gather(s, off, DigestPrefs(), "close", day, NOW, US_TZ)
    assert close.macro == ["08:30 ET GDP", "20:30 ET FOMC Minutes"]
    assert close.macro_day == date(2026, 12, 23)
    assert preopen.macro == ["08:30 ET Consumer Price Index"]
    assert none.macro == []


def test_close_digest_covers_exchange_holidays(engine: Engine) -> None:
    day = date(2027, 3, 25)  # the 26th is Good Friday, the next trading day the 29th
    events = [on(date(2027, 3, 26), "personal_income"), on(date(2027, 3, 29), "gdp")]
    replace_source(engine, "bea", events, NOW)
    settings = Settings(_env_file=None, macro_calendar=True)  # type: ignore[call-arg]
    with Session(engine) as s:
        scope_to_owner(s, "a" * 32)
        data, _ = gather(s, settings, DigestPrefs(), "close", day, NOW, US_TZ)
    assert data.macro == [
        "Fri 26 Mar 08:30 ET Personal Income and Outlays (PCE)",
        "Mon 29 Mar 08:30 ET GDP",
    ]
    assert "Economic events (Fri 26 Mar to Mon 29 Mar)\n" in build_digest(data).body
    data.macro, data.macro_span = data.macro[:1], (date(2027, 3, 26), date(2027, 3, 26))
    assert "Economic events (Fri 26 Mar)\n" in build_digest(data).body


def test_digest_says_when_bls_dates_are_missing(engine: Engine) -> None:
    note = "BLS dates (jobs, CPI) are not available yet"
    settings = Settings(_env_file=None, macro_calendar=True)  # type: ignore[call-arg]
    replace_source(engine, "bea", [on(date(2028, 1, 3), "gdp")], NOW)
    with Session(engine) as s:
        scope_to_owner(s, "a" * 32)
        data, _ = gather(s, settings, DigestPrefs(), "preopen", date(2028, 1, 3), NOW, US_TZ)
        empty, _ = gather(s, settings, DigestPrefs(), "preopen", date(2028, 1, 4), NOW, US_TZ)
        covered, _ = gather(s, settings, DigestPrefs(), "preopen", COVERED_UNTIL, NOW, US_TZ)
    built = build_digest(data)
    assert note in built.body and built.sections == {"macro": 1}
    assert empty.macro_no_bls and build_digest(empty).sections == {}
    assert note not in build_digest(empty).body and not covered.macro_no_bls
