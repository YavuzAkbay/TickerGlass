"""Official statistics (`STATS:` symbols, docs/statistics.md). Every number here is invented: the
repository holds no agency's data."""

import contextlib
import json
import threading
import urllib.parse
from collections.abc import Iterator, Mapping
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from multiuser import Multi
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from tickerglass_api.app import create_app
from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.intervals import resolve_interval
from tickerglass_api.models import OfficialObservation, OfficialSeries, OfficialSource
from tickerglass_api.namespaces import is_internal
from tickerglass_api.providers.base import (
    ProviderError,
    RateLimited,
    SymbolNotFound,
    UpstreamUnavailable,
)
from tickerglass_api.providers.demo import DemoProvider
from tickerglass_api.services.cache_source import clear_market_tables
from tickerglass_api.services.official import bls, catalogue, ecb, eurostat, ons, statcan
from tickerglass_api.services.official.agency import UnexpectedAnswer
from tickerglass_api.services.official.catalogue import (
    AREAS,
    EUROSTAT,
    SERIES,
    SOURCES,
    all_series,
    find_series,
)
from tickerglass_api.services.official.client import OfficialClient
from tickerglass_api.services.official.service import AreaNotSelected, OfficialService
from tickerglass_api.settings import Settings
from tickerglass_api.statsns import is_stats, is_stats_symbol, parse_stats, stats_symbol

TR = "STATS:TR.PRODUCER"
DE = "STATS:DE.PRODUCER"
MONTHLY = resolve_interval("1mo")
START = datetime(2026, 12, 24, 12, tzinfo=UTC)


def month(year: int, m: int) -> int:
    return int(datetime(year, m, 1, tzinfo=UTC).timestamp())


def dataset(series: Mapping[str, Mapping[str, float | None]]) -> bytes:
    """A JSON-stat answer: area -> {month: value}."""
    geos = list(series)
    times = sorted({t for rows in series.values() for t in rows})
    value = {
        str(g * len(times) + times.index(t)): v
        for g, geo in enumerate(geos)
        for t, v in series[geo].items()
    }
    return json.dumps(
        {
            "version": "2.0",
            "class": "dataset",
            "id": ["freq", "unit", "geo", "time"],
            "size": [1, 1, len(geos), len(times)],
            "value": value,
            "dimension": {
                "freq": {"category": {"index": {"M": 0}}},
                "unit": {"category": {"index": {"I21": 0}}},
                "geo": {"category": {"index": {g: i for i, g in enumerate(geos)}}},
                "time": {"category": {"index": {t: i for i, t in enumerate(times)}}},
            },
        }
    ).encode()


class Agency:
    """A stand-in for the agency: answers every area asked for with five invented months."""

    def __init__(self) -> None:
        self.urls: list[str] = []
        self.headers: list[Mapping[str, str]] = []
        self.months: dict[str, float | None] = {f"2026-{m:02d}": 100.0 + m for m in range(1, 6)}
        self.answer: tuple[int, dict[str, str], bytes] | None = None
        self.error: OSError | None = None
        self.gate: threading.Event | None = None

    def geos(self, i: int = -1) -> list[str]:
        return urllib.parse.parse_qs(urllib.parse.urlsplit(self.urls[i]).query)["geo"]

    def __call__(
        self, url: str, headers: Mapping[str, str], _: float
    ) -> tuple[int, Mapping[str, str], bytes]:
        self.urls.append(url)
        self.headers.append(headers)
        if self.gate is not None:
            assert self.gate.wait(5)
        if self.error is not None:
            raise self.error
        if self.answer is not None:
            return self.answer
        return 200, {}, dataset({g: self.months for g in self.geos()})


class Clock:
    def __init__(self) -> None:
        self.now = START

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def engine(tmp_path: Path) -> Iterator[Engine]:
    url = f"sqlite:///{tmp_path / 'db.sqlite'}"
    run_migrations(url)
    made = make_engine(url)
    yield made
    made.dispose()


@pytest.fixture
def agency() -> Agency:
    return Agency()


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def service(engine: Engine, agency: Agency, clock: Clock) -> Iterator[OfficialService]:
    made = OfficialService(
        engine, client=OfficialClient(send=agency, retry_waits_s=(0, 0)), now=clock
    )
    yield made
    made.close()


def closes(service: OfficialService, symbol: str = TR, interval: str = "1mo") -> list[float]:
    frame, _ = service.bars(symbol, resolve_interval(interval), limit=1000)
    return list(frame["close"])


def drain(service: OfficialService) -> None:
    """Wait for the background refreshes queued so far."""
    service._pool.submit(lambda: None).result(5)


def used(engine: Engine) -> int:
    with Session(engine) as s:
        row = s.get(OfficialSource, "eurostat")
        return row.used if row is not None else 0


# ------------------------------------------------------------------ catalogue


def test_namespace() -> None:
    assert parse_stats("stats:tr.producer") == ("TR", "PRODUCER")
    assert is_stats("STATS:whatever") and is_internal("stats:x") and not is_stats("STATS")
    assert is_stats_symbol(TR) and not is_stats_symbol(TR.lower())
    for bad in ("STATS:", "STATS:TUR.PRODUCER", "STATS:TR", "STATS:TR.PRODUCER.X", "TR.PRODUCER"):
        assert parse_stats(bad) is None


