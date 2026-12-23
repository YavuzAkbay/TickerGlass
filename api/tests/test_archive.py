"""The local history archive (docs/design/history-archive.md): write-through, restore,
rescaling, the row budget, startup seeding and the admin routes."""

import gzip
import time
from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
from alembic import command
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, func, inspect, select
from sqlalchemy.orm import Session
from test_bars import FullProvider
from test_stack_switch import _spec
from test_userdata import alembic_config

from tickerglass_api.app import create_app
from tickerglass_api.backups.snapshot import make_snapshot
from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.intervals import resolve_interval
from tickerglass_api.models import ArchiveBar, Bar, SeriesMeta
from tickerglass_api.providers.base import (
    BAR_COLUMNS,
    ProviderError,
    ProviderUnsupported,
    RateLimited,
    SymbolNotFound,
    UpstreamUnavailable,
)
from tickerglass_api.providers.demo import DemoProvider
from tickerglass_api.providers.registry import PROVIDERS
from tickerglass_api.services import archive as archive_module
from tickerglass_api.services.archive import HistoryArchive
from tickerglass_api.services.barops import Mixed, Uniform, classify_closed
from tickerglass_api.services.bars import TAIL_RETRY_AFTER, BarService, TailPolicy
from tickerglass_api.services.cache_gate import CacheGate, CacheRetired
from tickerglass_api.services.cache_source import clear_market_tables, ensure_cache_source
from tickerglass_api.services.maintenance import CacheMaintenance
from tickerglass_api.services.stats import CacheStats
from tickerglass_api.settings import Settings

FIVE = resolve_interval("5m")
DAY = resolve_interval("1d")
START = datetime(2026, 6, 1, 14, 0, tzinfo=UTC)
#: Ten days of 5m bars, six a day: the tail refresh (4 days back) cannot reach the first ones.
STAMPS = [START + timedelta(days=d, minutes=5 * i) for d in range(10) for i in range(6)]
#: The newest bar has just closed.
NOW = STAMPS[-1] + timedelta(minutes=5)
LATER = NOW + timedelta(minutes=2)
#: Pause of a restored series whose symbol the provider does not know or cannot serve.
GONE = timedelta(seconds=TailPolicy().unknown_symbol_ttl_s)


def frame(stamps: list[datetime], first_price: float = 100.0) -> pd.DataFrame:
    rows = []
    for i, t in enumerate(stamps):
        price = first_price + i
        rows.append((int(t.timestamp()), price, price + 1, price - 1, price, price * 0.9, 1000.0))
    return pd.DataFrame(rows, columns=BAR_COLUMNS)


def halved(df: pd.DataFrame) -> pd.DataFrame:
    """`df` after a 2:1 split."""
    out = df.copy()
    for column in ("open", "high", "low", "close", "adj_close"):
        out[column] = out[column] / 2
    out["volume"] = out["volume"] * 2
    return out


class Upstream(FullProvider):
    """`FullProvider` that fails every `history` call with `error` while it is set."""

    error: Exception | None = None

    def history(
        self,
        symbol: str,
        interval: str,
        start: datetime | None,
        end: datetime | None,
        prepost: bool,
    ) -> pd.DataFrame:
        found = super().history(symbol, interval, start, end, prepost)
        if self.error is not None:
            raise self.error
        return found


@pytest.fixture
def engine(tmp_path: Path) -> Engine:
    url = f"sqlite:///{tmp_path}/a.db"
    run_migrations(url)
    return make_engine(url)


def make_store(engine: Engine, max_rows: int = 1_000_000, enabled: bool = True) -> HistoryArchive:
    return HistoryArchive(engine, enabled=enabled, max_rows=max_rows)


def service(
    engine: Engine, provider: Any, store: HistoryArchive, source: str = "one", **kw: Any
) -> BarService:
    return BarService(engine, provider, archive=store.for_source(source), **kw)


def read(svc: BarService, spec: Any = FIVE, now: datetime = NOW) -> pd.DataFrame:
    return svc.get_bars("AAPL", spec, False, limit=100_000, now=now).bars


def archived(engine: Engine, source: str = "one", interval: str = "5m") -> pd.DataFrame:
    with Session(engine) as s:
        rows = s.scalars(
            select(ArchiveBar)
            .where(ArchiveBar.source == source, ArchiveBar.interval == interval)
            .order_by(ArchiveBar.ts)
        ).all()
        return pd.DataFrame(
            [(r.ts, r.open, r.high, r.low, r.close, r.adj_close, r.volume) for r in rows],
            columns=BAR_COLUMNS,
        )


def total(engine: Engine, model: Any = ArchiveBar) -> int:
    with Session(engine) as s:
        return s.scalar(select(func.count()).select_from(model)) or 0


