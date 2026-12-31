"""What the four connectors share: errors with a sentence for the user, the running stream
(`ConnectorSource.stream`), market hours, and the transports (swapped for fakes in tests)."""

import asyncio
import contextlib
import logging
import re
import socket
import time
from abc import abstractmethod
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from datetime import time as day_time
from typing import Any

from pydantic import BaseModel

from ...holidays import US_TZ, close_time, is_trading_day
from ..types import BookSnapshot, Trade
from . import FlowSource, SourceSink
from .net import Dial, OpenStream, TlsSend, WsConnect, dial, open_stream, tls_send, ws_connect

log = logging.getLogger(__name__)

#: US share symbols, with an optional class letter (BRK.B, BRK-B). Exchange suffixes of other
#: markets (.L, .TO, .DE) do not match.
US_SYMBOL = re.compile(r"[A-Z]{1,5}([.-][AB])?")
US_OPEN = day_time(9, 30)
#: No book this long after connecting, in market hours, is worth telling the user.
NO_DEPTH_S = 10.0
#: A gap in watching longer than this starts the no-depth wait over.
FORGET_WAIT_S = 120.0
TEST_SYMBOL = "AAPL"
#: Different symbols one user may start on a source within `NEW_SYMBOL_WINDOW_S`: the long
#: cap behind the hub's own burst limit, since vendors count over minutes.
NEW_SYMBOLS = 60
NEW_SYMBOL_WINDOW_S = 600.0


class SourceError(Exception):
    """A failure with a sentence for the user. Never carries upstream text: it may hold a key,
    a token, an account or an address. `fatal`: trying again would not help."""

    def __init__(
        self, reason: str, *, fatal: bool = False, code: str = "error", cooldown_s: float = 0.0
    ) -> None:
        super().__init__(reason)
        self.reason = reason
        self.fatal = fatal
        self.code = code
        self.cooldown_s = cooldown_s


def us_market_open(epoch: float) -> bool:
    """The regular session of NYSE and Nasdaq."""
    now = datetime.fromtimestamp(epoch, US_TZ)
    day = now.date()
    return is_trading_day(day) and US_OPEN <= now.time() < close_time(day)


def resolve(host: str) -> list[str]:
    return [str(info[4][0]) for info in socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)]


@dataclass
class Transports:
    #: HTTPS with certificate checks, redirects not followed (`providers.http.Send`).
    send: TlsSend = tls_send
    open_stream: OpenStream = open_stream
    ws_connect: WsConnect = ws_connect
    dial: Dial = dial
    resolve: Callable[[str], list[str]] = resolve
    now: Callable[[], float] = time.time
    clock: Callable[[], float] = time.monotonic
    market_open: Callable[[float], bool] = us_market_open
    tick_s: float = 1.0
    no_depth_s: float = NO_DEPTH_S
    test_timeout_s: float = 12.0


@dataclass(eq=False)
class Feed:
    """One run of one symbol's stream: what a connector writes to."""

    source: "ConnectorSource"
    symbol: str
    sink: SourceSink
    connected: bool = False
    has_book: bool = False
    last_rx: float = field(default=0.0)

    def rx(self) -> None:
        """The upstream sent something."""
        self.last_rx = self.source.t.clock()
        self.sink.heartbeat()

    def ready(self) -> None:
        """Logged in and subscribed; a book is expected."""
        self.connected = True
        self.last_rx = self.source.t.clock()
        problem = self.source._problems.get(self.symbol)
        if problem is not None and self.symbol not in self.source._no_depth:
            del self.source._problems[self.symbol]
        self.sink.heartbeat()

    def book(self, snapshot: BookSnapshot) -> None:
        self.last_rx = self.source.t.clock()
        if not (snapshot.bids or snapshot.asks):
            if self.has_book:
                self.sink.book(snapshot)
            else:
                self.sink.heartbeat()
            return
        self.has_book = True
        self.source._cleared(self.symbol)
        self.sink.book(snapshot)

    def trades(self, trades: Sequence[Trade]) -> None:
        self.last_rx = self.source.t.clock()
        self.sink.trades(trades)


