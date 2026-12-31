"""The hub over fake exchanges: shared feeds, one venue dying while the others go on and coming
back, gaps, silence, currency conversion, idle closing, the record list, stock sources."""

import asyncio
import time
from collections.abc import Callable, Coroutine
from pathlib import Path
from typing import Any

import pytest
from orderflow_fake import (
    VENUES,
    FakeRest,
    VenueNet,
    bitstamp_book,
    bitstamp_trade,
    okx_book,
)
from ws_fake import until

from tickerglass_api.accounts import CurrentUser
from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.providers.stream import Backoff
from tickerglass_api.services.orderflow import session as session_module
from tickerglass_api.services.orderflow.history import FlowError, History
from tickerglass_api.services.orderflow.hub import FlowClient, FlowHub
from tickerglass_api.services.orderflow.rates import Rates
from tickerglass_api.services.orderflow.recorder import Minute
from tickerglass_api.services.orderflow.sources import FlowSource, SourceSink
from tickerglass_api.services.orderflow.types import BookSnapshot, FlowCapabilities, Trade

ADMIN = CurrentUser("a" * 32, "Admin", None, "admin", "password")
OTHER = CurrentUser("b" * 32, "Bob", None, "user", "password")
THIRD = CurrentUser("c" * 32, "Cy", None, "user", "password")
ALL = frozenset({"book", "trades", "bars"})


class World:
    def __init__(self, path: Path) -> None:
        url = f"sqlite:///{path}/flow.db"
        run_migrations(url)
        self.engine = make_engine(url)
        self.net = VenueNet()
        self.rest = FakeRest()
        self.offset = 0.0
        self.hub = FlowHub(
            self.engine,
            connect=self.net,
            send=self.rest,
            clock=self.clock,
            backoff_factory=lambda: Backoff(initial_s=0.01, max_s=0.02, jitter=0),
            tick_s=0.01,
            check_s=0.01,
        )

    def clock(self) -> float:
        return time.monotonic() + self.offset


def run(tmp_path: Path, scenario: Callable[[World], Coroutine[Any, Any, None]]) -> None:
    async def main() -> None:
        world = World(tmp_path)
        await world.hub.start()
        try:
            await scenario(world)
        finally:
            await world.hub.stop()
            world.engine.dispose()

    asyncio.run(main())


class Watcher:
    def __init__(self, hub: FlowHub, who: CurrentUser = ADMIN, symbol: str = "BTC-USD") -> None:
        self.hub, self.symbol = hub, symbol
        self.client: FlowClient = hub.register(who)
        self.seen: list[dict[str, Any]] = []
        hub.subscribe(self.client, symbol, ALL, 1, 10)

    def last(self, kind: str) -> dict[str, Any] | None:
        self.seen += self.client.drain()
        return next(
            (f for f in reversed(self.seen) if f["type"] == kind and f["symbol"] == self.symbol),
            None,
        )

    def all(self, kind: str) -> list[dict[str, Any]]:
        self.seen += self.client.drain()
        return [f for f in self.seen if f["type"] == kind and f.get("symbol") == self.symbol]

    def venues(self) -> list[str]:
        book = self.last("book")
        return [] if book is None else book["venues"]

    def state(self, venue: str) -> str:
        status = self.last("status")
        assert status is not None
        return next(v["state"] for v in status["venues"] if v["id"] == venue)


async def feed_two(world: World) -> None:
    """Bitstamp and OKX both get a book."""
    await until(lambda: world.net.up("bitstamp") and world.net.up("okx"))
    world.net.conn("bitstamp").feed(bitstamp_book([(100, 1)], [(101, 1)]))
    world.net.conn("okx").feed(okx_book([(100, 2)], [(101, 2)], seq=5))