def wipe_cache(engine: Engine) -> None:
    with Session(engine) as s, s.begin():
        clear_market_tables(s)


def same(left: pd.DataFrame, right: pd.DataFrame) -> None:
    assert left["ts"].tolist() == right["ts"].tolist()
    for column in BAR_COLUMNS[1:]:
        assert left[column].tolist() == pytest.approx(right[column].tolist()), column


# ------------------------------------------------------------------ disabled


def test_disabled_neither_writes_nor_reads(engine: Engine) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    off = make_store(engine, enabled=False)
    assert off.for_source("one") is None
    same(read(service(engine, provider, off)), bars)
    assert total(engine) == 0

    # Stored rows stay, and are not used.
    wipe_cache(engine)
    read(service(engine, provider, make_store(engine)))
    wipe_cache(engine)
    provider.error = UpstreamUnavailable("down")
    with pytest.raises(UpstreamUnavailable):
        read(service(engine, provider, off))
    assert total(engine) == len(bars) - 1


# ------------------------------------------------------------- write-through


def test_backfill_and_tail_refresh_are_written_through(engine: Engine) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars.iloc[:-2].reset_index(drop=True)})
    svc = service(engine, provider, make_store(engine))
    read(svc, now=STAMPS[-3] + timedelta(minutes=5))
    same(archived(engine), bars.iloc[:-3])
    provider.frames[("AAPL", "5m")] = bars
    read(svc, now=LATER)
    same(archived(engine), bars.iloc[:-1])


def test_forming_intraday_bar_is_not_archived(engine: Engine) -> None:
    bars = frame(STAMPS)
    svc = service(engine, Upstream({("AAPL", "5m"): bars}), make_store(engine))
    # One second before the newest bar closes.
    assert len(read(svc, now=NOW - timedelta(seconds=1))) == len(bars)
    same(archived(engine), bars.iloc[:-1])


def test_newest_calendar_bar_is_archived_once_a_newer_one_exists(engine: Engine) -> None:
    days = [datetime(2026, 6, d, tzinfo=UTC) for d in range(1, 6)]
    bars = frame(days)
    provider = Upstream({("AAPL", "1d"): bars.iloc[:4].reset_index(drop=True)})
    svc = service(engine, provider, make_store(engine))
    now = days[3] + timedelta(days=3)  # long closed, but the newest of the response
    read(svc, DAY, now)
    same(archived(engine, interval="1d"), bars.iloc[:3])
    provider.frames[("AAPL", "1d")] = bars
    read(svc, DAY, now + timedelta(hours=1))
    same(archived(engine, interval="1d"), bars.iloc[:4])


def test_retired_write_reaches_neither_table_nor_the_row_count(engine: Engine) -> None:
    gate, store = CacheGate(), make_store(engine)

    class Switching(Upstream):
        def history(self, *args: Any) -> pd.DataFrame:
            found = super().history(*args)
            gate.advance()
            return found

    provider = Switching({("AAPL", "5m"): frame(STAMPS)})
    svc = service(engine, provider, store, gate=gate, generation=0)
    assert store.rows() == 0
    with pytest.raises(CacheRetired):
        read(svc)
    assert total(engine) == 0 and store.rows() == 0


def test_row_count_follows_commits_without_recounting(engine: Engine) -> None:
    store = make_store(engine)
    assert store.rows() == 0
    svc = service(engine, Upstream({("AAPL", "5m"): frame(STAMPS)}), store)
    read(svc)
    assert store.rows() == len(STAMPS) - 1
    read(svc, now=LATER)  # updates only
    assert store.rows() == len(STAMPS) - 1


# ------------------------------------------------------- survival and restore


def test_archive_survives_prune_cache_clear_and_source_switch(engine: Engine) -> None:
    ensure_cache_source(engine, "one")
    svc = service(engine, Upstream({("AAPL", "5m"): frame(STAMPS)}), make_store(engine))
    read(svc)
    svc.prune(
        NOW + timedelta(days=400),
        max_rows=0,
        intraday_retention_days=0,
        daily_retention_days=0,
        protect_s=0,
    )
    assert total(engine, Bar) == 0 and total(engine) == len(STAMPS) - 1
    wipe_cache(engine)
    assert ensure_cache_source(engine, "two")
    assert total(engine) == len(STAMPS) - 1


def test_backfill_gets_older_archived_bars_back(engine: Engine) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    store = make_store(engine)
    read(service(engine, provider, store))
    wipe_cache(engine)
    # The provider's window has moved on.
    provider.frames[("AAPL", "5m")] = bars.iloc[30:].reset_index(drop=True)
    same(read(service(engine, provider, store), now=LATER), bars)
    assert total(engine) == len(bars) - 1


