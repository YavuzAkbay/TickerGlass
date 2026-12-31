"""Who is watching what: shared feeds by exchange pair, the frames each socket gets, the record
list, and the saving of minutes. Everything here runs on the event loop; database and REST work
goes to threads."""

import asyncio
import contextlib
import logging
import math
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from functools import partial
from typing import Any

from sqlalchemy import Engine

from ...accounts import CurrentUser
from ...breadthns import is_breadth_symbol
from ...live import KICK_FRAME
from ...localns import is_local_symbol
from ...providers.crypto.base import parse_symbol
from ...providers.http import Send
from ...providers.stream import Backoff, ConnectFactory, websockets_connect
from ...statsns import is_stats_symbol
from .aggregate import VenueBook, aggregate
from .config import FlowConfig, load_config, save_config
from .markets import Markets, MarketsUnavailable, choose_pair
from .rates import Rates
from .recorder import Recorder
from .session import Session, SourceSession, VenueSession, now_ms
from .sources import SourceRegistry
from .store import FlowStore
from .types import Trade, bucket, row_price
from .venues import VENUE_IDS, make_venues
from .venues.base import Pair

log = logging.getLogger(__name__)

MAX_SYMBOLS_PER_CLIENT = 4
#: Watched symbols at once; recorded ones have their own room (`config.MAX_RECORD`).
MAX_ACTIVE_SYMBOLS = 10
#: Per user (without sign-in there is one): two tabs of four charts and the panel fit easily.
MAX_SOCKETS_PER_USER = 12
MAX_SYMBOLS_PER_USER = 8
#: Starting a symbol nobody streams opens connections: this many at once, then one every 2 s.
NEW_SYMBOL_BURST = 16
NEW_SYMBOL_PER_S = 0.5
LINGER_S = 10.0
CHANNELS = ("book", "trades", "bars")
RING = 500
MAX_CONTROL = 200
#: A venue that comes back is picked up within this long.
RECONNECT_MAX_S = 15.0
TICK_S = 0.1
BOOK_S = 0.25
BARS_S = 1.0
FLUSH_S = 5.0
PRUNE_S = 3600.0
FIRST_PRUNE_S = 60.0


def symbol_kind(symbol: str) -> str:
    """'crypto' (pair-shaped), 'stock' (any other ticker) or 'none' (nothing can serve it)."""
    if is_local_symbol(symbol) or is_breadth_symbol(symbol) or is_stats_symbol(symbol):
        return "none"
    if any(c in symbol for c in "/*+()"):
        return "crypto" if parse_symbol(symbol) else "none"
    return "crypto" if parse_symbol(symbol) else "stock"


@dataclass
class Sub:
    channels: frozenset[str]
    step: float | None
    levels: int


class FlowClient:
    """One socket's outbox. Nothing in it can grow without bound: book, bars and status keep the
    newest per symbol, trades the newest `RING` per symbol."""

    def __init__(self, who: CurrentUser) -> None:
        self.who = who
        self.subs: dict[str, Sub] = {}
        self.wake = asyncio.Event()
        self.kicked = False
        self._control: deque[dict[str, Any]] = deque(maxlen=MAX_CONTROL)
        self._trades: dict[str, deque[list[Any]]] = {}
        self._latest: dict[tuple[str, str], dict[str, Any]] = {}

    def send(self, frame: dict[str, Any]) -> None:
        self._control.append(frame)
        self.wake.set()

    def latest(self, frame: dict[str, Any]) -> None:
        self._latest[(frame["type"], frame["symbol"])] = frame
        self.wake.set()

    def trades(self, symbol: str, rows: list[list[Any]]) -> None:
        self._trades.setdefault(symbol, deque(maxlen=RING)).extend(rows)
        self.wake.set()

    def forget(self, symbol: str) -> None:
        self._trades.pop(symbol, None)
        for key in [k for k in self._latest if k[1] == symbol]:
            del self._latest[key]

    def kick(self) -> None:
        self.kicked = True
        self.wake.set()

    def drain(self) -> list[dict[str, Any]]:
        self.wake.clear()
        if self.kicked:
            return [KICK_FRAME]
        out = list(self._control)
        self._control.clear()
        for symbol, rows in self._trades.items():
            out.append({"type": "trades", "symbol": symbol, "snapshot": False, "trades": [*rows]})
        self._trades = {}
        out += self._latest.values()
        self._latest = {}
        return out


