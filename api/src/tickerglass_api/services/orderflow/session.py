"""One live feed of one book: an exchange pair (`VenueSession`) or a stock symbol of a source
(`SourceSession`). Each runs in its own tasks with its own backoff, so one failing touches no
other. A book is only `live()` while it can be trusted."""

import asyncio
import contextlib
import logging
import time
from abc import ABC, abstractmethod
from collections import deque
from collections.abc import Callable, Mapping, Sequence
from functools import partial
from typing import Any

from ...providers.base import ProviderError
from ...providers.stream import (
    Backoff,
    ConnectFactory,
    Connection,
    StreamClient,
    StreamError,
    websockets_connect,
)
from .book import Book
from .sources import FlowSource
from .types import BookSnapshot, Trade, VenueState
from .venues.base import Feed, Pair, Resync, Unavailable, Venue
from .venues.binance import BinanceFeed

log = logging.getLogger(__name__)

#: Without any message for this long a book is dropped.
SILENCE_S = 10.0
#: A source gets this long to connect, log in and subscribe before the silence rule applies.
SETUP_S = 60.0
#: A connection that lasted this long starts the backoff over.
STABLE_S = 30.0
#: Failed connects in a row after which a venue is called unreachable.
UNREACHABLE_AFTER = 5
#: Frames this large are decoded and applied off the event loop.
OFF_LOOP_BYTES = 256 * 1024
#: A refused pair is tried again after this long.
UNAVAILABLE_RETRY_S = 300.0
#: Trade ids remembered to drop repeats after a reconnect.
SEEN_IDS = 4000
#: Trades this far before the connection are history, not part of the running minutes.
SINCE_GRACE_MS = 1000

TradeSink = Callable[["Session", list[Trade]], None]


def now_ms() -> int:
    return int(time.time() * 1000)


class Session(ABC):
    def __init__(
        self,
        *,
        key: tuple[str, str, str],
        venue_id: str,
        name: str,
        quote: str,
        on_trades: TradeSink,
        backoff_factory: Callable[[], Backoff],
        clock: Callable[[], float],
    ) -> None:
        #: (source, storage symbol, venue): how its minutes are stored.
        self.key = key
        self.venue_id = venue_id
        self.name = name
        self.quote = quote
        self.has_trades = True
        self.on_trades = on_trades
        self.clock = clock
        self.backoff = backoff_factory()
        #: Bumped whenever the trade stream may have lost something.
        self.generation = 0
        #: Wall-clock ms from which trades are continuous; None while not.
        self.since_ms: int | None = None
        self.last_message = clock()
        self.had_data = False
        self.reason: str | None = None
        self.refused = False
        self.failures = 0
        self._seen: set[str] = set()
        self._seen_order: deque[str] = deque()
        self._tasks: list[asyncio.Task[None]] = []
        self.closed = False

    # -- state --------------------------------------------------------------

    @property
    @abstractmethod
    def book(self) -> Book | None: ...

    @abstractmethod
    def connected(self) -> bool:
        """A connection is up and was heard from within `SILENCE_S`."""

    def live(self) -> bool:
        return self.connected() and self.book is not None

    def state(self) -> VenueState:
        if self.live():
            return "live"
        if self.refused or self.failures >= UNREACHABLE_AFTER:
            return "unavailable"
        return "stale" if self.had_data else "connecting"

    def status_reason(self) -> str | None:
        state = self.state()
        if state == "unavailable":
            return self.reason or f"{self.name} cannot be reached"
        if state == "stale":
            return self.reason or f"{self.name} is reconnecting"
        return None

    def lost(self, reason: str | None = None) -> None:
        self.generation += 1
        self.since_ms = None
        if reason is not None:
            self.reason = reason

    def deliver(self, trades: Sequence[Trade]) -> None:
        fresh = []
        for trade in trades:
            if trade.id:
                if trade.id in self._seen:
                    continue
                self._seen.add(trade.id)
                self._seen_order.append(trade.id)
                if len(self._seen_order) > SEEN_IDS:
                    self._seen.discard(self._seen_order.popleft())
            fresh.append(trade)
        if fresh:
            self.on_trades(self, fresh)

    # -- lifecycle ----------------------------------------------------------

    def start(self) -> None:
        name = f"flow-{self.venue_id}-{self.key[1]}"
        self._tasks = [asyncio.create_task(self._run(), name=name)]

    async def close(self) -> None:
        self.closed = True
        tasks, self._tasks = self._tasks, []
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    @abstractmethod
    async def _run(self) -> None: ...