def test_catalogue_is_complete_and_within_the_licence() -> None:
    symbols = [s.symbol for s in all_series()]
    assert len(symbols) == len(set(symbols))
    assert all(is_stats_symbol(s) and find_series(s) is not None for s in symbols)
    # Eurostat's commercial permission does not cover these.
    assert not {"JP", "XK"} & AREAS.keys()
    for source in SOURCES.values():
        date.fromisoformat(source.terms_checked)
        assert source.name and source.licence and source.licence_url.startswith("https://")
    for kind in SERIES:
        assert kind.areas <= AREAS.keys() and kind.unit
    assert find_series("STATS:UA.CONSUMER") is None  # not published
    assert find_series("STATS:GR.PRODUCER").area.eurostat == "EL"  # type: ignore[union-attr]


# --------------------------------------------------------------------- parser


def test_parse_leaves_gaps_out() -> None:
    found = eurostat.parse(dataset({"TR": {"2026-01": 1.5, "2026-02": None, "2026-03": 3.5}}))
    assert found == {"TR": [(month(2026, 1), 1.5), (month(2026, 3), 3.5)]}


def test_parse_reads_a_list_of_values_and_any_dimension_order() -> None:
    doc = {
        "id": ["time", "geo", "unit"],
        "size": [2, 2, 1],
        "value": [1, 2, 3, 4],
        "dimension": {
            "time": {"category": {"index": ["2026-01", "2026-02"]}},
            "geo": {"category": {"index": ["DE", "TR"]}},
            "unit": {"category": {"index": ["I21"]}},
        },
    }
    jan, feb = month(2026, 1), month(2026, 2)
    assert eurostat.parse(json.dumps(doc).encode()) == {
        "DE": [(jan, 1.0), (feb, 3.0)],
        "TR": [(jan, 2.0), (feb, 4.0)],
    }


@pytest.mark.parametrize(
    "body",
    [
        b"",
        b"<html>down for maintenance</html>",
        b"[]",
        b"{}",
        json.dumps({"error": [{"status": 400}]}).encode(),
        dataset({"TR": {"2026-Q1": 1.0}}),
        dataset({"TR": {"2026-01": 1.0}}).replace(b'"size": [1, 1,', b'"size": [1, 2,'),
    ],
)
def test_parse_refuses_anything_else(body: bytes) -> None:
    with pytest.raises(eurostat.UnexpectedAnswer):
        eurostat.parse(body)


# ------------------------------------------------------- nothing without a tick


def test_nothing_is_requested_for_an_area_that_is_not_ticked(
    service: OfficialService, agency: Agency
) -> None:
    assert service.areas() == frozenset()
    symbols = [s.symbol for s in all_series()]
    for symbol in symbols:
        with pytest.raises(AreaNotSelected):
            service.bars(symbol, MONTHLY, limit=10)
        with pytest.raises(AreaNotSelected):
            service.info(symbol)
        assert service.cached_info(symbol) is None
    assert service.quotes(symbols) == []
    assert [r["typeDisplay"] for r in service.search("turkey producer")[0]] == ["Economy, off"]
    drain(service)
    assert agency.urls == []


def test_ticking_requests_nothing_and_the_first_open_downloads_once(
    service: OfficialService, agency: Agency, engine: Engine
) -> None:
    service.set_areas(["tr", "DE"])
    drain(service)
    assert agency.urls == [] and service.overview()["storage"]["values"] == 0
    assert closes(service) == [101.0, 102.0, 103.0, 104.0, 105.0]
    assert closes(service) == closes(service, interval="1d")
    # Only what was opened: Germany is ticked but was never looked at.
    assert len(agency.urls) == 1 and agency.geos() == ["TR"]
    assert service.overview()["storage"]["series"] == 1
    assert used(engine) == 1


def test_the_request_names_the_app_and_nothing_else(
    service: OfficialService, agency: Agency
) -> None:
    service.set_areas(["TR"])
    closes(service)
    parts = urllib.parse.urlsplit(agency.urls[0])
    assert (parts.scheme, parts.hostname) == ("https", "ec.europa.eu")
    assert set(agency.headers[0]) == {"User-Agent", "Accept"}
    assert agency.headers[0]["User-Agent"].startswith("TickerGlass/")


def test_unknown_series(service: OfficialService, agency: Agency) -> None:
    service.set_areas(["TR", "UA"])
    for symbol in ("STATS:TR.NOPE", "STATS:JP.PRODUCER", "STATS:UA.CONSUMER", "STATS:"):
        with pytest.raises(SymbolNotFound):
            service.bars(symbol, MONTHLY, limit=10)
    assert agency.urls == []


def test_unticking_deletes_only_that_area(service: OfficialService, engine: Engine) -> None:
    service.set_areas(["TR", "DE"])
    closes(service, TR)
    closes(service, DE)
    service.set_areas(["DE"])
    with Session(engine) as s:
        assert set(s.scalars(select(OfficialObservation.series))) == {DE}
        assert set(s.scalars(select(OfficialSeries.series))) == {DE}