def test_another_source_never_fills_gaps(engine: Engine) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    store = make_store(engine)
    read(service(engine, provider, store, "one"))
    wipe_cache(engine)
    short = bars.iloc[30:].reset_index(drop=True)
    provider.frames[("AAPL", "5m")] = short
    same(read(service(engine, provider, store, "two"), now=LATER), short)


def test_daily_rebackfill_keeps_archived_history(engine: Engine) -> None:
    days = [datetime.combine(date(2026, 5, d), datetime.min.time(), UTC) for d in range(1, 21)]
    bars = frame(days)
    provider = Upstream({("AAPL", "1d"): bars})
    svc = service(engine, provider, make_store(engine))
    now = days[-1] + timedelta(hours=20)
    read(svc, DAY, now)
    # A split, and the provider no longer serves the oldest days: the re-backfill the changed
    # tail triggers rescales what only the archive still has.
    split = halved(bars)
    provider.frames[("AAPL", "1d")] = split.iloc[8:].reset_index(drop=True)
    same(read(svc, DAY, now + timedelta(hours=1)), split)
    same(archived(engine, interval="1d"), split.iloc[:-1])


# ------------------------------------------------------------------ rescaling


def test_split_on_tail_refresh_rescales_the_archive(engine: Engine) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    stats = CacheStats()
    svc = service(engine, provider, make_store(engine), stats=stats)
    read(svc)
    split = halved(bars)
    provider.frames[("AAPL", "5m")] = split
    same(read(svc, now=LATER), split)
    assert stats.counter("bars.overlap_rescaled") == 1
    same(archived(engine), split.iloc[:-1])


@pytest.mark.parametrize("batch", [2000, 4])
def test_split_while_uncached_rescales_on_backfill(
    engine: Engine, batch: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(archive_module, "UPSERT_BATCH", batch)
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    stats, store = CacheStats(), make_store(engine)
    read(service(engine, provider, store))
    wipe_cache(engine)
    split = halved(bars)
    provider.frames[("AAPL", "5m")] = split.iloc[30:].reset_index(drop=True)
    same(read(service(engine, provider, store, stats=stats), now=LATER), split)
    assert stats.counter("bars.archive_rescaled") == 1
    same(archived(engine), split.iloc[:-1])


def test_revised_overlap_leaves_older_rows(engine: Engine) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    stats, store = CacheStats(), make_store(engine)
    read(service(engine, provider, store))
    wipe_cache(engine)
    revised = bars.iloc[30:].reset_index(drop=True)
    revised.loc[0, ["close", "adj_close"]] *= 1.005
    provider.frames[("AAPL", "5m")] = revised
    got = read(service(engine, provider, store, stats=stats), now=LATER)
    expected = pd.concat([bars.iloc[:30], revised], ignore_index=True)
    same(got, expected)
    same(archived(engine), expected.iloc[:-1])
    assert stats.counter("bars.archive_rescaled") == 0


def test_without_overlap_older_rows_stay(engine: Engine) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars.iloc[:30].reset_index(drop=True)})
    store = make_store(engine)
    read(service(engine, provider, store))
    wipe_cache(engine)
    provider.frames[("AAPL", "5m")] = halved(bars.iloc[40:]).reset_index(drop=True)
    got = read(service(engine, provider, store), now=LATER)
    same(got, pd.concat([bars.iloc[:29], halved(bars.iloc[40:])], ignore_index=True))


# ---------------------------------------------------------- provider failures


@pytest.mark.parametrize(
    "error",
    [UpstreamUnavailable("down"), SymbolNotFound("AAPL"), ProviderUnsupported("intraday")],
)
def test_failed_first_backfill_serves_the_archive(engine: Engine, error: ProviderError) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    stats, store = CacheStats(), make_store(engine)
    read(service(engine, provider, store))
    wipe_cache(engine)
    provider.error = error
    provider.calls.clear()
    svc = service(engine, provider, store, stats=stats)
    kept = bars.iloc[:-1]  # the newest bar of the response was not archived
    same(read(svc, now=LATER), kept)
    assert len(provider.calls) == 1 and stats.counter("bars.archive_restored") == 1

    # Retried like a failed tail refresh (a lasting refusal much later): not before the
    # pause is over, then a backfill.
    pause = TAIL_RETRY_AFTER if isinstance(error, UpstreamUnavailable) else GONE
    same(read(svc, now=LATER + pause - timedelta(seconds=1)), kept)
    assert len(provider.calls) == 1
    same(read(svc, now=LATER + pause), kept)
    assert len(provider.calls) == 2

    provider.error = None
    newer = frame([*STAMPS, NOW])
    provider.frames[("AAPL", "5m")] = newer.iloc[30:].reset_index(drop=True)
    recovered = LATER + 2 * pause + timedelta(minutes=5)
    same(read(svc, now=recovered), newer)
    assert stats.counter("bars.rebackfill") == 2
    # A real fetch happened: from here on an ordinary tail refresh.
    read(svc, now=recovered + timedelta(minutes=1))
    assert stats.counter("bars.rebackfill") == 2