class VenueSession(Session):
    def __init__(
        self,
        venue: Venue,
        pair: Pair,
        *,
        connect: ConnectFactory,
        on_trades: TradeSink,
        backoff_factory: Callable[[], Backoff],
        clock: Callable[[], float],
        check_s: float,
    ) -> None:
        super().__init__(
            key=("crypto", pair.symbol, venue.id),
            venue_id=venue.id,
            name=venue.name,
            quote=pair.quote,
            on_trades=on_trades,
            backoff_factory=backoff_factory,
            clock=clock,
        )
        self.venue = venue
        self.pair = pair
        self._connect = connect
        self._check_s = check_s
        self._client: StreamClient | None = None
        self._feed: Feed | None = None
        self._snapshot: asyncio.Task[None] | None = None
        self._dead = False
        self._crossed = False

    @property
    def book(self) -> Book | None:
        feed = self._feed
        return feed.book if feed is not None and feed.ready and self.connected() else None

    def connected(self) -> bool:
        client = self._client
        return (
            client is not None
            and client.connected
            and not self._dead
            and self.clock() - self.last_message <= SILENCE_S
        )

    async def _run(self) -> None:
        helper = asyncio.create_task(self._watch(), name=f"flow-watch-{self.venue_id}")
        try:
            while not self.closed:
                connect = self._connect
                if connect is websockets_connect and self.venue.max_frame_bytes:
                    connect = partial(websockets_connect, max_size=self.venue.max_frame_bytes)
                client = StreamClient(
                    self.venue.url,
                    on_open=self._on_open,
                    on_message=self._on_message,
                    connect=partial(self._dial, connect),
                    decode=lambda raw: raw,
                    backoff=self.backoff,
                )
                self._client, started = client, self.clock()
                self._dead = False
                try:
                    await client.run()
                except StreamError:
                    log.warning("order flow %s: stream stopped", self.venue_id, exc_info=True)
                self._drop_feed()
                if self.refused:
                    await asyncio.sleep(UNAVAILABLE_RETRY_S)
                    self.refused = False
                    continue
                if self.clock() - started >= STABLE_S:
                    self.backoff.reset()
                await asyncio.sleep(self.backoff.next_delay())
        finally:
            helper.cancel()
            client_now, self._client = self._client, None
            self._drop_feed()
            if client_now is not None:
                await client_now.close()
            with contextlib.suppress(asyncio.CancelledError):
                await helper

    async def _dial(
        self, connect: ConnectFactory, url: str, headers: Mapping[str, str]
    ) -> Connection:
        self.generation += 1
        self.since_ms = None
        try:
            conn = await connect(url, headers)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self.failures += 1
            status = getattr(getattr(exc, "response", None), "status_code", None)
            if status in (401, 403, 451):
                self.refused = True
                self.reason = f"{self.name} refused the connection: it may block this region"
                if self._client is not None:
                    await self._client.close()
            else:
                self.reason = None
            raise
        self.failures = 0
        return conn

    def _drop_feed(self) -> None:
        if self._snapshot is not None:
            self._snapshot.cancel()
            self._snapshot = None
        self._feed = None
        self.lost()

    async def _on_open(self, client: StreamClient) -> None:
        self._drop_feed()
        self._dead = False
        self._crossed = False
        feed = self.venue.feed(self.pair)
        self._feed = feed
        self.last_message = self.clock()
        for frame in feed.subscribe_frames():
            await client.send(frame)
        self.since_ms = now_ms() + SINCE_GRACE_MS

    async def _fail(self, reason: str) -> None:
        """Take the book off at once and connect again."""
        if self._dead:
            return
        self._dead = True
        self.lost(reason)
        log.info("order flow %s %s: %s", self.venue_id, self.pair.label, reason)
        if self._client is not None:
            await self._client.close()

    async def _on_message(self, raw: Any) -> None:
        feed = self._feed
        if feed is None or self._dead:
            return
        self.last_message = self.clock()
        try:
            if len(raw) > OFF_LOOP_BYTES:
                trades = await asyncio.to_thread(self._apply, feed, raw)
            else:
                trades = self._apply(feed, raw)
        except Unavailable as exc:
            self.refused = True
            await self._fail(str(exc))
            return
        except Resync as exc:
            await self._fail(f"{self.name}: {exc}; reconnecting")
            return
        except Exception as exc:
            # A frame that cannot be read may have held a change: the book is suspect.
            log.warning("order flow %s: bad frame (%s)", self.venue_id, type(exc).__name__)
            await self._fail(f"{self.name} sent data that could not be read")
            return
        if feed.ready:
            self.had_data = True
            self.reason = None
        self.deliver(trades)
        if feed.wants_snapshot() and self._snapshot is None:
            self._snapshot = asyncio.create_task(self._fetch_snapshot(feed))

    def _apply(self, feed: Feed, raw: str | bytes) -> list[Trade]:
        message = self.venue.decode(raw)
        return [] if message is None else feed.handle(message)

    async def _fetch_snapshot(self, feed: Feed) -> None:
        delay = 0.0
        try:
            for _ in range(5):
                await asyncio.sleep(delay)
                body = await asyncio.to_thread(self.venue.depth_snapshot, self.pair)
                if feed is not self._feed or self._dead:
                    return
                if feed.apply_snapshot(body):
                    self.had_data = True
                    return
                delay += 0.5
            await self._fail(f"{self.name}: no usable depth snapshot")
        except asyncio.CancelledError:
            raise
        except (ProviderError, Resync, KeyError, TypeError, ValueError) as exc:
            log.warning("order flow %s: snapshot failed (%s)", self.venue_id, type(exc).__name__)
            await self._fail(f"{self.name}: the depth snapshot failed")

    async def _watch(self) -> None:
        pinged = self.clock()
        while True:
            await asyncio.sleep(self._check_s)
            client, feed = self._client, self._feed
            if client is None or not client.connected or feed is None or self._dead:
                continue
            now = self.clock()
            if now - self.last_message > SILENCE_S:
                await self._fail(f"{self.name} sent nothing for 10 seconds")
                continue
            crossed = feed.ready and feed.book.crossed()
            if crossed and self._crossed:
                await self._fail(f"{self.name}: the order book crossed itself")
                continue
            self._crossed = crossed
            if isinstance(feed, BinanceFeed) and feed.ready and feed.outran_snapshot():
                await self._fail(f"{self.name}: reloading the order book")
                continue
            if self.venue.ping_frame is not None and now - pinged >= self.venue.ping_s:
                pinged = now
                with contextlib.suppress(Exception):
                    await client.send(self.venue.ping_frame)