def test_an_area_unticked_during_its_download_stays_empty(
    service: OfficialService, agency: Agency, engine: Engine
) -> None:
    service.set_areas(["TR"])
    agency.gate = threading.Event()
    failed: list[BaseException] = []

    def load() -> None:
        try:
            closes(service)
        except ProviderError as exc:
            failed.append(exc)

    worker = threading.Thread(target=load)
    worker.start()
    while not agency.urls:
        worker.join(0.01)
    service.set_areas([])
    agency.gate.set()
    worker.join(5)
    with Session(engine) as s:
        assert s.scalar(select(func.count()).select_from(OfficialObservation)) == 0


# ---------------------------------------------------------------------- cache


def test_due_series_are_served_and_refreshed_together(
    service: OfficialService, agency: Agency, clock: Clock
) -> None:
    service.set_areas(["TR", "DE", "FR"])
    closes(service, TR)
    closes(service, DE)
    clock.now += timedelta(hours=23)
    closes(service, TR)
    drain(service)
    assert len(agency.urls) == 2  # still fresh
    clock.now += timedelta(hours=2)
    agency.months["2026-06"] = 999.0
    assert closes(service, TR)[-1] == 105.0  # what is stored, at once
    drain(service)
    assert len(agency.urls) == 3 and sorted(agency.geos()) == ["DE", "TR"]
    assert closes(service, TR)[-1] == closes(service, DE)[-1] == 999.0


def test_revisions_replace_and_a_shrunken_answer_does_not(
    service: OfficialService, agency: Agency, clock: Clock
) -> None:
    service.set_areas(["TR"])
    closes(service)
    agency.months = {f"2026-{m:02d}": 200.0 + m for m in range(1, 6)}
    clock.now += timedelta(hours=25)
    closes(service)
    drain(service)
    assert closes(service)[0] == 201.0
    agency.months = {"2026-05": 1.0}
    clock.now += timedelta(hours=25)
    closes(service)
    drain(service)
    assert closes(service)[0] == 201.0
    # Not asked again before the retry delay.
    sent = len(agency.urls)
    clock.now += timedelta(minutes=30)
    closes(service)
    drain(service)
    assert len(agency.urls) == sent


def test_an_outage_serves_the_stored_values(
    service: OfficialService, agency: Agency, clock: Clock
) -> None:
    service.set_areas(["TR"])
    closes(service)
    agency.error = OSError("no route")
    clock.now += timedelta(days=30)
    assert closes(service)[-1] == 105.0
    drain(service)
    assert closes(service)[-1] == 105.0
    assert "could not be reached" in service.overview()["sources"][0]["lastError"]


def test_concurrent_first_opens_share_one_request(service: OfficialService, agency: Agency) -> None:
    service.set_areas(["TR"])
    agency.gate = threading.Event()
    got: list[list[float]] = []
    workers = [threading.Thread(target=lambda: got.append(closes(service))) for _ in range(4)]
    for w in workers:
        w.start()
    agency.gate.set()
    for w in workers:
        w.join(5)
    assert len(got) == 4 and len(agency.urls) == 1


def test_cleared_downloads_come_back_on_demand(
    service: OfficialService, agency: Agency, engine: Engine
) -> None:
    service.set_areas(["TR"])
    closes(service)
    service.clear()
    assert service.overview()["storage"] == {"series": 0, "values": 0, "bytes": 0}
    assert service.areas() == {"TR"} and used(engine) == 1
    assert closes(service) and len(agency.urls) == 2
    # The server's "clear cache" and the backup snapshot drop them too.
    with Session(engine) as s, s.begin():
        clear_market_tables(s)
    assert service.overview()["storage"]["values"] == 0


# --------------------------------------------------------------------- limits


def test_the_daily_cap_survives_a_restart(engine: Engine, agency: Agency, clock: Clock) -> None:
    first = OfficialService(engine, client=OfficialClient(send=agency), now=clock)
    first.set_areas(["TR"])
    closes(first)
    with Session(engine) as s, s.begin():
        s.get_one(OfficialSource, "eurostat").used = EUROSTAT.daily_cap
    first.clear()
    first.close()
    second = OfficialService(engine, client=OfficialClient(send=agency), now=clock)
    with pytest.raises(RateLimited) as refused:
        closes(second)
    assert refused.value.daily and refused.value.retry_after == 12 * 3600 + 1
    assert len(agency.urls) == 1
    clock.now += timedelta(days=1)
    assert closes(second) and used(engine) == 1
    second.close()


def test_429_waits_as_long_as_asked_then_backs_off(
    service: OfficialService, agency: Agency, clock: Clock
) -> None:
    service.set_areas(["TR"])
    agency.answer = (429, {"retry-after": "120"}, b"")
    with pytest.raises(RateLimited) as refused:
        closes(service)
    assert refused.value.retry_after == 120
    with pytest.raises(RateLimited):
        closes(service)
    assert len(agency.urls) == 1  # paused: nothing was sent
    clock.now += timedelta(seconds=121)
    agency.answer = (429, {}, b"")
    with pytest.raises(RateLimited) as refused:
        closes(service)
    assert refused.value.retry_after == 30 * 60  # the second refusal in a row
    clock.now += timedelta(minutes=31)
    agency.answer = None
    assert closes(service)