def test_symbol_gone_with_empty_answers_keeps_serving(engine: Engine) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    store = make_store(engine)
    read(service(engine, provider, store))
    wipe_cache(engine)
    del provider.frames[("AAPL", "5m")]  # no error, just no bars
    svc = service(engine, provider, store, session_lookup=lambda _: None)
    same(read(svc, now=LATER), bars.iloc[:-1])
    calls = len(provider.calls)
    same(read(svc, now=LATER + GONE), bars.iloc[:-1])
    assert len(provider.calls) > calls
    assert total(engine) == len(bars) - 1


def test_rate_limit_pause_is_respected(engine: Engine) -> None:
    provider = Upstream({("AAPL", "5m"): frame(STAMPS)})
    store = make_store(engine)
    read(service(engine, provider, store))
    wipe_cache(engine)
    provider.error = RateLimited("slow down", retry_after=600)
    provider.calls.clear()
    svc = service(engine, provider, store)
    read(svc, now=LATER)
    read(svc, now=LATER + timedelta(seconds=599))
    assert len(provider.calls) == 1
    read(svc, now=LATER + timedelta(seconds=600))
    assert len(provider.calls) == 2


def test_failure_with_nothing_archived_is_raised_as_before(engine: Engine) -> None:
    provider = Upstream({})
    svc = service(engine, provider, make_store(engine))
    with pytest.raises(SymbolNotFound):
        read(svc)
    calls = len(provider.calls)
    with pytest.raises(SymbolNotFound):
        read(svc)
    assert len(provider.calls) == calls  # remembered as unknown
    provider.error = UpstreamUnavailable("down")
    with pytest.raises(UpstreamUnavailable):
        svc.get_bars("MSFT", FIVE, False, now=NOW)
    assert total(engine, SeriesMeta) == 0


# ------------------------------------------------------------------ row budget


def test_full_archive_takes_no_new_rows_but_stays_up_to_date(engine: Engine) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    store = make_store(engine, max_rows=20)
    svc = service(engine, provider, store)
    same(read(svc), bars)  # the cache is not bounded by the archive
    same(archived(engine), bars.iloc[:20])
    assert store.rows() == 20 and store.status()["full"]

    # Existing rows are still rescaled and updated.
    split = halved(bars)
    provider.frames[("AAPL", "5m")] = split
    read(svc, now=LATER)
    same(archived(engine), split.iloc[:20])
    revised = split.copy()
    revised.loc[19, ["close", "adj_close"]] = 3.0
    provider.frames[("AAPL", "5m")] = revised
    wipe_cache(engine)
    read(svc, now=LATER + timedelta(minutes=1))
    same(archived(engine), revised.iloc[:20])
    assert total(engine) == 20


