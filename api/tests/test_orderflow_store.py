"""Saved minutes: the space limit (checked before a write), age, "off", partial versus complete,
the recorder's completeness, the migration, and that backups leave the table out."""

import sqlite3
from datetime import date, datetime
from datetime import time as clock_time
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine

import tickerglass_api.db as db_module
from tickerglass_api.backups.snapshot import make_snapshot
from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.services.holidays import US_TZ, is_early_close, is_trading_day
from tickerglass_api.services.orderflow.config import (
    DEFAULT_MAX_BYTES,
    load_config,
    save_config,
)
from tickerglass_api.services.orderflow.history import (
    assemble,
    bar_times,
    parse_interval,
    trade_minutes,
)
from tickerglass_api.services.orderflow.recorder import (
    Minute,
    Recorder,
    pack_levels,
    unpack_levels,
)
from tickerglass_api.services.orderflow.store import FlowStore, row_size
from tickerglass_api.services.orderflow.types import Trade
from tickerglass_api.services.orderflow.venues.base import Recent

KEY = ("crypto", "BTC-USD", "kraken")
#: A minute without price levels on SQLite.
ROW = row_size("sqlite", 0)


@pytest.fixture
def engine(tmp_path: Path) -> Any:
    url = f"sqlite:///{tmp_path}/flow.db"
    run_migrations(url)
    engine = make_engine(url)
    yield engine
    engine.dispose()


def minute(at: int, buy: float = 1, complete: bool = True) -> Minute:
    return Minute(at, buy=buy, sell=0, trades=1, step=1, levels={}, rate=1, complete=complete)


def saved(store: FlowStore) -> list[int]:
    return sorted(store.read(KEY, 0, 10**10))


def test_roundtrip_and_partial_never_replaces_complete(engine: Engine) -> None:
    store = FlowStore(engine)
    full = minute(60)
    full.levels = {100: [1.0, 2.0]}
    store.write([(KEY, full)], 10**6)
    store.write([(KEY, minute(60, buy=9, complete=False))], 10**6)
    held = store.read(KEY, 0, 120)[60]
    assert (held.buy, held.complete, held.levels, held.rate) == (1, True, {100: [1.0, 2.0]}, 1)
    assert unpack_levels(pack_levels({-1: [0.5, 0]})) == {-1: [0.5, 0]}
    assert store.used() == row_size("sqlite", len(pack_levels(full.levels)))
    assert store.oldest(KEY) == 60


def test_the_limit_holds_and_oldest_go_first(engine: Engine) -> None:
    store = FlowStore(engine)
    limit = ROW * 5
    for i in range(12):
        store.write([(KEY, minute(i * 60))], limit)
        assert store.used() <= limit
    assert saved(store)[-1] == 660 and len(saved(store)) <= 5
    # One write bigger than the limit keeps its newest.
    store.write([(KEY, minute(1000 * 60 + i * 60)) for i in range(20)], limit)
    assert saved(store) == [(1000 + i) * 60 for i in range(15, 20)]
    store.prune(ROW * 2, None, 10**9)
    assert len(saved(store)) == 2 and store.used() == ROW * 2


def test_retention_off_and_delete(engine: Engine) -> None:
    store = FlowStore(engine)
    now = 40 * 86400
    store.write([(KEY, minute(60)), (KEY, minute(now - 60))], 10**6)
    store.prune(10**6, 30, now)
    assert saved(store) == [now - 60]
    store.write([(KEY, minute(now))], 0)  # off: nothing is saved
    store.prune(0, None, now)
    assert saved(store) == [now - 60]
    (usage,) = store.usage()
    assert (usage.symbol, usage.minutes, usage.bytes) == ("BTC-USD", 1, ROW)
    store.delete_all()
    assert saved(store) == [] and store.used() == 0


def test_config_defaults_and_bad_values(engine: Engine) -> None:
    config = load_config(engine)
    assert config.max_bytes == DEFAULT_MAX_BYTES and config.record == () and not config.off
    save_config(engine, {"venues": {"okx": False}, "maxBytes": 0, "keepDays": 7})
    config = save_config(engine, {"venues": {"bybit": False}})
    assert config.off == {"okx", "bybit"} and config.max_bytes == 0 and config.keep_days == 7
    config = save_config(engine, {"maxBytes": -1, "keepDays": "x", "record": "no"})
    assert config.max_bytes == DEFAULT_MAX_BYTES and config.keep_days is None