def test_403_stops_for_a_day(service: OfficialService, agency: Agency, clock: Clock) -> None:
    service.set_areas(["TR"])
    agency.answer = (403, {}, b"")
    for _ in range(3):
        with pytest.raises(RateLimited):
            closes(service)
        clock.now += timedelta(hours=7)
    assert len(agency.urls) == 1


def test_failures_of_a_series_never_stored(
    service: OfficialService, agency: Agency, clock: Clock
) -> None:
    service.set_areas(["TR"])
    agency.answer = (503, {}, b"")
    with pytest.raises(UpstreamUnavailable):
        closes(service)
    clock.now += timedelta(seconds=61)
    agency.answer = (200, {}, b"<html></html>")
    with pytest.raises(ProviderError, match="unexpected answer"):
        closes(service)
    agency.answer = (200, {}, dataset({"DE": {"2026-01": 1.0}}))
    with pytest.raises(ProviderError, match="no values"):
        closes(service)
    agency.answer = None
    assert closes(service)


# ---------------------------------------------------------------- market reads


def test_bars_window_and_quarters(service: OfficialService) -> None:
    service.set_areas(["TR"])
    frame, more = service.bars(TR, MONTHLY, limit=2)
    assert list(frame["ts"]) == [month(2026, 4), month(2026, 5)] and more
    row = frame.iloc[-1]
    assert row["open"] == row["high"] == row["low"] == row["close"] == 105.0
    assert row["volume"] == 0
    frame, more = service.bars(TR, MONTHLY, start=month(2026, 2), end=month(2026, 4), limit=9)
    assert list(frame["close"]) == [102.0, 103.0] and not more
    frame, _ = service.bars(TR, resolve_interval("3mo"), limit=9)
    assert list(zip(frame["ts"], frame["close"], strict=True)) == [
        (month(2026, 1), 103.0),
        (month(2026, 4), 105.0),
    ]


def test_quotes_never_wait(service: OfficialService, agency: Agency) -> None:
    service.set_areas(["TR"])
    assert service.quotes([TR]) == []
    drain(service)
    (quote,) = service.quotes([TR, DE, "STATS:TR.NOPE"])
    assert (quote["last"], quote["change"], quote["time"]) == (105.0, 1.0, month(2026, 5))
    assert quote["changePercent"] == pytest.approx(100 / 104)
    service.quotes(["STATS:TR.JOBLESS"])
    drain(service)
    (rate,) = service.quotes(["STATS:TR.JOBLESS"])
    assert rate["change"] == 1.0 and rate["changePercent"] is None


def test_info_names_the_source(service: OfficialService) -> None:
    service.set_areas(["TR"])
    info = service.info(TR)
    assert info["name"] == "Türkiye · Producer prices"
    assert info["source"]["name"] == "Eurostat" and info["source"]["fetchedAt"] is None
    assert "sts_inppd_m" in info["source"]["datasetUrl"]
    closes(service)
    assert service.info(TR)["source"]["fetchedAt"] == int(START.timestamp())


def test_search(service: OfficialService) -> None:
    service.set_areas(["TR", "DE"])

    def found(q: str) -> tuple[list[str], list[str]]:
        first, rest = service.search(q)
        return [r["symbol"] for r in first], [r["symbol"] for r in rest]

    assert found("Turkey PPI") == ([TR], [])
    assert found("producer") == ([DE, TR], [])
    assert TR in found("turkey")[1] and found("turkey")[0] == []
    assert found("de") == found("a") == found("") == ([], [])  # too short to mean a country
    assert len(found("stats:")[0]) == sum(x.area.code in ("DE", "TR") for x in all_series())
    assert found("stats:tr.producer")[0] == [TR]
    # A word that also names companies and funds does not lead, unless a country does too.
    assert found("energy")[0] == [] and found("energy germany")[0] == ["STATS:DE.ENERGY"]
    assert found("germany gdp")[0] == ["STATS:DE.GDP", "STATS:DE.GDPQTR"]
    # Written together, in either order, without accents, or with words that say nothing.
    for q in ("trppi", "PPITR", "turkeyppi", "türkiye ppi", "turkey producer price index"):
        assert found(q)[0][:1] == [TR], q
    assert found("trprod")[1][:1] == [TR]  # unfinished: after the provider's matches
    assert found("trpr") == ([], [])