def test_budget_spans_batches_of_one_write(engine: Engine, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(archive_module, "UPSERT_BATCH", 8)
    store = make_store(engine, max_rows=20)
    read(service(engine, Upstream({("AAPL", "5m"): frame(STAMPS)}), store))
    assert total(engine) == 20 and store.rows() == 20


# ------------------------------------------------------------------ seeding


def test_seeding_copies_closed_cached_bars_and_keeps_archived_ones(engine: Engine) -> None:
    bars = frame(STAMPS)
    days = [datetime(2026, 6, d, tzinfo=UTC) for d in range(1, 6)]
    daily = frame(days)
    provider = Upstream({("AAPL", "5m"): bars, ("AAPL", "1d"): daily})
    off = make_store(engine, enabled=False)
    svc = service(engine, provider, off)
    # Fetched while the newest 5m bar was still forming; it has closed since.
    read(svc, now=NOW - timedelta(minutes=1))
    read(svc, DAY, NOW)
    with Session(engine) as s, s.begin():
        s.add(
            ArchiveBar(
                source="one",
                symbol="AAPL",
                interval="5m",
                prepost=False,
                ts=int(STAMPS[0].timestamp()),
                open=1,
                high=1,
                low=1,
                close=1,
                adj_close=1,
                volume=1,
            )
        )
    store = make_store(engine)
    seeder = store.for_source("one")
    assert seeder is not None
    assert seeder.seed() == (len(bars) - 2) + (len(daily) - 1)
    got = archived(engine)
    assert got["ts"].tolist() == bars["ts"].tolist()[:-1]
    assert got["close"].iat[0] == 1  # the archived row wins
    same(archived(engine, interval="1d"), daily.iloc[:-1])
    assert store.rows() == total(engine)
    assert seeder.seed() == 0


def test_seeding_stops_at_the_budget(engine: Engine) -> None:
    provider = Upstream({("AAPL", "5m"): frame(STAMPS), ("MSFT", "5m"): frame(STAMPS)})
    svc = BarService(engine, provider)
    svc.get_bars("AAPL", FIVE, False, now=NOW)
    svc.get_bars("MSFT", FIVE, False, now=NOW)
    store = make_store(engine, max_rows=70)
    seeder = store.for_source("one")
    assert seeder is not None
    assert seeder.seed() == 70
    assert total(engine) == 70 and store.rows() == 70


# ---------------------------------------------------------- status and delete


def test_status_and_filtered_delete(engine: Engine) -> None:
    provider = Upstream({("AAPL", "5m"): frame(STAMPS), ("MSFT", "5m"): frame(STAMPS)})
    store = make_store(engine)
    for source in ("one", "two"):
        svc = service(engine, provider, store, source)
        for symbol in ("AAPL", "MSFT"):
            svc.get_bars(symbol, FIVE, False, now=NOW)
        wipe_cache(engine)
    kept = len(STAMPS) - 1  # per series: all but the newest bar of the response
    status = store.status()
    assert status["enabled"] and not status["full"]
    assert status["rows"] == 4 * kept and status["maxRows"] == 1_000_000
    assert [(r["source"], r["symbol"]) for r in status["series"]] == [
        ("one", "AAPL"),
        ("one", "MSFT"),
        ("two", "AAPL"),
        ("two", "MSFT"),
    ]
    assert status["series"][0] == {
        "source": "one",
        "symbol": "AAPL",
        "interval": "5m",
        "prepost": False,
        "bars": kept,
        "from": int(STAMPS[0].timestamp()),
        "to": int(STAMPS[-2].timestamp()),
    }
    assert store.delete(source="one", symbol="AAPL") == kept
    assert store.delete(interval="1d") == 0
    assert store.delete(symbol="MSFT") == 2 * kept
    assert store.rows() == kept
    assert store.delete() == kept
    assert store.rows() == 0 and total(engine) == 0


def test_maintenance_recounts_the_rows(engine: Engine) -> None:
    stats, store = CacheStats(), make_store(engine)
    svc = service(engine, Upstream({("AAPL", "5m"): frame(STAMPS)}), store)
    read(svc)
    store.add(1000)  # drifted
    CacheMaintenance(engine, svc, Settings(), stats, archive=store).run_once(NOW)
    assert store.rows() == len(STAMPS) - 1
    assert stats.gauge("archive.rows") == len(STAMPS) - 1


def test_backups_without_the_cache_keep_the_archive(engine: Engine, tmp_path: Path) -> None:
    read(service(engine, Upstream({("AAPL", "5m"): frame(STAMPS)}), make_store(engine)))
    db = tmp_path / "a.db"
    snap = make_snapshot(
        db, tmp_path, include_cache=False, passphrase=None, app_version="x", now=NOW
    )
    copy = tmp_path / "copy.db"
    copy.write_bytes(gzip.decompress(snap.path.read_bytes()))
    restored = create_engine(f"sqlite:///{copy}")
    assert total(restored) == len(STAMPS) - 1 and total(restored, Bar) == 0
    restored.dispose()


def test_migration_up_and_down(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path}/m.db"
    cfg = alembic_config(url)
    engine = create_engine(url)
    command.upgrade(cfg, "head")
    assert "archive_bars" in inspect(engine).get_table_names()
    command.downgrade(cfg, "a8d4c7f1b630")
    assert "archive_bars" not in inspect(engine).get_table_names()
    command.upgrade(cfg, "head")
    with engine.connect() as conn:
        sql = conn.exec_driver_sql("SELECT sql FROM sqlite_master WHERE name = 'archive_bars'")
        assert "WITHOUT ROWID" in sql.scalar_one()
    engine.dispose()


# ------------------------------------------------------------------ the app


@pytest.fixture
def start(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Callable[..., TestClient]]:
    """Starts an app on one shared database; calling again is a restart."""
    monkeypatch.delenv("MARKET_PROVIDER", raising=False)
    for pid in ("fakeone", "faketwo"):
        monkeypatch.setitem(PROVIDERS, pid, _spec(pid, lambda *_: DemoProvider()))
    clients: list[TestClient] = []

    def make(**settings: Any) -> TestClient:
        while clients:
            clients.pop().__exit__(None, None, None)
        app = create_app(
            database_url=f"sqlite:///{tmp_path}/app.db",
            settings_override=Settings(
                _env_file=None,
                **{"market_provider": "fakeone", "provider_switch_cooldown_s": 0, **settings},
            ),
        )
        client = TestClient(app)
        client.__enter__()
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.__exit__(None, None, None)


def fetch(client: TestClient, symbol: str = "AAPL") -> list[int]:
    res = client.get("/api/bars", params={"symbol": symbol, "interval": "1d", "limit": 100})
    assert res.status_code == 200, res.text
    times: list[int] = res.json()["t"]
    return times


def archive_of(client: TestClient) -> dict[str, Any]:
    res = client.get("/api/server/archive")
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def test_enabling_the_archive_seeds_it_at_startup(start: Callable[..., TestClient]) -> None:
    client = start()
    fetch(client)
    off = archive_of(client)
    assert off == {
        "enabled": False,
        "rows": 0,
        "maxRows": 20_000_000,
        "full": False,
        "series": [],
        "copying": False,
    }
    client = start(archive_enabled=True)
    on = archive_of(client)
    assert on["enabled"] and on["rows"] > 0
    (series,) = on["series"]
    assert (series["source"], series["symbol"], series["interval"]) == ("fakeone", "AAPL", "1d")
    # Disabled again: the rows stay and can still be seen.
    assert archive_of(start())["rows"] == on["rows"]


def put_archive(client: TestClient, **body: Any) -> dict[str, Any]:
    res = client.put("/api/server/archive", json=body)
    assert res.status_code == 200, res.text
    view: dict[str, Any] = res.json()
    return view


def copied(client: TestClient) -> dict[str, Any]:
    """The archive once the copy of the cached bars has ended."""
    for _ in range(200):
        view = archive_of(client)
        if not view["copying"]:
            return view
        time.sleep(0.02)
    raise AssertionError("still copying")


def test_switching_on_in_the_app_needs_no_restart(start: Callable[..., TestClient]) -> None:
    client = start()
    fetch(client)
    assert put_archive(client, enabled=True)["enabled"]
    seeded = copied(client)
    assert [r["symbol"] for r in seeded["series"]] == ["AAPL"]
    fetch(client, "MSFT")  # new fetches are archived too
    assert [r["symbol"] for r in archive_of(client)["series"]] == ["AAPL", "MSFT"]
    # Off: nothing new is stored, the rows stay.
    rows = archive_of(client)["rows"]
    assert not put_archive(client, enabled=False)["enabled"]
    fetch(client, "TSLA")
    assert archive_of(client)["rows"] == rows


def test_the_app_setting_outlives_restarts_and_wins_over_the_environment(
    start: Callable[..., TestClient],
) -> None:
    put_archive(start(), enabled=True, maxRows=5_000_000)
    view = archive_of(start(archive_enabled=False))
    assert (view["enabled"], view["maxRows"]) == (True, 5_000_000)
    put_archive(start(), enabled=False)
    view = archive_of(start(archive_enabled=True))
    assert (view["enabled"], view["maxRows"]) == (False, 5_000_000)


def test_the_limit_applies_at_once(start: Callable[..., TestClient]) -> None:
    client = start(archive_enabled=True)
    assert put_archive(client, maxRows=10)["maxRows"] == 10
    fetch(client)
    view = archive_of(client)
    assert (view["rows"], view["full"]) == (10, True)
    assert client.put("/api/server/archive", json={"maxRows": 0}).status_code == 422


def test_each_provider_files_under_its_own_source(start: Callable[..., TestClient]) -> None:
    client = start(archive_enabled=True)
    fetch(client)
    assert client.post("/api/providers/active", json={"id": "faketwo"}).status_code == 200
    fetch(client, "MSFT")
    series = archive_of(client)["series"]
    assert [(r["source"], r["symbol"]) for r in series] == [
        ("fakeone", "AAPL"),
        ("faketwo", "MSFT"),
    ]


def test_archived_history_returns_after_a_cache_clear(
    start: Callable[..., TestClient], monkeypatch: pytest.MonkeyPatch
) -> None:
    client = start(archive_enabled=True)
    before = fetch(client)
    inner = client.app.state.provider.inner  # type: ignore[attr-defined]
    history = inner.history

    def newest_only(*args: Any, **kwargs: Any) -> pd.DataFrame:
        """An upstream that no longer reaches the older bars."""
        found: pd.DataFrame = history(*args, **kwargs)
        return found[found["ts"] >= before[-10]].reset_index(drop=True)

    monkeypatch.setattr(inner, "history", newest_only)
    assert client.post("/api/server/cache/clear").status_code == 200
    assert fetch(client) == before


def test_admin_delete(start: Callable[..., TestClient]) -> None:
    client = start(archive_enabled=True)
    fetch(client)
    fetch(client, "MSFT")
    rows = archive_of(client)["rows"]
    path = "/api/server/archive"
    # A misspelt or empty filter must not widen the delete.
    assert client.delete(path, params={"sym": "AAPL"}).status_code == 422
    assert client.delete(path, params={"symbol": ""}).status_code == 422
    assert archive_of(client)["rows"] == rows
    res = client.delete(path, params={"source": "fakeone", "symbol": "aapl", "interval": "1d"})
    assert res.status_code == 200
    one = res.json()["deleted"]
    assert 0 < one < rows
    assert [r["symbol"] for r in archive_of(client)["series"]] == ["MSFT"]
    assert client.delete(path).json() == {"deleted": rows - one}
    assert archive_of(client)["rows"] == 0


def test_routes_need_a_signed_in_admin(start: Callable[..., TestClient]) -> None:
    client = start(auth_password="sesame")
    assert client.get("/api/server/archive").status_code == 401
    assert client.delete("/api/server/archive").status_code == 401
    assert client.put("/api/server/archive", json={"enabled": True}).status_code == 401
    assert client.post("/api/auth/login", json={"password": "sesame"}).status_code == 204
    assert client.get("/api/server/archive").status_code == 200
    assert client.delete("/api/server/archive").json() == {"deleted": 0}


# ------------------------------------------------------------ near-1 ratios


def _stored(df: pd.DataFrame) -> list[Bar]:
    return [
        Bar(symbol="AAPL", interval="5m", prepost=False, **row) for row in df.to_dict("records")
    ]


def flat(adj: list[float], close: float = 100.0) -> pd.DataFrame:
    rows = [(i, close, close, close, close, a, 1000.0) for i, a in enumerate(adj)]
    return pd.DataFrame(rows, columns=BAR_COLUMNS)


@pytest.mark.parametrize(
    "fresh",
    [
        flat([100.0, 100.01]),  # one slightly revised bar
        flat([100.005, 100.005]),  # both, by less than the ratio tolerance
        flat([100.0, 100.015]),  # one revised past it, one untouched
    ],
)
def test_slight_revisions_are_not_a_rescale(fresh: pd.DataFrame) -> None:
    assert isinstance(classify_closed(_stored(flat([100.0, 100.0])), fresh), Mixed)


@pytest.mark.parametrize(
    ("fresh", "rc", "ra"),
    [
        (flat([99.0, 99.0]), 1.0, 0.99),  # dividend re-adjustment
        (flat([50.0, 50.0], close=50.0), 0.5, 0.5),  # split
    ],
)
def test_real_adjustments_are_still_uniform(fresh: pd.DataFrame, rc: float, ra: float) -> None:
    got = classify_closed(_stored(flat([100.0, 100.0])), fresh)
    assert isinstance(got, Uniform)
    assert (got.rc, got.ra) == pytest.approx((rc, ra))


def test_slightly_revised_bar_leaves_older_history(engine: Engine) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    svc = service(engine, provider, make_store(engine))
    read(svc)
    revised = bars.copy()
    revised.loc[len(bars) - 2, "adj_close"] *= 1.00008
    provider.frames[("AAPL", "5m")] = revised
    got = read(svc, now=LATER)
    assert got["adj_close"].iat[0] == bars["adj_close"].iat[0]
    assert archived(engine)["adj_close"].iat[0] == bars["adj_close"].iat[0]


# ------------------------------------------------- restored series, symbol gone


@pytest.mark.parametrize("lookup", [None, lambda _: None])
@pytest.mark.parametrize("error", [SymbolNotFound("AAPL"), ProviderUnsupported("intraday"), None])
def test_restored_series_of_a_gone_symbol_waits_long(
    engine: Engine, error: ProviderError | None, lookup: Any
) -> None:
    one = resolve_interval("1m")  # fetched in chunks
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "1m"): bars})
    store = make_store(engine)
    read(service(engine, provider, store), one)
    wipe_cache(engine)
    del provider.frames[("AAPL", "1m")]  # empty answers unless `error`
    provider.error = error
    provider.calls.clear()
    svc = service(engine, provider, store, session_lookup=lookup)
    read(svc, one, LATER)
    assert len(provider.calls) == 1
    read(svc, one, LATER + TAIL_RETRY_AFTER)
    read(svc, one, LATER + GONE - timedelta(seconds=1))
    # A restart remembers the pause.
    svc = service(engine, provider, store, session_lookup=lookup)
    read(svc, one, LATER + GONE - timedelta(seconds=1))
    assert len(provider.calls) == 1
    # The retry costs one call, and pauses as long again.
    assert len(read(svc, one, LATER + GONE)) > 0
    assert len(provider.calls) == 2
    read(
        service(engine, provider, store, session_lookup=lookup),
        one,
        LATER + 2 * GONE - TAIL_RETRY_AFTER,
    )
    assert len(provider.calls) == 2