class SourceSession(Session):
    """A stock symbol of the active source."""

    def __init__(
        self,
        source: FlowSource,
        symbol: str,
        *,
        on_trades: TradeSink,
        backoff_factory: Callable[[], Backoff],
        clock: Callable[[], float],
        check_s: float,
    ) -> None:
        super().__init__(
            key=(source.id, symbol, source.id),
            venue_id=source.id,
            name=source.name,
            quote="",
            on_trades=on_trades,
            backoff_factory=backoff_factory,
            clock=clock,
        )
        self.source = source
        self.symbol = symbol
        self.has_trades = source.capabilities.trades
        self._check_s = check_s
        self._book = Book()
        self._ready = False
        self._up = False

    @property
    def book(self) -> Book | None:
        usable = self._ready and self.connected() and self.source.problem(self.symbol) is None
        return self._book if usable else None

    def state(self) -> VenueState:
        problem = self.source.problem(self.symbol)
        if problem is None:
            return super().state()
        return "unavailable" if problem[0] else "stale"

    def status_reason(self) -> str | None:
        problem = self.source.problem(self.symbol)
        return super().status_reason() if problem is None else problem[1]

    def connected(self) -> bool:
        return self._up and self.clock() - self.last_message <= SILENCE_S

    def live(self) -> bool:
        return self.book is not None

    # -- the sink the source writes to --------------------------------------

    def _alive(self) -> None:
        self.last_message = self.clock()
        if not self._up:
            self._up = True
            self.since_ms = now_ms() + SINCE_GRACE_MS

    def book_snapshot(self, snapshot: BookSnapshot) -> None:
        self._alive()
        self._book.load(snapshot.bids, snapshot.asks)
        self._ready = self.had_data = True
        self.failures, self.reason = 0, None

    def trades(self, trades: Sequence[Trade]) -> None:
        self._alive()
        if self.has_trades:
            self.deliver(trades)

    def _reset(self) -> None:
        self._up = self._ready = False
        self._book = Book()
        self.lost()

    async def _stream(self) -> None:
        session = self

        class Sink:
            def book(self, snapshot: BookSnapshot) -> None:
                session.book_snapshot(snapshot)

            def trades(self, trades: Sequence[Trade]) -> None:
                session.trades(trades)

            def heartbeat(self) -> None:
                session._alive()

        await self.source.stream(self.symbol, Sink())

    async def _run(self) -> None:
        while not self.closed:
            started = self.clock()
            self.last_message = started
            task = asyncio.create_task(self._stream())
            try:
                while not task.done() and self.clock() - self.last_message <= (
                    SILENCE_S if self._up else SETUP_S
                ):
                    await asyncio.wait({task}, timeout=self._check_s)
                if task.done() and task.exception() is not None:
                    self.failures += 1
                    kind = type(task.exception()).__name__
                    log.warning("order flow source %s: %s", self.venue_id, kind)
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                self._reset()
            if self.clock() - started >= STABLE_S:
                self.backoff.reset()
            await asyncio.sleep(self.backoff.next_delay())