def test_search_lists_areas_that_are_off(service: OfficialService, agency: Agency) -> None:
    def rows(q: str) -> tuple[list[str], list[str]]:
        first, rest = service.search(q)
        assert all(r["typeDisplay"] == "Economy, off" for r in (*first, *rest))
        return [r["symbol"] for r in first], [r["symbol"] for r in rest]

    assert rows("eucpi")[0][0] == "STATS:EU.CONSUMER"
    assert rows("euro area inflation rate")[0][0] == "STATS:EA.CONSUMER.YOY"
    assert "STATS:EA.CONSUMER" in rows("euro area inflation rate")[0]
    # A kind alone: the totals only, after the provider's matches.
    assert rows("unemployment") == (
        [],
        [f"STATS:{a}.{k}" for a in ("EU", "EA") for k in ("JOBLESS", "YOUTH")],
    )
    assert rows("france") == ([], [])  # says nothing about statistics
    service.set_areas(["TR"])
    first, rest = service.search("ppi")
    assert [r["symbol"] for r in first] == [TR] and rest == []
    assert agency.urls == []


# ------------------------------------------------------------------ over HTTP


class StrictProvider(DemoProvider):
    """The demo provider, failing any call that names a statistics symbol."""

    def __getattribute__(self, name: str) -> Any:
        found = super().__getattribute__(name)
        if name.startswith("_") or not callable(found):
            return found

        def checked(*args: Any, **kwargs: Any) -> Any:
            assert "STATS:" not in str((args, kwargs)).upper(), name
            return found(*args, **kwargs)

        return checked


@pytest.fixture
def api(tmp_path: Path, agency: Agency) -> Iterator[TestClient]:
    app = create_app(
        provider=StrictProvider(),
        database_url=f"sqlite:///{tmp_path / 'api.sqlite'}",
        settings_override=Settings(_env_file=None),  # type: ignore[call-arg]
    )
    with TestClient(app) as client:
        app.state.official.client.send = agency
        yield client


def test_routes(api: TestClient, agency: Agency) -> None:
    body = api.get("/api/statistics").json()
    assert body["canEdit"] and not any(a["enabled"] for a in body["areas"])
    off = api.get("/api/bars", params={"symbol": TR, "interval": "1mo"})
    assert off.status_code == 409
    assert off.json()["code"] == "area_not_selected" and off.json()["area"] == "TR"
    assert agency.urls == []

    assert api.put("/api/statistics/areas", json={"areas": ["XX"]}).status_code == 422
    body = api.put("/api/statistics/areas", json={"areas": ["TR"]}).json()
    assert [a["code"] for a in body["areas"] if a["enabled"]] == ["TR"]
    bars = api.get("/api/bars", params={"symbol": TR, "interval": "1mo"})
    assert bars.json()["c"][-1] == 105.0 and "no-cache" in bars.headers["cache-control"]
    assert api.get(f"/api/symbols/{TR}").json()["source"]["name"] == "Eurostat"
    hits = api.get("/api/symbols/search", params={"q": "turkey ppi"}).json()
    assert hits[0]["symbol"] == TR
    assert api.get("/api/quotes", params={"symbols": TR}).json()[0]["last"] == 105.0
    assert api.get("/api/sparklines", params={"symbols": TR}).json()[TR]["closes"][-1] == 105.0
    assert api.get("/api/events", params={"symbol": TR}).status_code in (404, 501)
    assert len(agency.urls) == 1

    assert api.delete("/api/statistics/cache").status_code == 204
    assert api.get("/api/statistics").json()["storage"]["values"] == 0


def test_only_an_admin_changes_the_selection(multi: Multi) -> None:
    assert multi.new_client().get("/api/statistics").status_code == 401
    seen = multi.alice.get("/api/statistics")
    assert seen.status_code == 200 and seen.json()["canEdit"] is False
    assert multi.alice.put("/api/statistics/areas", json={"areas": ["TR"]}).status_code == 403
    assert multi.alice.delete("/api/statistics/cache").status_code == 403
    assert multi.owner.put("/api/statistics/areas", json={"areas": ["TR"]}).status_code == 200


# ------------------------------------------------------------ kinds of series


def test_quarters_are_dated_on_their_first_day() -> None:
    body = dataset({"TR": {"2026-Q1": 1.0, "2026-Q2": None, "2026-Q3": -2.5}})
    assert eurostat.parse(body, quarterly=True) == {
        "TR": [(month(2026, 1), 1.0), (month(2026, 7), -2.5)],
    }
    with pytest.raises(eurostat.UnexpectedAnswer):
        eurostat.parse(dataset({"TR": {"2026-01": 1.0}}), quarterly=True)


def test_catalogue_is_consistent() -> None:
    for kind in SERIES:
        assert kind.areas <= AREAS.keys() and kind.areas, kind.code
        assert kind.source is not EUROSTAT or (dict(kind.params)["freq"] == "Q") == (
            kind.every == "quarter"
        ), kind.code
        assert is_stats_symbol(stats_symbol("TR", kind.code)), kind.code
        # Surveys are the Commission's, which Eurostat's own permission does not cover.
        assert (kind.credit is not None) == kind.dataset.startswith("ei_bs"), kind.code
    # Eurostat's permission leaves out trade data declared by these two.
    assert not {"STATS:AT.TRADE", "STATS:CH.TRADE"} & {x.symbol for x in all_series()}