def test_gone_answer_to_a_retry_after_an_outage_waits_long(engine: Engine) -> None:
    provider = Upstream({("AAPL", "5m"): frame(STAMPS)})
    store = make_store(engine)
    read(service(engine, provider, store))
    wipe_cache(engine)
    provider.error = UpstreamUnavailable("down")
    provider.calls.clear()
    svc = service(engine, provider, store)
    read(svc, now=LATER)
    provider.error = SymbolNotFound("AAPL")
    read(svc, now=LATER + TAIL_RETRY_AFTER)
    read(svc, now=LATER + 2 * TAIL_RETRY_AFTER)
    assert len(provider.calls) == 2


# --------------------------------------------------- adjustments straddled


def straddled(df: pd.DataFrame, bars_before: int, factor: float) -> pd.DataFrame:
    """`df` with the `bars_before` oldest bars re-adjusted by `factor`."""
    out = df.copy()
    for column in ("open", "high", "low", "close", "adj_close"):
        out.loc[: bars_before - 1, column] *= factor
    out.loc[: bars_before - 1, "volume"] /= factor
    return out


@pytest.mark.parametrize("factor", [0.5, 0.995])
def test_adjustment_straddling_the_oldest_overlap_rescales_older_rows(
    engine: Engine, factor: float
) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    stats, store = CacheStats(), make_store(engine)
    read(service(engine, provider, store))
    wipe_cache(engine)
    # Adjusted upstream with the ex-date two bars into the new window.
    adjusted = straddled(bars, 32, factor)
    provider.frames[("AAPL", "5m")] = adjusted.iloc[30:].reset_index(drop=True)
    got = read(service(engine, provider, store, stats=stats), now=LATER)
    same(got, adjusted)
    same(archived(engine), adjusted.iloc[:-1])
    assert stats.counter("bars.archive_rescaled") == 1