@dataclass
class SymbolState:
    symbol: str
    kind: str  # crypto | stock
    base: str = ""
    quote: str = ""
    recorded: bool = False
    viewers: set[FlowClient] = field(default_factory=set)
    idle_since: float = 0.0
    sessions: dict[str, Session] = field(default_factory=dict)
    pairs: dict[str, Pair] = field(default_factory=dict)
    #: Venues whose market list is known (listing the pair or not).
    resolved: set[str] = field(default_factory=set)
    failed: dict[str, str] = field(default_factory=dict)
    resolving: dict[str, "asyncio.Task[None]"] = field(default_factory=dict)
    ring: deque[list[Any]] = field(default_factory=lambda: deque(maxlen=RING))
    batch: deque[list[Any]] = field(default_factory=lambda: deque(maxlen=RING))
    status: dict[str, Any] | None = None
    closed: bool = False


class FlowHub:
    def __init__(
        self,
        engine: Engine,
        *,
        connect: ConnectFactory = websockets_connect,
        send: Send | None = None,
        clock: Callable[[], float] = time.monotonic,
        backoff_factory: Callable[[], Backoff] | None = None,
        tick_s: float = TICK_S,
        check_s: float = 0.5,
        linger_s: float = LINGER_S,
    ) -> None:
        self.engine = engine
        self.connect = connect
        self.clock = clock
        self.backoff_factory = backoff_factory or partial(Backoff, max_s=RECONNECT_MAX_S)
        self.tick_s = tick_s
        self.check_s = check_s
        self.linger_s = linger_s
        self.venues = make_venues(send)
        self.markets = Markets(clock)
        self.rates = Rates(send, clock)
        self.sources = SourceRegistry()
        self.recorder = Recorder()
        self.store = FlowStore(engine)
        self.config = FlowConfig()
        self.states: dict[str, SymbolState] = {}
        self.sessions: dict[tuple[str, str, str], Session] = {}
        self.clients: set[FlowClient] = set()
        self._task: asyncio.Task[None] | None = None
        self._jobs: set[asyncio.Task[Any]] = set()
        self._flushing: asyncio.Task[None] | None = None
        self._closing: set[asyncio.Task[None]] = set()
        #: user id -> (new-symbol tokens left, when counted)
        self._tokens: dict[str, tuple[float, float]] = {}
        self._loop: asyncio.AbstractEventLoop | None = None
        self._last = {"book": 0.0, "bars": 0.0, "flush": 0.0, "prune": 0.0}

    # -- lifecycle ----------------------------------------------------------

    async def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        self.config = await asyncio.to_thread(load_config, self.engine)
        now = self.clock()
        self._last = dict.fromkeys(self._last, now)
        self._last["prune"] = now - PRUNE_S + FIRST_PRUNE_S
        self._record_states()
        self._task = asyncio.create_task(self._run(), name="order-flow")

    async def stop(self) -> None:
        """Close every feed and save what is in memory; before the engine is disposed."""
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        await asyncio.gather(*(self._close_state(s) for s in list(self.states.values())))
        await asyncio.gather(*self._closing, return_exceptions=True)
        for job in list(self._jobs):
            job.cancel()
        await asyncio.gather(*self._jobs, return_exceptions=True)
        if self._flushing is not None:
            await asyncio.gather(self._flushing, return_exceptions=True)
        try:
            await asyncio.to_thread(self.store.write, self.recorder.drain(), self.config.max_bytes)
        except Exception:
            log.exception("could not save the last order flow minutes")

    def _spawn(self, coro: Any) -> "asyncio.Task[Any]":
        task: asyncio.Task[Any] = asyncio.create_task(coro)
        self._jobs.add(task)
        task.add_done_callback(self._jobs.discard)
        return task

    # -- clients ------------------------------------------------------------

    def admits(self, who: CurrentUser) -> bool:
        """Whether this user may open one more socket."""
        return sum(c.who.id == who.id for c in self.clients) < MAX_SOCKETS_PER_USER

    def register(self, who: CurrentUser) -> FlowClient:
        client = FlowClient(who)
        self.clients.add(client)
        return client

    def unregister(self, client: FlowClient) -> None:
        for symbol in list(client.subs):
            self.unsubscribe(client, symbol)
        self.clients.discard(client)

    def kick(self, user_id: str) -> None:
        for client in tuple(self.clients):
            if client.who.id == user_id:
                client.kick()

    def subscribe(
        self,
        client: FlowClient,
        symbol: str,
        channels: frozenset[str],
        step: float | None,
        levels: int,
    ) -> None:
        if symbol not in client.subs and len(client.subs) >= MAX_SYMBOLS_PER_CLIENT:
            client.send(
                error_frame(
                    "too_many_symbols",
                    f"At most {MAX_SYMBOLS_PER_CLIENT} symbols at a time",
                    symbol,
                )
            )
            return
        refused = self._over_limit(client.who, symbol)
        if refused is not None:
            client.send(refused)
            return
        client.subs[symbol] = Sub(channels, step, levels)
        client.forget(symbol)
        self._attach(client, symbol)

    def _over_limit(self, who: CurrentUser, symbol: str) -> dict[str, Any] | None:
        """The error for a subscription past the user's limits; takes a token when the symbol
        is one nobody streams."""
        kind = symbol_kind(symbol)
        if kind == "none" or symbol in self.config.record:
            return None
        if kind == "stock":
            source = self.sources.for_symbol(symbol)
            if source is None or not source.visible_to(who):
                return None  # refused with a reason by `_attach`
        mine = {
            s
            for c in self.clients
            if c.who.id == who.id
            for s in c.subs
            if s in self.states and s not in self.config.record
        }
        if symbol not in mine and len(mine) >= MAX_SYMBOLS_PER_USER:
            return error_frame(
                "too_many_user_symbols",
                f"At most {MAX_SYMBOLS_PER_USER} symbols at a time in all windows",
                symbol,
            )
        if symbol in self.states:
            return None
        now = self.clock()
        tokens, at = self._tokens.get(who.id, (float(NEW_SYMBOL_BURST), now))
        tokens = min(float(NEW_SYMBOL_BURST), tokens + (now - at) * NEW_SYMBOL_PER_S)
        if tokens < 1:
            self._tokens[who.id] = (tokens, now)
            wait = math.ceil((1 - tokens) / NEW_SYMBOL_PER_S)
            frame = error_frame("slow_down", f"Too many symbol changes; wait {wait} s", symbol)
            return {**frame, "retryAfter": wait}
        self._tokens[who.id] = (tokens - 1, now)
        return None

    def _attach(self, client: FlowClient, symbol: str) -> None:
        sub = client.subs[symbol]
        kind = symbol_kind(symbol)
        refused = None
        if kind == "none":
            refused = "unsupported"
        elif kind == "stock":
            source = self.sources.for_symbol(symbol)
            if source is None:
                refused = "no_source"
            elif not source.visible_to(client.who):
                refused = "not_shared"
            elif (why := source.admit(client.who.id, symbol)) is not None:
                self._detach(client, symbol)
                client.send(error_frame("too_many_symbols", why, symbol))
                del client.subs[symbol]
                return
        if refused is not None:
            self._detach(client, symbol)
            client.send(none_frame(symbol, refused))
            return
        state = self.states.get(symbol) or self._new_state(symbol, kind)
        if state is None:
            del client.subs[symbol]
            client.send(
                error_frame(
                    "too_many_active",
                    f"The server is already streaming {MAX_ACTIVE_SYMBOLS} symbols",
                    symbol,
                )
            )
            return
        state.viewers.add(client)
        client.send(self._status(state))
        if "trades" in sub.channels:
            client.send(
                {"type": "trades", "symbol": symbol, "snapshot": True, "trades": [*state.ring]}
            )

    def unsubscribe(self, client: FlowClient, symbol: str) -> None:
        client.subs.pop(symbol, None)
        client.forget(symbol)
        self._detach(client, symbol)

    def _detach(self, client: FlowClient, symbol: str) -> None:
        state = self.states.get(symbol)
        if state is not None and client in state.viewers:
            state.viewers.discard(client)
            if not state.viewers:
                state.idle_since = self.clock()

    async def refresh_sources(self) -> None:
        """After the active source, its sharing or its credentials changed."""
        # Everything that could still show the old data goes before the first await.
        for state in [s for s in self.states.values() if s.kind == "stock"]:
            self._drop_state(state)
        for client in self.clients:
            for symbol in client.subs:
                if symbol_kind(symbol) == "stock":
                    client.forget(symbol)
        await self._release()
        for client in list(self.clients):
            for symbol in list(client.subs):
                if symbol_kind(symbol) == "stock":
                    self._attach(client, symbol)

    async def forget_source(self, source_id: str) -> None:
        """Delete everything saved or held of one source (its owner changed, or it is gone)."""
        watching: list[tuple[FlowClient, str]] = []
        for state in [s for s in self.states.values() if source_id in s.sessions]:
            watching += [(c, state.symbol) for c in state.viewers]
            self._drop_state(state)
        for client, symbol in watching:
            client.forget(symbol)
        unused = self._take_unused()
        self.recorder.forget(source_id)
        await self._close_sessions(unused)
        self.recorder.forget(source_id)
        if self._flushing is not None:
            await asyncio.gather(self._flushing, return_exceptions=True)
        await asyncio.to_thread(self.store.delete_source, source_id)
        for client, symbol in watching:
            if client in self.clients and symbol in client.subs:
                self._attach(client, symbol)

    # -- symbols and feeds --------------------------------------------------

    def _new_state(self, symbol: str, kind: str, recorded: bool = False) -> SymbolState | None:
        recorded = recorded or symbol in self.config.record
        watched = [s for s in self.states.values() if not s.recorded]
        if not recorded and len(watched) >= MAX_ACTIVE_SYMBOLS:
            idle = [s for s in watched if not s.viewers]
            if not idle:
                return None
            self._retire([min(idle, key=lambda s: s.idle_since)])
        state = SymbolState(symbol, kind, recorded=recorded, idle_since=self.clock())
        self.states[symbol] = state
        if kind == "crypto":
            state.base, state.quote = parse_symbol(symbol)  # type: ignore[misc]
            self._resolve(state)
        else:
            source = self.sources.for_symbol(symbol)
            assert source is not None
            session = self._session(
                (source.id, symbol, source.id),
                lambda: SourceSession(
                    source,
                    symbol,
                    on_trades=self._on_trades,
                    backoff_factory=self.backoff_factory,
                    clock=self.clock,
                    check_s=self.check_s,
                ),
            )
            state.sessions[source.id] = session
        return state

    def _session(self, key: tuple[str, str, str], make: Callable[[], Session]) -> Session:
        session = self.sessions.get(key)
        if session is None:
            session = self.sessions[key] = make()
            session.start()
        return session

    def _resolve(self, state: SymbolState) -> None:
        for venue_id in VENUE_IDS:
            if not self.config.enabled(venue_id) or venue_id in state.resolved:
                continue
            task = state.resolving.get(venue_id)
            if task is None or task.done():
                state.resolving[venue_id] = self._spawn(self._resolve_venue(state, venue_id))

    async def _resolve_venue(self, state: SymbolState, venue_id: str) -> None:
        venue = self.venues[venue_id]
        try:
            pairs = await self.markets.pairs(venue)
        except MarketsUnavailable as exc:
            state.failed[venue_id] = str(exc)
            return
        if state.closed or not self.config.enabled(venue_id):
            return
        state.failed.pop(venue_id, None)
        state.resolved.add(venue_id)
        pair = choose_pair(pairs, state.base, state.quote, venue_id)
        if pair is None:
            return
        state.pairs[venue_id] = pair
        state.sessions[venue_id] = self._session(
            ("crypto", pair.symbol, venue_id),
            lambda: VenueSession(
                venue,
                pair,
                connect=self.connect,
                on_trades=self._on_trades,
                backoff_factory=self.backoff_factory,
                clock=self.clock,
                check_s=self.check_s,
            ),
        )

    def _take_unused(self) -> list[Session]:
        """Remove the feeds no symbol uses any more; the caller closes them."""
        used = {s.key for state in self.states.values() for s in state.sessions.values()}
        unused = [self.sessions.pop(k) for k in [k for k in self.sessions if k not in used]]
        for session in unused:
            self.recorder.detach(session)
        return unused

    @staticmethod
    async def _close_sessions(sessions: list[Session]) -> None:
        # Together: each socket may take seconds to close.
        await asyncio.gather(*(session.close() for session in sessions))

    async def _release(self) -> None:
        await self._close_sessions(self._take_unused())

    def _drop_state(self, state: SymbolState) -> None:
        """Stop serving a symbol, at once."""
        state.closed = True
        state.viewers.clear()
        for task in state.resolving.values():
            task.cancel()
        if self.states.get(state.symbol) is state:
            del self.states[state.symbol]

    def _retire(self, states: list[SymbolState]) -> None:
        """Drop symbols and close their feeds in the background: closing a socket takes
        seconds, and the clock that sends everyone's frames must not wait for it."""
        for state in states:
            self._drop_state(state)
        unused = self._take_unused()
        if unused:
            task = asyncio.create_task(self._close_sessions(unused))
            self._closing.add(task)
            task.add_done_callback(self._closing.discard)

    async def _close_state(self, state: SymbolState) -> None:
        self._drop_state(state)
        await self._release()

    def _record_states(self) -> None:
        for symbol, state in self.states.items():
            state.recorded = symbol in self.config.record
        for symbol in self.config.record:
            if symbol not in self.states and symbol_kind(symbol) == "crypto":
                self._new_state(symbol, "crypto", recorded=True)

    # -- settings -----------------------------------------------------------

    async def update_config(self, changes: dict[str, Any]) -> FlowConfig:
        self.config = await asyncio.to_thread(save_config, self.engine, changes)
        for state in self.states.values():
            if state.kind != "crypto":
                continue
            for venue_id in VENUE_IDS:
                if not self.config.enabled(venue_id):
                    state.sessions.pop(venue_id, None)
                    state.pairs.pop(venue_id, None)
                    state.resolved.discard(venue_id)
            self._resolve(state)
        self._record_states()
        await self._release()
        await asyncio.to_thread(
            self.store.prune, self.config.max_bytes, self.config.keep_days, int(time.time())
        )
        return self.config

    async def delete_history(self) -> None:
        if self._flushing is not None:
            await asyncio.gather(self._flushing, return_exceptions=True)
        self.recorder.clear()
        await asyncio.to_thread(self.store.delete_all)

    # -- data in ------------------------------------------------------------

    def _on_trades(self, session: Session, trades: list[Trade]) -> None:
        now = now_ms()
        rate = self.rates.usd(session.quote) if session.quote else 1.0
        for trade in trades:
            self.recorder.add(session, trade, rate, now)
        since = session.since_ms or now
        for state in self.states.values():
            if state.sessions.get(session.venue_id) is not session:
                continue
            factor = self._factor(state, session)
            if factor is None:
                continue
            rows: list[list[Any]] = [
                [t.time_ms, round(t.price * factor, 10), t.size, t.side, session.venue_id]
                for t in trades
            ]
            state.ring.extend(rows)
            state.batch.extend(r for r in rows if r[0] >= since - 2000)

    def _factor(self, state: SymbolState, session: Session) -> float | None:
        if state.kind != "crypto":
            return 1.0
        return self.rates.factor(session.quote, state.quote)

    # -- frames out ---------------------------------------------------------

    def _status(self, state: SymbolState) -> dict[str, Any]:
        venues: list[dict[str, Any]] = []
        source = None
        capabilities = {"depth": True, "trades": True}
        if state.kind == "stock":
            for session in state.sessions.values():
                assert isinstance(session, SourceSession)
                source = session.venue_id
                capabilities = session.source.capabilities.as_dict()
                venues.append(venue_status(session, None, False))
        else:
            for venue_id in VENUE_IDS:
                name = self.venues[venue_id].name
                held = state.sessions.get(venue_id)
                pair = state.pairs.get(venue_id)
                if not self.config.enabled(venue_id):
                    venues.append(plain_status(venue_id, name, "off"))
                elif held is not None and pair is not None:
                    row = venue_status(held, pair.label, pair.quote != state.quote)
                    if row["state"] == "live" and self._factor(state, held) is None:
                        row["state"] = "stale"
                        row["reason"] = "Waiting for the currency rate"
                    venues.append(row)
                elif venue_id in state.failed:
                    reason = state.failed[venue_id]
                    venues.append(plain_status(venue_id, name, "unavailable", reason))
                elif venue_id in state.resolved:
                    reason = f"Not listed on {name}"
                    venues.append(plain_status(venue_id, name, "unavailable", reason))
                else:
                    venues.append(plain_status(venue_id, name, "connecting"))
        frame: dict[str, Any] = {
            "type": "status",
            "symbol": state.symbol,
            "kind": state.kind,
            "source": source,
            "capabilities": capabilities,
            "venues": venues,
        }
        enabled = [v for v in VENUE_IDS if self.config.enabled(v)]
        # "none" only when every switched-on exchange's list was read and none has the pair:
        # one that failed, or all of them switched off, says nothing about the pair.
        if (
            state.kind == "crypto"
            and enabled
            and state.resolved.issuperset(enabled)
            and not state.pairs
        ):
            frame.update(
                kind="none", reason="unsupported", capabilities={"depth": False, "trades": False}
            )
        return frame

    def _live_books(self, state: SymbolState) -> list[VenueBook]:
        out = []
        order = VENUE_IDS if state.kind == "crypto" else tuple(state.sessions)
        for venue_id in order:
            session = state.sessions.get(venue_id)
            book = None if session is None else session.book
            if session is None or book is None:
                continue
            factor = self._factor(state, session)
            if factor is not None:
                out.append(VenueBook(venue_id, book, factor))
        return out

    def _send_books(self) -> None:
        stamp = now_ms()
        for state in self.states.values():
            frames: dict[tuple[float | None, int], dict[str, Any]] = {}
            books: list[VenueBook] | None = None
            for client in state.viewers:
                sub = client.subs.get(state.symbol)
                if sub is None or "book" not in sub.channels:
                    continue
                key = (sub.step, sub.levels)
                if key not in frames:
                    if books is None:
                        books = self._live_books(state)
                    frames[key] = {
                        "type": "book",
                        "symbol": state.symbol,
                        "t": stamp,
                        **aggregate(books, step=sub.step, levels=sub.levels),
                    }
                client.latest(frames[key])

    def _send_trades(self) -> None:
        for state in self.states.values():
            if not state.batch:
                continue
            rows = list(state.batch)
            state.batch.clear()
            for client in state.viewers:
                sub = client.subs.get(state.symbol)
                if sub is not None and "trades" in sub.channels:
                    client.trades(state.symbol, rows)

    def bars_frame(self, state: SymbolState) -> dict[str, Any]:
        """The running minute. Unlike the book, a venue that dropped keeps what it traded."""
        minute = now_ms() // 60_000 * 60
        buy: dict[str, float] = {}
        sell: dict[str, float] = {}
        parts = []
        for venue_id, session in state.sessions.items():
            held = self.recorder.minutes(session.key, minute, minute + 60).get(minute)
            if held is None:
                continue
            factor = (
                self.rates.past_factor(session.quote, state.quote, held.rate)
                if state.kind == "crypto"
                else 1.0
            )
            if factor is None:
                continue
            buy[venue_id], sell[venue_id] = round(held.buy, 8), round(held.sell, 8)
            parts.append((held, factor))
        step = max((h.step * f for h, f in parts), default=0.0)
        levels: dict[int, list[float]] = {}
        if step:
            step = _clean_step(step)
            for held, factor in parts:
                for index, (b, s) in held.levels.items():
                    price = (index + 1e-6) * held.step * factor
                    row = levels.setdefault(bucket(price, step), [0.0, 0.0])
                    row[0] += b
                    row[1] += s
        return {
            "type": "bars",
            "symbol": state.symbol,
            "t": minute,
            "buy": buy,
            "sell": sell,
            "step": step,
            "levels": [
                [row_price(i, step), round(b, 8), round(s, 8)]
                for i, (b, s) in sorted(levels.items())
            ],
        }

    def _send_status_and_bars(self) -> None:
        for state in self.states.values():
            if not state.viewers:
                continue
            status = self._status(state)
            if status != state.status:
                state.status = status
                for client in state.viewers:
                    client.latest(status)
            frame: dict[str, Any] | None = None
            for client in state.viewers:
                sub = client.subs.get(state.symbol)
                if sub is not None and "bars" in sub.channels:
                    frame = frame or self.bars_frame(state)
                    client.latest(frame)

    # -- the clock ----------------------------------------------------------

    async def _run(self) -> None:
        while True:
            await asyncio.sleep(self.tick_s)
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("order flow tick failed")

    async def tick(self) -> None:
        now = self.clock()
        self._send_trades()
        if now - self._last["book"] >= BOOK_S - self.tick_s / 2:
            self._last["book"] = now
            self._send_books()
        if now - self._last["bars"] >= min(BARS_S, self.tick_s * 10):
            self._last["bars"] = now
            self._housekeeping(now)
        if now - self._last["flush"] >= FLUSH_S:
            self._last["flush"] = now
            self.flush()
        if now - self._last["prune"] >= PRUNE_S:
            self._last["prune"] = now
            self._spawn(
                asyncio.to_thread(
                    self.store.prune,
                    self.config.max_bytes,
                    self.config.keep_days,
                    int(time.time()),
                )
            )

    def _housekeeping(self, now: float) -> None:
        expired = []
        for state in list(self.states.values()):
            if not state.viewers and not state.recorded and now - state.idle_since >= self.linger_s:
                expired.append(state)
            elif state.kind == "crypto":
                self._resolve(state)
        if expired:
            self._retire(expired)
        if any(s.quote and s.quote != "USD" for s in self.sessions.values()) or any(
            s.quote in ("USDT", "USDC") for s in self.states.values()
        ):
            self._spawn(self.rates.refresh())
        rates = {q: self.rates.usd(q) for q in {s.quote for s in self.sessions.values()}}
        self.recorder.tick(list(self.sessions.values()), rates, now_ms())
        self._send_status_and_bars()

    def flush(self) -> None:
        """Save the finished minutes, one write at a time."""
        if self._flushing is not None and not self._flushing.done():
            return
        items = self.recorder.drain()
        if not items or self.config.max_bytes <= 0:
            return

        async def write() -> None:
            try:
                await asyncio.to_thread(self.store.write, items, self.config.max_bytes)
            except Exception:
                log.exception("could not save order flow minutes")

        self._flushing = asyncio.create_task(write())


def _clean_step(value: float) -> float:
    """A converted price step without float noise (conversion factors are close to 1)."""
    return float(f"{value:.3g}")


def error_frame(code: str, message: str, symbol: str | None = None) -> dict[str, Any]:
    frame: dict[str, Any] = {"type": "error", "code": code, "message": message}
    if symbol is not None:
        frame["symbol"] = symbol
    return frame


def none_frame(symbol: str, reason: str) -> dict[str, Any]:
    return {
        "type": "status",
        "symbol": symbol,
        "kind": "none",
        "source": None,
        "capabilities": {"depth": False, "trades": False},
        "venues": [],
        "reason": reason,
    }


def plain_status(venue_id: str, name: str, state: str, reason: str | None = None) -> dict[str, Any]:
    row: dict[str, Any] = {
        "id": venue_id,
        "name": name,
        "state": state,
        "pair": None,
        "converted": False,
    }
    if reason:
        row["reason"] = reason
    return row


def venue_status(session: Session, pair: str | None, converted: bool) -> dict[str, Any]:
    row = plain_status(session.venue_id, session.name, session.state(), session.status_reason())
    return {**row, "pair": pair, "converted": converted}