def test_a_dataset_may_name_an_area_differently() -> None:
    by_symbol = {x.symbol: x for x in all_series()}
    assert by_symbol["STATS:EA.YIELD"].geo == "EA"
    assert by_symbol["STATS:EA.CONSUMER"].geo == "EA21"


def test_the_makers_of_a_survey_are_credited(service: OfficialService) -> None:
    service.set_areas(["TR"])
    source = service.info("STATS:TR.CONFIDENCE")["source"]
    assert source["name"] == "European Commission (DG ECFIN), via Eurostat"
    assert "CC BY 4.0" in source["licence"] and source["form"] == "points"


def test_a_passing_server_error_is_tried_again(
    engine: Engine, agency: Agency, clock: Clock
) -> None:
    failures = [500]

    def send(
        url: str, headers: Mapping[str, str], t: float
    ) -> tuple[int, Mapping[str, str], bytes]:
        status, resp, body = agency(url, headers, t)
        return (failures.pop(), {}, b"") if failures else (status, resp, body)

    service = OfficialService(
        engine, client=OfficialClient(send=send, retry_waits_s=(0, 0)), now=clock
    )
    service.set_areas(["TR", "DE"])
    assert closes(service) and len(agency.urls) == 2 and used(engine) == 2  # every try counts
    failures = [500, 500, 500]
    with pytest.raises(UpstreamUnavailable):
        closes(service, DE)
    assert len(agency.urls) == 5
    service.close()


# ------------------------------------------------------------ other agencies


def series(symbol: str) -> catalogue.Series:
    found = find_series(symbol)
    assert found is not None
    return found


def vectors(values: Mapping[str, Mapping[str, float | None]]) -> bytes:
    """A Statistics Canada answer: vector -> {first day of the period: value}."""
    return json.dumps(
        [
            {
                "status": "SUCCESS",
                "object": {
                    "vectorId": int(v),
                    "vectorDataPoint": [{"refPer": d, "value": x} for d, x in rows.items()],
                },
            }
            for v, rows in values.items()
        ]
    ).encode()


def test_only_sources_whose_terms_were_read_are_offered() -> None:
    assert all(x.kind.source.terms_checked for x in all_series())
    assert {x.kind.source.id for x in all_series()} == SOURCES.keys()


def test_statcan_makes_growth_from_the_level_and_scales() -> None:
    batch = [series(f"STATS:CA.{k}") for k in ("GDP", "GDPQTR", "RETAIL")]
    request = statcan.plan(batch, date(2026, 12, 24), True).requests[0]
    ids = urllib.parse.parse_qs(urllib.parse.urlsplit(request.url).query)["vectorIds"][0]
    assert ids.count(",") == 1  # both growth series come from one vector
    gdp, retail = batch[0].kind.ident, batch[2].kind.ident
    quarters = ("2025-01-01", "2025-04-01", "2025-07-01", "2025-10-01", "2026-01-01")
    levels = dict(zip(quarters, (100.0, 102.0, None, 104.0, 105.0), strict=True))
    found = statcan.read(vectors({gdp: levels, retail: {"2026-01-01": 7000.0}}), batch)
    assert found == {
        "STATS:CA.GDP": [(month(2026, 1), 5.0)],
        # No value for the quarter without a level, nor for the one after it.
        "STATS:CA.GDPQTR": [(month(2025, 4), 2.0), (month(2026, 1), 0.96)],
        "STATS:CA.RETAIL": [(month(2026, 1), 7.0)],
    }


def test_ons_reads_months_or_quarters() -> None:
    doc = {
        "description": {"cdid": "D7BT"},
        "months": [{"date": "2026 JAN", "value": "1.5"}, {"date": "2026 FEB", "value": ""}],
        "quarters": [{"date": "2026 Q3", "value": "-0.5"}],
    }
    cpi, gdp = series("STATS:GB.CONSUMER"), series("STATS:GB.GDP")
    assert ons.read(json.dumps(doc).encode(), [cpi]) == {cpi.symbol: [(month(2026, 1), 1.5)]}
    assert ons.read(json.dumps(doc).encode(), [gdp]) == {}  # another series than asked for
    doc["description"] = {"cdid": "IHYR"}
    assert ons.read(json.dumps(doc).encode(), [gdp]) == {gdp.symbol: [(month(2026, 7), -0.5)]}


def test_ecb_keeps_the_rate_at_the_end_of_each_month() -> None:
    rate = series("STATS:EA.RATE")
    days = (("2026-06-30", 1.5), ("2026-06-16", 1.0), ("2026-07-01", 1.5), ("2026-07-02", 1.75))
    lines = [f"{rate.kind.dataset},{day},{value}" for day, value in days]
    body = "\r\n".join(["KEY,TIME_PERIOD,OBS_VALUE", *lines]).encode()
    assert ecb.read(body, [rate]) == {rate.symbol: [(month(2026, 6), 1.5), (month(2026, 7), 1.75)]}