class ConnectorSource(FlowSource):
    """A source built from stored settings. Subclasses implement `_read`, which runs one
    connection for one symbol until it fails."""

    description = ""
    terms = ""
    config_model: type[BaseModel]
    #: Settings whose change makes a saved login worthless.
    credential_fields: tuple[str, ...] = ()
    #: For upstreams whose heartbeats are sparse: count as alive while the last message is
    #: younger than `alive_s`, and reconnect after `lost_s`. None: only messages count.
    alive_s: float | None = None
    lost_s: float = 15.0

    def __init__(self, config: BaseModel, transports: Transports) -> None:
        self.config = config
        self.t = transports
        self._problems: dict[str, tuple[bool, str]] = {}
        self._no_depth: set[str] = set()
        #: symbol -> (waiting since, last looked at), on the clock.
        self._waiting: dict[str, tuple[float, float]] = {}
        self._cooldown_until = 0.0
        #: Symbols whose book is arriving.
        self._live: set[str] = set()
        #: user -> {symbol: when they first asked for it}
        self._asked: dict[str, dict[str, float]] = {}

    def admit(self, user_id: str, symbol: str) -> str | None:
        now = self.t.clock()
        asked = {
            s: at
            for s, at in self._asked.get(user_id, {}).items()
            if now - at < NEW_SYMBOL_WINDOW_S
        }
        self._asked[user_id] = asked
        if symbol not in asked:
            if len(asked) >= NEW_SYMBOLS:
                return "You have opened many stock symbols. Try again in a few minutes."
            asked[symbol] = now
        return None

    def supports(self, symbol: str) -> bool:
        return US_SYMBOL.fullmatch(symbol) is not None

    def problem(self, symbol: str) -> tuple[bool, str] | None:
        return self._problems.get(symbol)

    def streaming_symbol(self) -> str | None:
        """A symbol whose book is arriving right now (a test need not connect again)."""
        return next(iter(self._live), None)

    def _cleared(self, symbol: str) -> None:
        self._problems.pop(symbol, None)
        self._no_depth.discard(symbol)
        self._waiting.pop(symbol, None)
        self._live.add(symbol)

    def recovered(self) -> None:
        """A test succeeded: forget what stopped earlier streams."""
        self._problems.clear()
        self._no_depth.clear()
        self._cooldown_until = 0.0

    def _report(self, symbol: str, error: SourceError) -> None:
        self._no_depth.discard(symbol)
        self._problems[symbol] = (error.fatal, error.reason)
        if error.cooldown_s:
            self._cooldown_until = self.t.clock() + error.cooldown_s

    async def pause(self, feed: Feed, seconds: float) -> None:
        """Wait without calling the upstream, keeping the hub from restarting the stream."""
        until = self.t.clock() + seconds
        while (left := until - self.t.clock()) > 0:
            feed.sink.heartbeat()
            await asyncio.sleep(min(left, self.t.tick_s))

    async def stream(self, symbol: str, sink: SourceSink) -> None:
        problem = self._problems.get(symbol)
        if problem is not None and problem[0]:
            await asyncio.Event().wait()  # stopped for good: no upstream calls
        feed = Feed(self, symbol, sink)
        # Looked at again each tick: a successful test ends the wait early.
        while (left := self._cooldown_until - self.t.clock()) > 0:
            await self.pause(feed, min(left, self.t.tick_s))
        task = asyncio.create_task(self._read(feed))
        try:
            while not task.done():
                await asyncio.wait({task}, timeout=self.t.tick_s)
                if not task.done():
                    self._watch(feed)
            await task
        except SourceError as error:
            self._report(symbol, error)
            log.warning("order flow source %s: %s", self.id, error.code)
            if error.fatal:
                await asyncio.Event().wait()
            raise
        finally:
            self._live.discard(symbol)
            task.cancel()
            with contextlib.suppress(BaseException):
                await task

    def _watch(self, feed: Feed) -> None:
        if not feed.connected:
            return
        now = self.t.clock()
        if self.alive_s is not None:
            age = now - feed.last_rx
            if age <= self.alive_s:
                feed.sink.heartbeat()
            elif age > self.lost_s:
                raise SourceError(f"{self.name} stopped answering. Reconnecting.", code="silent")
        if feed.has_book:
            return
        since, seen = self._waiting.get(feed.symbol, (now, now))
        if now - seen > FORGET_WAIT_S or not self.t.market_open(self.t.now()):
            since = now
        self._waiting[feed.symbol] = (since, now)
        if now - since >= self.t.no_depth_s and feed.symbol not in self._problems:
            self._no_depth.add(feed.symbol)
            self._problems[feed.symbol] = (False, self.no_depth_reason())

    def no_depth_reason(self) -> str:
        return (
            f"No order book has arrived from {self.name}. Check that your account includes "
            "live Level 2 data for this symbol."
        )

    @abstractmethod
    async def _read(self, feed: Feed) -> None:
        """Connect, call `feed.ready()` once subscribed, then write until the connection ends
        (returning or raising both count as lost). `SourceError` carries the reason."""

    # -- test ---------------------------------------------------------------

    async def test(self) -> dict[str, Any]:
        """Log in and ask for the book of a liquid symbol."""
        if (symbol := self.streaming_symbol()) is not None:
            return {"ok": True, "symbol": symbol}
        symbol = TEST_SYMBOL
        got = asyncio.Event()
        waiting = dict(self._waiting)
        problems = dict(self._problems)

        class Probe:
            def book(self, snapshot: BookSnapshot) -> None:
                got.set()

            def trades(self, trades: Sequence[Trade]) -> None:
                pass

            def heartbeat(self) -> None:
                pass

        feed = Feed(self, symbol, Probe())
        read = asyncio.create_task(self._read(feed))
        wait = asyncio.create_task(got.wait())
        try:
            await asyncio.wait(
                {read, wait}, timeout=self.t.test_timeout_s, return_when=asyncio.FIRST_COMPLETED
            )
            if got.is_set():
                self.recovered()
                return {"ok": True, "symbol": symbol}
            if read.done():
                error = read.exception()
                if isinstance(error, SourceError):
                    return _failed(symbol, error.code, error.reason)
                if error is not None:
                    log.warning("order flow source %s test: %s", self.id, type(error).__name__)
                return _failed(symbol, "unreachable", f"{self.name} cannot be reached.")
            if not feed.connected:
                return _failed(symbol, "unreachable", f"{self.name} did not answer in time.")
            if not self.t.market_open(self.t.now()):
                self.recovered()
                return {
                    "ok": True,
                    "symbol": symbol,
                    "code": "market_closed",
                    "error": "Connected. The market is closed, so no order book arrived.",
                }
            return _failed(symbol, "no_depth", self.no_depth_reason())
        finally:
            for task in (read, wait):
                task.cancel()
            await asyncio.gather(read, wait, return_exceptions=True)
            self._live.discard(symbol)
            self._waiting = waiting
            if not got.is_set() and problems:
                self._problems.update(problems)


def _failed(symbol: str, code: str, reason: str) -> dict[str, Any]:
    return {"ok": False, "symbol": symbol, "code": code, "error": reason}


def number(value: Any) -> float | None:
    """A finite number >= 0 from a number or a text like "1,200", "1.5K", "2M"."""
    if isinstance(value, str):
        text = value.strip().replace(",", "")
        factor = {"K": 1e3, "M": 1e6}.get(text[-1:].upper(), 1.0)
        if factor != 1.0:
            text = text[:-1]
        try:
            value = float(text) * factor
        except ValueError:
            return None
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value) if 0 <= value < 1e15 else None


def levels(rows: Any, price: str, size: str) -> list[tuple[float, float]]:
    """(price, size) pairs of a list of objects; rows that cannot be read are left out."""
    out = []
    for row in rows if isinstance(rows, list) else []:
        if isinstance(row, dict):
            p, s = number(row.get(price)), number(row.get(size))
            if p and s:
                out.append((p, s))
    return out