class Feed:
    key = KEY
    quote = "USD"
    has_trades = True

    def __init__(self) -> None:
        self.generation = 1
        self.since_ms: int | None = 0
        self.up = True

    def connected(self) -> bool:
        return self.up


def test_a_minute_is_complete_only_without_a_break() -> None:
    recorder, feed = Recorder(), Feed()
    session: Any = feed
    recorder.tick([session], {}, 61_000)
    recorder.add(session, Trade(62_000, 100, 2, 1), 1.0, 62_000)
    recorder.add(session, Trade(63_000, 100, 1, -1), 1.0, 63_000)
    assert recorder.minutes(KEY, 60, 120)[60].complete  # running, so far unbroken
    recorder.tick([session], {}, 123_000)
    done = recorder.done[KEY][60]
    assert (done.buy, done.sell, done.trades, done.complete) == (2, 1, 2, True)
    feed.generation = 2  # reconnected during the second minute
    recorder.tick([session], {}, 183_000)
    assert not recorder.done[KEY][120].complete
    recorder.tick([session], {}, 243_000)
    assert recorder.done[KEY][180].complete and recorder.done[KEY][180].trades == 0
    recorder.add(session, Trade(10_000, 100, 9, 1), 1.0, 243_000)  # far too late
    assert 0 not in recorder.done[KEY]


def test_migration_up_and_down(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path}/m.db"
    cfg = Config()
    cfg.set_main_option("script_location", str(Path(db_module.__file__).parent / "migrations"))
    cfg.set_main_option("sqlalchemy.url", url)

    def tables() -> set[str]:
        con = sqlite3.connect(tmp_path / "m.db")
        try:
            return {r[0] for r in con.execute("SELECT name FROM sqlite_master")}
        finally:
            con.close()

    command.upgrade(cfg, "head")
    assert {"flow_minutes", "ix_flow_minutes_minute"} <= tables()
    command.downgrade(cfg, "c6a2e8f4b1d7")
    assert "flow_minutes" not in tables()
    command.upgrade(cfg, "head")
    assert "flow_minutes" in tables()


@pytest.mark.parametrize("include_cache", [True, False])
def test_backups_leave_the_minutes_out(tmp_path: Path, engine: Engine, include_cache: bool) -> None:
    store = FlowStore(engine)
    store.write([(KEY, minute(60))], 10**6)
    snap = make_snapshot(
        tmp_path / "flow.db",
        tmp_path / "data",
        include_cache=include_cache,
        passphrase=None,
        app_version="0",
    )
    import gzip

    copy = tmp_path / "copy.db"
    copy.write_bytes(gzip.decompress(snap.path.read_bytes()))
    con = sqlite3.connect(copy)
    try:
        assert con.execute("SELECT count(*) FROM flow_minutes").fetchone() == (0,)
    finally:
        con.close()
    assert saved(store) == [60]  # the live database keeps them


def test_the_counted_size_covers_the_real_file_use(engine: Engine, tmp_path: Path) -> None:
    store = FlowStore(engine)
    items = []
    for i in range(1500):
        row = minute(i * 60)
        row.levels = {50_000 + n * 3: [n / 7, n / 11] for n in range((i * 13) % 40)}
        items.append((("crypto", "BTC-USD", ("kraken", "okx", "bybit")[i % 3]), row))
    for start in range(0, len(items), 60):
        store.write(items[start : start + 60], 10**9)
    con = sqlite3.connect(tmp_path / "flow.db")
    try:
        query = "SELECT sum(pgsize) FROM dbstat WHERE name IN (?, ?)"
        try:
            real = con.execute(query, ("flow_minutes", "ix_flow_minutes_minute")).fetchone()[0]
        except sqlite3.OperationalError:
            pytest.skip("this SQLite has no dbstat")
    finally:
        con.close()
    assert real <= store.used() * 1.05
    assert real >= store.used() * 0.8


def quiet(at: int, complete: bool = True) -> Minute:
    return Minute(at, rate=1, complete=complete)


def rows(tmp_path: Path) -> int:
    con = sqlite3.connect(tmp_path / "flow.db")
    try:
        return int(con.execute("SELECT count(*) FROM flow_minutes").fetchone()[0])
    finally:
        con.close()