def test_a_venue_dies_the_others_go_on_and_it_returns(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        watcher = Watcher(world.hub)
        await feed_two(world)
        world.hub.rates.set("USDT", 1.0)
        await until(lambda: watcher.venues() == ["okx", "bitstamp"])
        assert watcher.last("book")["bids"] == [[100, 3, 3, 1]]  # type: ignore[index]
        await until(lambda: watcher.state("okx") == "live")

        world.net.refuse["okx"] = OSError("down")
        world.net.conn("okx").drop()
        await until(lambda: watcher.venues() == ["bitstamp"])
        assert watcher.last("book")["bids"] == [[100, 1, 1, 1]]  # type: ignore[index]
        await until(lambda: watcher.state("okx") in ("stale", "unavailable"))
        assert watcher.state("bitstamp") == "live"

        del world.net.refuse["okx"]
        await until(lambda: world.net.up("okx", 2), 5)
        world.net.conn("okx").feed(okx_book([(100, 7)], [(101, 2)], seq=50))
        await until(lambda: watcher.venues() == ["okx", "bitstamp"], 5)
        assert watcher.last("book")["bids"] == [[100, 8, 3, 1]]  # type: ignore[index]

    run(tmp_path, scenario)


def test_gap_drops_the_book_and_resyncs(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        world.hub.rates.set("USDT", 1.0)
        watcher = Watcher(world.hub)
        await feed_two(world)
        await until(lambda: watcher.venues() == ["okx", "bitstamp"])
        world.net.conn("okx").feed(okx_book([(100, 9)], [], seq=9, prev=7, action="update"))
        await until(lambda: watcher.venues() == ["bitstamp"])
        await until(lambda: world.net.up("okx", 2))
        world.net.conn("okx").feed(okx_book([(100, 4)], [(101, 1)], seq=20))
        await until(lambda: watcher.venues() == ["okx", "bitstamp"])

    run(tmp_path, scenario)


def test_ten_silent_seconds_are_stale(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        watcher = Watcher(world.hub)
        await feed_two(world)
        await until(lambda: "bitstamp" in watcher.venues())
        world.offset += 11
        await until(lambda: watcher.venues() == [])
        await until(lambda: watcher.state("bitstamp") == "stale")
        await until(lambda: world.net.up("bitstamp", 2))

    run(tmp_path, scenario)


def test_blocked_venue_is_unavailable_and_a_missing_rate_excludes(tmp_path: Path) -> None:
    class Refused(Exception):
        class response:
            status_code = 451

    async def scenario(world: World) -> None:
        world.rest.down.add("api.kraken.com")  # no market list and no rates
        world.net.refuse["bybit"] = Refused()
        world.rest.unlisted.add(("okx", "BTC", "USD"))
        watcher = Watcher(world.hub)
        await feed_two(world)
        await until(lambda: watcher.venues() == ["bitstamp"])  # OKX is in USDT: no rate
        await until(lambda: watcher.state("bybit") == "unavailable")
        await until(lambda: watcher.state("kraken") == "unavailable")
        status = watcher.last("status")
        assert status is not None
        by_id = {v["id"]: v for v in status["venues"]}
        assert "region" in by_id["bybit"]["reason"]

    run(tmp_path, scenario)


def test_conversion_trades_and_shared_connections(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        world.rest.rate = 0.5
        usd = Watcher(world.hub)
        usdt = Watcher(world.hub, symbol="BTC-USDT")
        await until(lambda: world.net.up("okx") and world.net.up("bitstamp"))
        await until(lambda: world.hub.rates.usd("USDT") == 0.5)
        # OKX lists BTC-USD here too, so it serves each spelling with its own pair; Binance has
        # only BTC-USDT, which both share.
        await until(lambda: world.net.up("binance"))
        assert len(world.net.conns["binance"]) == 1
        assert len(world.net.conns["bitstamp"]) == 2
        binance = world.net.conn("binance")
        binance.feed({"e": "depthUpdate", "U": 90, "u": 101, "b": [["99", "3"]], "a": []})
        await until(lambda: "binance" in usd.venues() and "binance" in usdt.venues())
        assert usd.last("book")["best"]["bid"]["price"] == pytest.approx(49.5)  # type: ignore[index]
        assert usdt.last("book")["best"]["bid"]["price"] == pytest.approx(99)  # type: ignore[index]
        status = usd.last("status")
        assert status is not None
        row = next(v for v in status["venues"] if v["id"] == "binance")
        assert row["pair"] == "BTC/USDT" and row["converted"]

        ms = int(time.time() * 1000) + 1500
        binance.feed({"e": "aggTrade", "a": 1, "p": "100", "q": "2", "T": ms, "m": True})
        await until(lambda: any(f["trades"] for f in usd.all("trades")))
        rows = [r for f in usd.all("trades") for r in f["trades"]]
        assert rows == [[ms, 50.0, 2.0, -1, "binance"]]
        await until(lambda: (usd.last("bars") or {}).get("sell", {}).get("binance") == 2.0, 5)

    run(tmp_path, scenario)


def test_feeds_close_after_the_last_viewer_and_recorded_ones_stay(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        watcher = Watcher(world.hub)
        await until(lambda: world.net.up("bitstamp"))
        world.hub.unsubscribe(watcher.client, "BTC-USD")
        await asyncio.sleep(0.05)
        assert world.hub.sessions  # lingering
        world.offset += 11
        await until(lambda: not world.hub.sessions and not world.hub.states)
        assert world.net.conn("bitstamp").closed

        await world.hub.update_config({"record": ["BTC-USD"], "venues": {"okx": False}})
        await until(lambda: world.net.up("bitstamp", 2))
        world.offset += 30
        await asyncio.sleep(0.1)
        assert "BTC-USD" in world.hub.states
        assert not any(v == "okx" for _, _, v in world.hub.sessions)
        await until(lambda: world.net.up("bitstamp", 3), 5)  # silent for 30 s: reconnected
        conn = world.net.conn("bitstamp")
        ms = int(time.time() * 1000) + 1500
        conn.feed(bitstamp_trade(1, 100, 2, 1, ms), bitstamp_trade(1, 100, 2, 1, ms))
        conn.feed(bitstamp_book([(100, 1)], [(101, 1)]))
        key = ("crypto", "BTC-USD", "bitstamp")
        minute = ms // 60_000 * 60
        await until(lambda: minute in world.hub.recorder.minutes(key, minute, minute + 60))
        held = world.hub.recorder.minutes(key, minute, minute + 60)[minute]
        assert (held.buy, held.sell, held.trades) == (2, 0, 1)  # the repeat is dropped

    run(tmp_path, scenario)


def test_symbol_limits_and_bounded_queues(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        client = world.hub.register(ADMIN)
        for i in range(5):
            world.hub.subscribe(client, f"C{i}-USD", ALL, None, 5)
        errors = [f for f in client.drain() if f["type"] == "error"]
        assert [e["code"] for e in errors] == ["too_many_symbols"]
        others = [world.hub.register(OTHER), world.hub.register(THIRD)]
        for i, other in enumerate(others):
            for j in range(4):
                world.hub.subscribe(other, f"D{i}{j}-USD", ALL, None, 5)
        codes = [f["code"] for c in others for f in c.drain() if f["type"] == "error"]
        assert codes == ["too_many_active"] * 2
        assert len(world.hub.states) == 10
        world.hub.unsubscribe(client, "C0-USD")  # a lingering symbol makes room
        world.hub.unsubscribe(others[1], "D10-USD")
        world.hub.subscribe(others[1], "NEW-USD", ALL, None, 5)
        assert "NEW-USD" in world.hub.states and len(world.hub.states) == 10
        assert "C0-USD" not in world.hub.states
        client.trades("X", [[i] for i in range(2000)])
        frame = next(f for f in client.drain() if f["type"] == "trades")
        assert len(frame["trades"]) == 500 and frame["trades"][-1] == [1999]

    run(tmp_path, scenario)


def test_kick_reaches_only_that_user(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        a, b = world.hub.register(ADMIN), world.hub.register(OTHER)
        world.hub.kick(OTHER.id)
        assert b.kicked and not a.kicked

    run(tmp_path, scenario)


class FakeSource(FlowSource):
    id = "databento"
    name = "Fake"
    owner_id = ADMIN.id

    def __init__(self, trades: bool = True) -> None:
        self.capabilities = FlowCapabilities(depth=True, trades=trades)
        self.streams: list[str] = []
        self.fail = False

    def supports(self, symbol: str) -> bool:
        return symbol.isalpha()

    async def stream(self, symbol: str, sink: SourceSink) -> None:
        self.streams.append(symbol)
        sink.book(BookSnapshot([(10, 1)], [(11, 2)]))
        sink.trades([Trade(int(time.time() * 1000) + 1500, 11, 3, 1, "1")])
        while not self.fail:  # noqa: ASYNC110
            await asyncio.sleep(0.01)
            sink.heartbeat()
        self.fail = False
        raise ConnectionError("secret-key-123")


def test_stock_source_seam_and_who_sees_it(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        nothing = Watcher(world.hub, symbol="AAPL")
        assert nothing.last("status")["reason"] == "no_source"  # type: ignore[index]
        assert Watcher(world.hub, symbol="LOCAL:X").last("status")["reason"] == "unsupported"  # type: ignore[index]

        source = FakeSource()
        world.hub.sources.active = source
        await world.hub.refresh_sources()
        await until(lambda: nothing.venues() == ["databento"])
        assert nothing.last("status")["kind"] == "stock"  # type: ignore[index]
        other = Watcher(world.hub, OTHER, "AAPL")
        assert other.last("status")["reason"] == "not_shared"  # type: ignore[index]
        assert other.last("book") is None and other.last("trades") is None

        source.fail = True
        await until(lambda: len(source.streams) == 2)
        await until(lambda: nothing.venues() == ["databento"])

        source.shared = True
        await world.hub.refresh_sources()
        await until(lambda: other.venues() == ["databento"])
        source.shared = False
        other.seen.clear()
        await world.hub.refresh_sources()
        assert other.last("status")["reason"] == "not_shared"  # type: ignore[index]

    run(tmp_path, scenario)


def test_trades_of_a_venue_that_dies_stay_in_the_minute(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        if time.time() % 60 > 50:  # keep the whole scenario inside one minute
            await asyncio.sleep(61 - time.time() % 60)
        world.rest.rate = 0.5
        watcher = Watcher(world.hub)
        await until(lambda: world.net.up("bitstamp"))
        conn = world.net.conn("bitstamp")
        ms = int(time.time() * 1000) + 1500
        minute = ms // 60_000 * 60
        conn.feed(bitstamp_book([(100, 1)], [(101, 1)]), bitstamp_trade(1, 100, 2, 1, ms))
        await until(lambda: (watcher.last("bars") or {}).get("buy", {}).get("bitstamp") == 2)

        world.net.refuse["bitstamp"] = OSError("down")
        conn.drop()
        await until(lambda: "bitstamp" not in watcher.venues())
        watcher.seen.clear()
        await until(lambda: watcher.last("bars") is not None)
        frame = watcher.last("bars")
        assert frame is not None and frame["t"] == minute
        assert frame["buy"]["bitstamp"] == 2 and frame["levels"] == [[100, 2, 0]]

        body = await History(world.hub).bars(ADMIN, "BTC-USD", "1m", minute, minute, levels=True)
        assert (body["t"], body["buy"], body["partial"]) == ([minute], [2], [1])
        assert body["coverage"][0] & 1 << body["venues"].index("bitstamp")
        assert body["levels"]["rows"] == [[[100, 2, 0]]]

        key = ("crypto", "BTC-USD", "bitstamp")
        world.hub.unsubscribe(watcher.client, "BTC-USD")
        world.offset += 11
        await until(lambda: not world.hub.sessions)
        world.hub.flush()
        await until(lambda: minute in world.hub.store.read(key, minute, minute + 60))
        row = world.hub.store.read(key, minute, minute + 60)[minute]
        assert (row.buy, row.complete, list(row.levels.values())) == (2, False, [[2, 0]])

    run(tmp_path, scenario)


def test_past_trades_need_a_rate_only_if_it_was_never_known() -> None:
    now = [0.0]
    rates = Rates(FakeRest(), lambda: now[0])
    assert rates.past_factor("USDT", "USD") is None
    assert rates.past_factor("USDT", "USD", 0.99) == 0.99
    rates.set("USDT", 0.98)
    now[0] = 1000  # stale for the book, still known for what has traded
    assert rates.factor("USDT", "USD") is None
    assert rates.past_factor("USDT", "USD") == 0.98


def test_every_exchange_off_is_still_crypto(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        await world.hub.update_config({"venues": dict.fromkeys(VENUES, False)})
        watcher = Watcher(world.hub)
        await until(lambda: watcher.last("status") is not None)
        await asyncio.sleep(0.1)
        status = watcher.last("status")
        assert status is not None and status["kind"] == "crypto" and "reason" not in status
        assert [v["state"] for v in status["venues"]] == ["off"] * 6

    run(tmp_path, scenario)


def test_unread_market_lists_are_not_an_unknown_pair(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        world.rest.down |= {
            "data-api.binance.vision",
            "api.coinbase.com",
            "api.kraken.com",
            "www.okx.com",
            "api.bybit.com",
            "www.bitstamp.net",
        }
        watcher = Watcher(world.hub)
        await until(lambda: watcher.state("bitstamp") == "unavailable")
        status = watcher.last("status")
        assert status is not None and status["kind"] == "crypto"
        history = History(world.hub)
        now = int(time.time())
        with pytest.raises(FlowError) as failed:
            await history.bars(ADMIN, "BTC-USD", "1m", now - 600, now)
        assert (failed.value.status, failed.value.code) == (503, "temporarily_unavailable")

        minute = now // 60 * 60 - 300
        saved = Minute(minute, buy=4, sell=1, trades=2, step=1, complete=True)
        world.hub.store.write([(("crypto", "BTC-USD", "bitstamp"), saved)], 10**9)
        body = await history.bars(ADMIN, "BTC-USD", "1m", now - 600, now)
        assert (body["venues"], body["t"], body["buy"]) == (["bitstamp"], [minute], [4])

    run(tmp_path, scenario)


def test_a_pair_no_exchange_lists_is_unsupported(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        watcher = Watcher(world.hub, symbol="ZZZ-QQQ")
        await until(lambda: (watcher.last("status") or {}).get("reason") == "unsupported")
        with pytest.raises(FlowError) as failed:
            await History(world.hub).bars(ADMIN, "ZZZ-QQQ", "1m", 0, 60)
        assert (failed.value.status, failed.value.code) == (404, "no_source")

    run(tmp_path, scenario)


def test_a_moving_rate_shifts_rows_but_not_the_running_total(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        if time.time() % 60 > 50:
            await asyncio.sleep(61 - time.time() % 60)
        watcher = Watcher(world.hub)
        await until(lambda: world.net.up("binance"))
        world.hub.rates.set("USDT", 1.0)
        binance = world.net.conn("binance")
        ms = int(time.time() * 1000) + 1500
        binance.feed(
            *(
                {"e": "aggTrade", "a": i, "p": str(100 + i), "q": "0.1", "T": ms, "m": i % 3 == 0}
                for i in range(1, 200)
            )
        )
        state = world.hub.states["BTC-USD"]
        await until(lambda: "binance" in world.hub.bars_frame(state)["buy"], 5)
        await asyncio.sleep(0.05)
        frames = []
        for rate in (1.0, 0.99871, 1.00137, 0.97):
            world.hub.rates.set("USDT", rate)
            frames.append(world.hub.bars_frame(state))
        assert len({(f["buy"]["binance"], f["sell"]["binance"]) for f in frames}) == 1
        for frame in frames:
            assert sum(r[1] for r in frame["levels"]) == pytest.approx(frame["buy"]["binance"])
            assert sum(r[2] for r in frame["levels"]) == pytest.approx(frame["sell"]["binance"])
        assert watcher.client.subs
        # A trade at the new rate moves the whole minute's rows; the total grows by it alone.
        before = frames[-1]["buy"]["binance"]
        binance.feed({"e": "aggTrade", "a": 500, "p": "100", "q": "0.5", "T": ms, "m": False})
        await until(lambda: world.hub.bars_frame(state)["buy"]["binance"] > before + 0.4)
        moved = world.hub.bars_frame(state)
        assert moved["buy"]["binance"] == pytest.approx(before + 0.5)
        assert moved["sell"] == frames[-1]["sell"]
        assert sum(r[1] for r in moved["levels"]) == pytest.approx(before + 0.5)
        assert min(r[0] for r in moved["levels"]) < min(r[0] for r in frames[-1]["levels"])

    run(tmp_path, scenario)


def codes(client: FlowClient) -> list[str]:
    return [f["code"] for f in client.drain() if f["type"] == "error"]


def test_one_user_cannot_take_every_symbol_or_churn_feeds(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        tabs = [world.hub.register(ADMIN) for _ in range(2)]
        for t, tab in enumerate(tabs):  # two tabs of four charts: allowed
            for i in range(4):
                world.hub.subscribe(tab, f"A{t}{i}-USD", ALL, None, 5)
        assert [c for tab in tabs for c in codes(tab)] == []
        panel = world.hub.register(ADMIN)
        world.hub.subscribe(panel, "A00-USD", ALL, None, 5)  # a symbol already on a chart
        world.hub.subscribe(panel, "ZZ-USD", ALL, None, 5)
        assert codes(panel) == ["too_many_user_symbols"]
        other = world.hub.register(OTHER)
        world.hub.subscribe(other, "B-USD", ALL, None, 5)
        assert codes(other) == []

        flipper = world.hub.register(THIRD)
        refused: list[dict[str, Any]] = []
        for i in range(30):
            world.hub.subscribe(flipper, f"F{i}-USD", ALL, None, 5)
            refused += [f for f in flipper.drain() if f["type"] == "error"]
            world.hub.unsubscribe(flipper, f"F{i}-USD")
        assert len(refused) == 14 and refused[0]["code"] == "slow_down"
        assert refused[0]["retryAfter"] == 2
        world.offset += 2  # one token back
        world.hub.subscribe(flipper, "LATER-USD", ALL, None, 5)
        assert codes(flipper) == []

        for _ in range(9):
            world.hub.register(ADMIN)
        assert not world.hub.admits(ADMIN) and world.hub.admits(OTHER)

    run(tmp_path, scenario)


def test_recorded_coins_start_even_when_every_slot_is_taken(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        for n, who in enumerate((ADMIN, OTHER, THIRD)):
            client = world.hub.register(who)
            for i in range(4):
                world.hub.subscribe(client, f"S{n}{i}-USD", ALL, None, 5)
        assert len(world.hub.states) == 10
        await world.hub.update_config({"record": ["BTC-USD", "ETH-USD"]})
        assert {"BTC-USD", "ETH-USD"} <= set(world.hub.states)
        await until(lambda: any(k[1] == "BTC-USD" for k in world.hub.sessions))

    run(tmp_path, scenario)


def test_a_slow_close_does_not_stop_the_clock(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        watcher = Watcher(world.hub)
        await feed_two(world)
        await until(lambda: len(watcher.venues()) == 2)
        leaver = Watcher(world.hub, symbol="ETH-USD")
        await until(lambda: any(k[1] == "ETH-USD" for k in world.hub.sessions))
        release = asyncio.Event()
        stuck = [s for k, s in world.hub.sessions.items() if k[1].startswith("ETH")]
        for session in stuck:
            real = session.close

            async def slow(real: Any = real) -> None:
                await release.wait()
                await real()

            session.close = slow  # type: ignore[method-assign]
        try:
            world.hub.unsubscribe(leaver.client, "ETH-USD")
            world.offset += 11
            await until(lambda: "ETH-USD" not in world.hub.states)
            before = len(watcher.all("book"))
            await until(lambda: len(watcher.all("book")) >= before + 2)
        finally:
            release.set()

    run(tmp_path, scenario)


def test_sources_detach_viewers_before_waiting_and_can_be_forgotten(tmp_path: Path) -> None:
    async def scenario(world: World) -> None:
        source = FakeSource()
        source.shared = True
        world.hub.sources.active = source
        viewer = Watcher(world.hub, OTHER, "AAPL")
        await until(lambda: viewer.venues() == ["databento"])
        second = Watcher(world.hub, OTHER, "MSFT")  # none may wait for another's close
        await until(lambda: second.venues() == ["databento"])
        session = world.hub.sessions[("databento", "AAPL", "databento")]
        release = asyncio.Event()
        real = session.close

        async def slow() -> None:
            await release.wait()
            await real()

        session.close = slow  # type: ignore[method-assign]
        source.shared = False
        viewer.client.drain()
        refreshing = asyncio.create_task(world.hub.refresh_sources())
        await asyncio.sleep(0)  # up to its first wait
        assert not {"AAPL", "MSFT"} & set(world.hub.states)
        second.client.drain()
        await asyncio.sleep(0.4)
        assert [f["type"] for f in viewer.client.drain() + second.client.drain()] == []
        release.set()
        await refreshing
        viewer.seen.clear()
        assert viewer.last("status")["reason"] == "not_shared"  # type: ignore[index]

        source.shared = True
        await world.hub.refresh_sources()
        key = ("databento", "AAPL", "databento")
        minute = int(time.time()) // 60 * 60
        await until(lambda: minute in world.hub.recorder.minutes(key, minute, minute + 60))
        old = Minute(minute - 600, buy=1, trades=1, step=1, complete=True)
        other_key = ("crypto", "BTC-USD", "kraken")
        world.hub.store.write([(key, old), (other_key, old)], 10**9)
        world.hub.recorder.put(key, old)
        session = world.hub.sessions[key]
        source.stream = never  # type: ignore[method-assign]
        await world.hub.forget_source("databento")
        assert world.hub.store.read(key, 0, minute + 60) == {}
        assert world.hub.recorder.minutes(key, 0, minute + 60) == {}
        assert not [i for i in world.hub.recorder.pending if i[0] == key]
        assert world.hub.store.read(other_key, 0, minute + 60) != {}
        assert world.hub.sessions[key] is not session  # the viewer is served afresh

    run(tmp_path, scenario)


async def never(symbol: str, sink: SourceSink) -> None:
    await asyncio.Event().wait()


def test_a_slow_login_is_not_silence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(session_module, "SILENCE_S", 0.15)
    monkeypatch.setattr(session_module, "SETUP_S", 3.0)

    class SlowLogin(FakeSource):
        async def stream(self, symbol: str, sink: SourceSink) -> None:
            self.streams.append(symbol)
            await asyncio.sleep(0.6)
            sink.book(BookSnapshot([(10, 1)], [(11, 2)]))
            while True:
                await asyncio.sleep(0.02)
                sink.heartbeat()

    async def scenario(world: World) -> None:
        source = SlowLogin()
        world.hub.sources.active = source
        watcher = Watcher(world.hub, symbol="AAPL")
        await until(lambda: watcher.venues() == ["databento"], 3)
        assert source.streams == ["AAPL"]

    run(tmp_path, scenario)