@pytest.mark.parametrize("agency_module", [statcan, ons, ecb, bls])
@pytest.mark.parametrize("body", [b"", b"<html></html>", b"{}", b"[1]", b"\xff"])
def test_other_agencies_refuse_anything_else(agency_module: Any, body: bytes) -> None:
    symbol = {statcan: "CA.CORE", ons: "GB.CORE"}.get(agency_module, "EA.RATE")
    with contextlib.suppress(UnexpectedAnswer):
        assert agency_module.read(body, [series(f"STATS:{symbol}")]) == {}


def test_one_request_serves_all_canadian_series_that_are_due(engine: Engine, clock: Clock) -> None:
    urls: list[str] = []

    def send(url: str, headers: Mapping[str, str], _: float) -> tuple[int, dict[str, str], bytes]:
        urls.append(url)
        ids = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)["vectorIds"][0]
        rows = {f"2026-{m:02d}-01": 100.0 + m for m in range(1, 6)}
        return 200, {}, vectors({v.strip('"'): rows for v in ids.split(",")})

    service = OfficialService(engine, client=OfficialClient(send=send), now=clock)
    service.set_areas(["CA"])
    closes(service, "STATS:CA.CORE")
    closes(service, "STATS:CA.FOOD")
    assert len(urls) == 2
    source = service.info("STATS:CA.CORE")["source"]
    assert source["statement"].startswith("Adapted from Statistics Canada, Consumer Price Index")
    assert "May 2026" in source["statement"]
    clock.now += timedelta(days=2)
    closes(service, "STATS:CA.CORE")
    drain(service)
    assert len(urls) == 3 and urls[-1].count("%22") == 4
    service.close()


def test_us_series_share_few_requests(engine: Engine, clock: Clock) -> None:
    asked: list[dict[str, Any]] = []

    def post(
        url: str, headers: Mapping[str, str], _: float, body: bytes
    ) -> tuple[int, dict[str, str], bytes]:
        want = json.loads(body)
        asked.append(want)
        value = str(100 + len(asked))
        data = [
            {"year": want["endyear"], "period": p, "value": v}
            for p, v in (("M13", "9"), ("M02", "-"), ("M01", value))
        ]
        found = [{"seriesID": i, "data": data} for i in want["seriesid"]]
        doc = {"status": "REQUEST_SUCCEEDED", "message": [], "Results": {"series": found}}
        return 200, {}, json.dumps(doc).encode()

    service = OfficialService(engine, client=OfficialClient(post=post), now=clock)
    service.set_areas(["US"])
    assert closes(service, "STATS:US.CONSUMER") == [104.0, 103.0, 102.0, 101.0]
    assert closes(service, "STATS:US.JOBLESS") == [104.0, 103.0, 102.0, 101.0]
    # The sentence the terms ask for, word for word, with the day of the download.
    assert service.info("STATS:US.CONSUMER")["source"]["statement"] == (
        "Retrieved from BLS.gov on 2026-12-24. BLS.gov cannot vouch for the data or analyses "
        "derived from these data after the data have been retrieved from BLS.gov."
    )
    assert len(asked) == 4 and len(asked[0]["seriesid"]) == len(catalogue._BLS_SERIES)
    # A day later: one request, for the latest ten years; older values stay.
    clock.now += timedelta(days=1, minutes=1)
    closes(service, "STATS:US.CONSUMER")
    drain(service)
    assert len(asked) == 5 and asked[-1]["startyear"] == "2017"
    assert closes(service, "STATS:US.CONSUMER") == [104.0, 103.0, 102.0, 105.0]
    service.close()


# ------------------------------------------------- changes, release dates, credits


def test_changes_are_calculated_from_the_stored_series(
    service: OfficialService, agency: Agency, engine: Engine
) -> None:
    service.set_areas(["TR"])
    agency.months = {"2025-01": 100.0, "2025-03": 80.0, "2026-01": 110.0, "2026-02": 121.0}
    frame, _ = service.bars(f"{TR}.YOY", MONTHLY, limit=100)
    assert list(zip(frame["ts"], frame["close"], strict=True)) == [(month(2026, 1), 10.0)]
    # March 2025 has no February before it: no point, rather than a change over two months.
    assert closes(service, f"{TR}.MOM") == [10.0]
    assert closes(service) == [100.0, 80.0, 110.0, 121.0]
    assert len(agency.urls) == 1
    with Session(engine) as s:
        assert set(s.scalars(select(OfficialObservation.series))) == {TR}
    quote = service.quotes([f"{TR}.MOM"])[0]
    assert (quote["last"], quote["prevClose"], quote["changePercent"]) == (10.0, None, None)
    source = service.info(f"{TR}.YOY")["source"]
    assert (source["calculated"], source["form"], source["decimals"]) == (True, "percent", 1)
    assert [v["symbol"] for v in source["variants"]] == [TR, f"{TR}.YOY", f"{TR}.MOM"]
    assert not service.info(TR)["source"]["calculated"]