def test_quiet_minutes_share_a_row_and_still_count_as_covered(
    engine: Engine, tmp_path: Path
) -> None:
    store = FlowStore(engine)
    for i in range(600):  # as the live recorder writes them, one at a time
        store.write([(KEY, quiet(i * 60))], 10**9)
    store.write([(KEY, quiet(i * 60)) for i in range(100, 200)], 10**9)  # again
    store.write([(KEY, quiet(36_000, complete=False))], 10**9)
    assert rows(tmp_path) == 1 and store.used() == ROW
    assert saved(store) == [i * 60 for i in range(600)]
    assert sorted(store.read(KEY, 120, 300)) == [120, 180, 240]
    assert store.totals(KEY, 0, 36_600, 1800)[1800] == (0, 0, 30)
    assert [(u.minutes, u.last) for u in store.usage()] == [(600, 599 * 60)]
    # Trades found in the first minute of a run keep the rest of it covered.
    store.write([(KEY, minute(0, buy=3))], 10**9)
    held = store.read(KEY, 0, 36_000)
    assert len(held) == 600 and held[0].buy == 3
    assert store.totals(KEY, 0, 1800, 1800) == {0: (3, 0, 30)}
    store.write([(KEY, quiet(0))], 10**9)  # never back over the trades
    assert store.read(KEY, 0, 60)[0].buy == 3


def test_a_thin_markets_old_page_makes_no_old_minutes() -> None:
    now = 1_798_700_000
    weeks_ago = (now - 21 * 86400) * 1000
    recent = Recent([Trade(weeks_ago + 1000, 1, 1, 1, "a")], weeks_ago, now * 1000)
    since = (now - 1800) // 60 * 60
    made = trade_minutes(recent, 1.0, now, since * 1000)
    assert min(made) == since and len(made) <= 31
    assert len(trade_minutes(recent, 1.0, now)) <= 1440


def test_a_source_can_be_deleted_from_disk_and_memory(engine: Engine) -> None:
    recorder = Recorder()
    other = ("databento", "AAPL", "databento")
    recorder.put_many(other, [minute(60), minute(120)])
    recorder.put(KEY, minute(60))
    recorder.forget("databento")
    assert recorder.minutes(other, 0, 1000) == {} and list(recorder.minutes(KEY, 0, 1000)) == [60]
    assert [k for k, _ in recorder.pending] == [KEY]


def stock_bar(day: date, interval: str, missing: range = range(0)) -> list[int]:
    """`partial` of the bars of a stock day saved as the recorder saves it: every minute of
    the regular session, quiet ones without a trade, except `missing` (minutes of the day)."""
    opened = int(datetime.combine(day, clock_time(9, 30), US_TZ).timestamp())
    end = 13 * 60 if is_early_close(day) else 16 * 60
    held = {}
    if is_trading_day(day):
        for of_day in range(9 * 60 + 30, end):
            at = opened + (of_day - 570) * 60
            if of_day not in missing:
                held[at] = Minute(at, buy=1 if of_day % 30 == 0 else 0, complete=True)
    held.setdefault(opened - 3600, Minute(opened - 3600, buy=5, complete=False))  # pre-market
    times = bar_times(parse_interval(interval), opened - 3600, opened + 23_400, True)
    out = assemble(
        times=times,
        held={"databento": held},
        klines=None,
        quotes={"databento": ""},
        quote="",
        rates={"databento": 1.0},
        quote_rate=1.0,
        now=opened + 10 * 86400,
        levels=False,
        step=None,
        stock=True,
    )
    return list(out["partial"])


@pytest.mark.parametrize("interval", ["1d", "4h"])
def test_stock_bars_expect_the_regular_session_only(interval: str) -> None:
    normal, early, holiday = date(2026, 12, 29), date(2026, 11, 27), date(2026, 12, 25)
    assert is_early_close(early) and not is_trading_day(holiday)
    assert not any(stock_bar(normal, interval))
    assert not any(stock_bar(early, interval))
    assert not any(stock_bar(holiday, interval))
    assert any(stock_bar(normal, interval, range(11 * 60, 11 * 60 + 5)))  # a real gap
    assert any(stock_bar(early, interval, range(12 * 60 + 55, 13 * 60)))