def test_material_disagreement_restores_nothing(engine: Engine) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars})
    stats, store = CacheStats(), make_store(engine)
    read(service(engine, provider, store))
    # Only the oldest overlapping bar is on the other side of the split.
    split = straddled(bars, 31, 0.5)
    window = split.iloc[30:].reset_index(drop=True)
    provider.frames[("AAPL", "5m")] = window
    for attempt in (1, 2):  # the evidence stays: refused again next time
        wipe_cache(engine)
        same(read(service(engine, provider, store, stats=stats), now=LATER), window)
        assert stats.counter("bars.archive_not_restored") == attempt
    same(archived(engine), bars.iloc[:-1])


# ------------------------------------------------- delayed feeds, tail writes


def test_newest_intraday_bar_waits_for_a_newer_one(engine: Engine) -> None:
    bars = frame(STAMPS)
    partial = bars.iloc[:-1].reset_index(drop=True)
    partial.loc[len(partial) - 1, ["close", "adj_close"]] -= 0.5
    provider = Upstream({("AAPL", "5m"): partial})
    svc = service(engine, provider, make_store(engine))
    # A delayed feed: the newest bar is older than an interval, yet still forming.
    read(svc, now=STAMPS[-2] + timedelta(minutes=15))
    same(archived(engine), bars.iloc[:-2])
    provider.frames[("AAPL", "5m")] = bars
    read(svc, now=STAMPS[-2] + timedelta(minutes=30))
    same(archived(engine), bars.iloc[:-1])