def test_only_levels_have_changes() -> None:
    assert [x.kind.change for x in series("STATS:DE.HOUSES").variants] == ["", "YOY", "QOQ"]
    for symbol in ("STATS:TR.JOBLESS", "STATS:DE.TRADE", "STATS:DE.GDP", "STATS:DE.SENTIMENT"):
        assert series(symbol).variants == () and find_series(f"{symbol}.YOY") is None
    assert find_series("STATS:DE.HOUSES.MOM") is None
    assert parse_stats("STATS:TR.PRODUCER.YOY.YOY") is None
    jobs = series("STATS:US.PAYROLLS.MOM").kind
    assert (jobs.form, jobs.decimals) == ("money", 0)  # jobs added, not percent


def test_search_finds_changes(service: OfficialService) -> None:
    service.set_areas(["US", "TR"])

    def rows(q: str) -> list[str]:
        first, rest = service.search(q)
        return [r["symbol"].removeprefix("STATS:") for r in (*first, *rest)]

    assert rows("us inflation")[0] == "US.CONSUMER.YOY"
    assert rows("us cpi")[:2] == ["US.CONSUMER", "US.CONSUMER.YOY"]
    assert "US.CONSUMER.MOM" not in rows("us cpi")
    assert rows("uscpi mom") == ["US.CONSUMER.MOM", "US.CORE.MOM"]
    assert rows("turkey producer prices") == ["TR.PRODUCER"]
    assert rows("turkey producer prices yearly") == ["TR.PRODUCER.YOY"]


def test_ons_waits_for_the_next_release_and_asks_only_for_newer_data(
    engine: Engine, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    sent: list[Mapping[str, str]] = []
    release = "28 December 2026"

    def send(url: str, headers: Mapping[str, str], _: float) -> tuple[int, dict[str, str], bytes]:
        sent.append(headers)
        if headers.get("If-None-Match") == 'W/"a"':
            return 304, {}, b""
        doc = {
            "description": {"cdid": "D7BT", "nextRelease": release},
            "months": [{"date": "2026 NOV", "value": "1.5"}],
        }
        return 200, {"etag": 'W/"a"'}, json.dumps(doc).encode()

    service = OfficialService(engine, client=OfficialClient(send=send), now=clock)
    service.set_areas(["GB"])
    cpi = "STATS:GB.CONSUMER"

    def look() -> int:
        assert closes(service, cpi) == [1.5]
        drain(service)
        return len(sent)

    assert look() == 1 and "If-None-Match" not in sent[0]
    clock.now += timedelta(days=3)
    assert look() == 1  # nothing new before the release
    clock.now += timedelta(days=1)
    assert look() == 2 and sent[1]["If-None-Match"] == 'W/"a"'
    clock.now += timedelta(hours=23)
    assert look() == 2  # "not changed" counts as a check, and the values stay
    # Another version of the app may store the answer differently: it asks for all of it.
    monkeypatch.setattr("tickerglass_api.services.official.service.__version__", "0.0.0-other")
    clock.now += timedelta(days=2)
    assert look() == 3 and "If-None-Match" not in sent[2]
    service.close()


def test_a_far_or_unknown_release_date_does_not_stop_the_checks(
    engine: Engine, clock: Clock
) -> None:
    dates = iter(("20 June 2027", "To be announced", "1 January 2020"))
    sent = 0

    def send(url: str, headers: Mapping[str, str], _: float) -> tuple[int, dict[str, str], bytes]:
        nonlocal sent
        sent += 1
        doc = {
            "description": {"cdid": "D7BT", "nextRelease": next(dates)},
            "months": [{"date": "2026 NOV", "value": "1.5"}],
        }
        return 200, {}, json.dumps(doc).encode()

    service = OfficialService(engine, client=OfficialClient(send=send), now=clock)
    service.set_areas(["GB"])
    for wait, count in ((0, 1), (6, 1), (1.1, 2), (1.1, 3)):
        clock.now += timedelta(days=wait)
        closes(service, "STATS:GB.CONSUMER")
        drain(service)
        assert sent == count
    service.close()


def test_credits_name_the_agency_of_each_series(service: OfficialService) -> None:
    service.set_areas(["TR"])
    closes(service)
    found = service.credits(["AAPL", f"{TR}/STATS:DE.PRODUCER", f"{TR}.YOY"])
    assert [(c["symbol"], c["source"]) for c in found] == [
        (TR, "Eurostat"),  # Germany is off: nothing is read of it
        (f"{TR}.YOY", "Calculated by TickerGlass from Eurostat data"),
    ]
    assert service.credits(["AAPL", "BREADTH:SP500.ADV"]) == []


def test_quotes_back_off_from_a_series_never_stored(
    service: OfficialService, agency: Agency, clock: Clock
) -> None:
    service.set_areas(["TR"])
    agency.answer = (200, {}, b"<html></html>")

    def poll() -> int:
        clock.now += timedelta(minutes=5)  # past the agency's own pause
        service.quotes([TR])
        drain(service)
        return len(agency.urls)

    assert poll() == 1
    assert [poll() for _ in range(5)] == [1] * 5
    clock.now += timedelta(hours=1)
    assert poll() == 2  # the second wait is twice as long
    clock.now += timedelta(hours=1)
    assert poll() == 2
    clock.now += timedelta(minutes=5)
    agency.answer = None
    assert closes(service)  # opening it retries at once
    assert service._retry == {}