def test_seeding_skips_the_newest_intraday_bar(engine: Engine) -> None:
    bars = frame(STAMPS)
    read(service(engine, Upstream({("AAPL", "5m"): bars}), make_store(engine, enabled=False)))
    seeder = make_store(engine).for_source("one")
    assert seeder is not None
    seeder.seed()
    same(archived(engine), bars.iloc[:-1])


def test_tail_refresh_mirrors_from_the_overlap_on(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    bars = frame(STAMPS)
    provider = Upstream({("AAPL", "5m"): bars.iloc[:-2].reset_index(drop=True)})
    svc = service(engine, provider, make_store(engine))
    read(svc, now=STAMPS[-3] + timedelta(minutes=5))
    written: list[int] = []
    original = archive_module.upsert_records

    def spy(s: Session, model: Any, key: Any, records: list[dict[str, Any]]) -> None:
        written.extend(r["ts"] for r in records)
        original(s, model, key, records)

    monkeypatch.setattr(archive_module, "upsert_records", spy)
    revised = bars.copy()
    revised.loc[len(bars) - 4, "high"] += 5  # inside the compared overlap
    provider.frames[("AAPL", "5m")] = revised
    read(svc, now=LATER)
    # The three newest cached bars on, without the newest of the response.
    assert written == bars["ts"].tolist()[-5:-1]
    same(archived(engine), revised.iloc[:-1])
