"""`GET /api/orderflow/bars`: minutes from memory and the database, recent trades over REST, and
(totals only) Binance's taker buy volume, merged into bars.

A request waits `BUDGET_S` for upstream; what takes longer goes on in the background and the
answer says `pending`.

Bounds: at most `MAX_BARS` bars over `MAX_RANGE_S` a request, price levels for the newest
`MAX_LEVEL_BARS` within `MAX_LEVEL_MINUTES`; minutes older than a day are summed in the database;
a few database reads at a time; REST
trades only for the last day, paged within each venue's limit and cached `RECENT_TTL_S`; at most
`KLINE_PAGES` kline requests, cached."""

import asyncio
import contextlib
import logging
import math
import re
import time
from bisect import bisect_right
from collections import Counter
from collections.abc import AsyncIterator, Callable, Coroutine, Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta
from datetime import time as clock_time
from functools import partial
from typing import Any

from ...accounts import CurrentUser
from ...providers.base import ProviderError
from ...providers.crypto.base import parse_symbol
from ..holidays import US_TZ, close_time, is_trading_day
from .hub import FlowHub, symbol_kind
from .markets import MarketsUnavailable, choose_pair, quote_order
from .recorder import Key, Minute, better
from .types import bucket, nice_step, row_price
from .venues import VENUE_IDS
from .venues.base import Pair, Recent
from .venues.binance import BinanceVenue

log = logging.getLogger(__name__)

MAX_BARS = 5000
MAX_LEVEL_BARS = 1500
#: The longest span one request reads, and the longest it takes price levels from.
MAX_RANGE_S = 366 * 86400
MAX_LEVEL_MINUTES = 7 * 1440
MAX_READS = 4
MAX_READS_PER_USER = 2
MAX_QUEUED_READS = 24
REST_WINDOW_S = 86_400
RECENT_TTL_S = 30.0
REST_TIMEOUT_S = 20.0
KLINE_PAGES = 6
KLINE_TTL_S = 15.0
KLINE_CLOSED_TTL_S = 900.0
CACHE_ENTRIES = 200
#: How long a request waits for upstream fetches.
BUDGET_S = 1.2
#: Fetches running at once, and running or queued.
JOB_SLOTS = 8
MAX_JOBS = 60
US_OPEN = clock_time(9, 30)
_INTERVAL = re.compile(r"([1-9]\d{0,2})(m|h|d|D|wk|w|W|mo|M)")
_KLINES = ((86400, "1d"), (14400, "4h"), (3600, "1h"), (1800, "30m"), (900, "15m"), (300, "5m"))


#: venue -> a fresh pass over its minutes with price levels.
LevelSources = Sequence[tuple[str, Callable[[], Iterable[Minute]]]]


class FlowError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code


@dataclass(frozen=True)
class Interval:
    unit: str  # intraday | day | week | month
    n: int  # seconds, days, weeks or months

    def start(self, ts: int, stock: bool = False) -> int:
        """The open time of the bar holding `ts`, anchored as the charts resample: intraday at
        the UTC day (stocks: the 09:30 New York open), weeks on Monday."""
        if self.unit == "intraday":
            anchor = ts // 86400 * 86400
            if stock:
                day = datetime.fromtimestamp(ts, US_TZ).date()
                anchor = int(datetime.combine(day, US_OPEN, US_TZ).timestamp())
            return anchor + (ts - anchor) // self.n * self.n
        days = ts // 86400
        if self.unit == "day":
            return days // self.n * self.n * 86400
        if self.unit == "week":
            return ((days + 3) // 7 // self.n * self.n * 7 - 3) * 86400
        moment = datetime.fromtimestamp(ts, UTC)
        index = (moment.year * 12 + moment.month - 1) // self.n * self.n
        return int(datetime(index // 12, index % 12 + 1, 1, tzinfo=UTC).timestamp())

    def following(self, start: int, stock: bool = False) -> int:
        """The open time of the next bar."""
        length = {"intraday": 1, "day": 86400, "week": 7 * 86400, "month": 31 * 86400}[self.unit]
        probe = start + self.n * length
        nxt = self.start(probe, stock)
        while nxt <= start:
            probe += 86400 if self.unit != "intraday" else self.n
            nxt = self.start(probe, stock)
        return nxt

    @property
    def seconds(self) -> int:
        """Roughly one bar (months: 31 days)."""
        return self.n * {"intraday": 1, "day": 86400, "week": 604800, "month": 2678400}[self.unit]


def parse_interval(name: str) -> Interval:
    match = _INTERVAL.fullmatch(name)
    if match is None:
        raise FlowError(422, "bad_interval", f"unsupported interval {name!r}")
    n, unit = int(match[1]), match[2]
    if unit in ("m", "h"):
        seconds = n * (60 if unit == "m" else 3600)
        if seconds > 86400:
            raise FlowError(422, "bad_interval", f"unsupported interval {name!r}")
        return Interval("intraday", seconds)
    if unit in ("d", "D"):
        return Interval("day", n)
    if unit in ("wk", "w", "W"):
        return Interval("week", n)
    if n > 12:
        raise FlowError(422, "bad_interval", f"unsupported interval {name!r}")
    return Interval("month", n)


def bar_times(interval: Interval, frm: int, to: int, stock: bool) -> list[int]:
    """Open times of the bars touching [frm, to], at most `MAX_BARS` (the newest), plus the
    end of the last one."""
    frm = max(frm, to - (MAX_BARS + 1) * interval.seconds)
    times = [interval.start(frm, stock)]
    while times[-1] <= to and len(times) <= MAX_BARS + 40:
        times.append(interval.following(times[-1], stock))
    return times[-(MAX_BARS + 1) :]


def trade_minutes(
    recent: Recent, rate: float | None, now: int, since_ms: int = 0
) -> dict[int, Minute]:
    """REST trades as minutes. One is complete when the answer covers all of it (the running
    one: up to now). Nothing before `since_ms` or older than the last day is made, however far
    back a thin market's page reaches."""
    out: dict[int, Minute] = {}
    if not recent.hi_ms:
        return out
    first = max(
        -(-recent.lo_ms // 60_000) * 60,
        -(-since_ms // 60_000) * 60,
        (now - REST_WINDOW_S) // 60 * 60 + 60,
    )
    for trade in recent.trades:
        second = trade.time_ms // 60_000 * 60
        if second < first or trade.time_ms > recent.hi_ms:
            continue
        out.setdefault(second, Minute(second, rate=rate)).add(trade)
    running = now // 60 * 60
    last = running if recent.hi_ms // 1000 >= now - 1 else recent.hi_ms // 60_000 * 60 - 60
    for second in range(first, last + 1, 60):
        minute = out.get(second) or out.setdefault(second, Minute(second, rate=rate))
        minute.complete = True
    for second, minute in out.items():
        if second > last:
            minute.complete = False
    return out


@dataclass(frozen=True)
class Backfill:
    """What one REST trade fetch of a pair gave."""

    at: float  # clock() when it arrived
    asked_ms: int
    lo_ms: int  # 0 when it gave nothing
    running: int  # the minute that was running when it was fetched
    minutes: dict[int, Minute]

    @property
    def capped(self) -> bool:
        """Cut short by the page limit: nothing older can be had."""
        return self.lo_ms > self.asked_ms + 60_000

    def merge_into(self, held: dict[int, Minute], start: int, end: int, now: int) -> None:
        for second, minute in self.minutes.items():
            if not start <= second < end:
                continue
            if second >= self.running and second != now // 60 * 60:
                minute = replace(minute, complete=False)  # it went on after the fetch
            if second not in held or better(minute, held[second]):
                held[second] = minute


class History:
    """One per hub. Upstream fetches run as background jobs, one at a time per thing fetched,
    so a request answers within about `BUDGET_S` with what is there and says `pending`."""

    def __init__(self, hub: FlowHub, clock: Callable[[], float] = time.monotonic) -> None:
        self.hub = hub
        self.clock = clock
        self.budget_s = BUDGET_S
        self._recent: dict[tuple[str, str], Backfill] = {}
        self._klines: dict[tuple[str, str, int], tuple[float, list[Any]]] = {}
        #: Kline pages whose fetch failed, and when.
        self._failed: dict[tuple[str, str, int], float] = {}
        self._jobs: dict[tuple[Any, ...], asyncio.Task[Any]] = {}
        self._slots = asyncio.Semaphore(JOB_SLOTS)
        self._server_reads = asyncio.Semaphore(MAX_READS)
        self._user_reads: dict[str, asyncio.Semaphore] = {}
        self._queued: Counter[str] = Counter()

    # -- jobs ---------------------------------------------------------------

    def _job(
        self, key: tuple[Any, ...], make: Callable[[], Coroutine[Any, Any, Any]]
    ) -> "asyncio.Task[Any] | None":
        """The running job of `key`, else a new one; None when too many are waiting."""
        task = self._jobs.get(key)
        if task is not None and not task.done():
            return task
        if len(self._jobs) >= MAX_JOBS:
            return None
        task = self._jobs[key] = self.hub._spawn(make())

        def finished(done: "asyncio.Task[Any]") -> None:
            if self._jobs.get(key) is done:
                del self._jobs[key]
            error = None if done.cancelled() else done.exception()
            if error is not None and not isinstance(error, MarketsUnavailable):
                log.warning("order flow history: job failed (%s)", type(error).__name__)

        task.add_done_callback(finished)
        return task

    async def _backfill(self, venue_id: str, key: Key, pair: Pair, since_ms: int) -> None:
        async with self._slots:
            now = int(time.time())
            venue = self.hub.venues[venue_id]
            try:
                result = await asyncio.wait_for(
                    asyncio.to_thread(venue.recent_trades, pair, since_ms, now * 1000),
                    REST_TIMEOUT_S,
                )
            except (ProviderError, TimeoutError, KeyError, TypeError, ValueError) as exc:
                log.warning("order flow %s: no recent trades (%s)", venue_id, type(exc).__name__)
                result = Recent()
        rate = self.hub.rates.usd(pair.quote)
        minutes = await asyncio.to_thread(trade_minutes, result, rate, now, since_ms)
        running = now // 60 * 60
        self.hub.recorder.put_many(
            key, (m for second, m in minutes.items() if m.complete and second < running)
        )
        self._trim(self._recent)
        self._recent[(venue_id, pair.id)] = Backfill(
            self.clock(), since_ms, result.lo_ms, running, minutes
        )

    def _want_trades(
        self,
        venue_id: str,
        key: Key,
        pair: Pair,
        held: dict[int, Minute],
        start: int,
        end: int,
        now: int,
    ) -> tuple["asyncio.Task[Any] | None", bool]:
        """Merge what is fetched already, and start a fetch when it could add more. Returns
        (the job to wait for, whether something is still to be fetched)."""
        floor = max(start, (now - REST_WINDOW_S) // 60 * 60 + 60)
        found = self._recent.get((venue_id, pair.id))
        if found is not None:
            found.merge_into(held, start, end, now)
            if found.capped:
                floor = max(floor, -(-found.lo_ms // 60_000) * 60)
        missing = next(
            (m for m in range(floor, end, 60) if m not in held or not held[m].complete), None
        )
        if missing is None:
            return None, False
        since_ms = missing * 1000
        if (
            found is not None
            and self.clock() - found.at < RECENT_TTL_S
            and found.asked_ms <= since_ms + 60_000
        ):
            return None, False  # just asked: the rest cannot be had
        task = self._job(
            ("trades", venue_id, pair.id),
            lambda: self._backfill(venue_id, key, pair, since_ms),
        )
        return task, True

    async def _kline_page(self, pair: Pair, name: str, step: int, page: int) -> None:
        venue = self.hub.venues["binance"]
        assert isinstance(venue, BinanceVenue)
        key = (pair.id, name, page)
        start = page * step * 1000
        async with self._slots:
            try:
                body = await asyncio.wait_for(
                    asyncio.to_thread(
                        venue.klines, pair, name, start * 1000, (start + step * 1000) * 1000 - 1
                    ),
                    REST_TIMEOUT_S,
                )
            except (ProviderError, TimeoutError, ValueError) as exc:
                log.warning("order flow: no Binance klines (%s)", type(exc).__name__)
                self._trim(self._failed)
                self._failed[key] = self.clock()
                return
        self._failed.pop(key, None)
        self._trim(self._klines)
        self._klines[key] = (self.clock(), body)

    def _klines_of(
        self, pair: Pair, interval: Interval, times: list[int], now: int
    ) -> tuple[int, dict[int, tuple[float, float]], list["asyncio.Task[Any]"], bool]:
        """Binance taker volume by kline open time from the cached pages, the time from which it
        is complete, the jobs fetching the rest and whether any is still to come."""
        step, name = next(
            (
                (s, n)
                for s, n in _KLINES
                if (interval.unit == "intraday" and interval.n % s == 0)
                or (interval.unit != "intraday" and s == 86400)
            ),
            (60, "1m"),
        )
        end = min(times[-1], now + 1)
        last_page = (end - 1) // (step * 1000)
        first_page = max(times[0] // (step * 1000), last_page - KLINE_PAGES + 1)
        rows: dict[int, tuple[float, float]] = {}
        tasks: list[asyncio.Task[Any]] = []
        covered, whole, pending = end, True, False
        for page in range(last_page, first_page - 1, -1):
            start = page * step * 1000
            key = (pair.id, name, page)
            closed = start + step * 1000 <= now - 60
            found = self._klines.get(key)
            ttl = KLINE_CLOSED_TTL_S if closed else KLINE_TTL_S
            stale = found is None or self.clock() - found[0] >= ttl
            if stale and self.clock() - self._failed.get(key, -KLINE_TTL_S) >= KLINE_TTL_S:
                task = self._job(
                    ("klines", *key), partial(self._kline_page, pair, name, step, page)
                )
                pending = True
                if task is not None:
                    tasks.append(task)
            if found is None:
                whole = False  # older pages would leave a hole
                continue
            if not whole:
                continue
            for r in found[1]:
                total, taker = float(r[5]), float(r[9])
                rows[int(r[0]) // 1000] = (taker, max(0.0, total - taker))
            covered = start
        return covered, rows, tasks, pending

    @staticmethod
    def _trim(cache: dict[Any, Any]) -> None:
        while len(cache) >= CACHE_ENTRIES:
            del cache[next(iter(cache))]

    @staticmethod
    async def _wait(tasks: "list[asyncio.Task[Any]]", deadline: float) -> None:
        """Until they finish or the request's time is up; they go on either way."""
        if tasks:
            left = max(0.0, deadline - asyncio.get_running_loop().time())
            await asyncio.wait(tasks, timeout=left)

    async def _saved_feeds(
        self, venue_ids: list[str], base: str, quote: str, frm: int, to: int
    ) -> dict[str, tuple[Key, str, Pair | None]]:
        """For exchanges whose market list is not at hand: the pair they were recorded under,
        so saved minutes are still served (nothing is fetched for them)."""
        hub = self.hub
        start, end = frm // 60 * 60 - 60, to + 60
        candidates = [
            (v, q, ("crypto", f"{base}-{q}", v))
            for v in venue_ids
            for q in quote_order(quote, v)
            if hub.rates.past_factor(q, quote) is not None
        ]
        held = {key for _, _, key in candidates if hub.recorder.minutes(key, start, end)}

        def saved() -> dict[str, tuple[Key, str, Pair | None]]:
            out: dict[str, tuple[Key, str, Pair | None]] = {}
            for venue_id, venue_quote, key in candidates:
                if venue_id not in out and (key in held or hub.store.has(key, start, end)):
                    out[venue_id] = (key, venue_quote, None)
            return out

        return await asyncio.to_thread(saved)

    @contextlib.asynccontextmanager
    async def _reading(self, who: CurrentUser) -> AsyncIterator[None]:
        """One database read: `MAX_READS_PER_USER` of a user and `MAX_READS` of the server run
        at a time, the rest wait their turn."""
        if self._queued[who.id] >= MAX_QUEUED_READS:
            raise FlowError(429, "too_many_requests", "too many history requests at once")
        mine = self._user_reads.setdefault(who.id, asyncio.Semaphore(MAX_READS_PER_USER))
        self._queued[who.id] += 1
        try:
            async with mine, self._server_reads:
                yield
        finally:
            self._queued[who.id] -= 1
            if not self._queued[who.id]:
                del self._queued[who.id]
                del self._user_reads[who.id]

    # -- the request --------------------------------------------------------

    async def bars(
        self,
        who: CurrentUser,
        symbol: str,
        interval_name: str,
        frm: int,
        to: int,
        *,
        venues: str = "all",
        levels: bool = False,
        step: float | None = None,
    ) -> dict[str, Any]:
        hub = self.hub
        deadline = asyncio.get_running_loop().time() + self.budget_s
        interval = parse_interval(interval_name)
        symbol = symbol.upper()
        now = int(time.time())
        to = min(to, now)
        if frm > to:
            raise FlowError(422, "bad_range", "'from' must not be after 'to'")
        frm = max(frm, to - MAX_RANGE_S)
        kind = symbol_kind(symbol)
        #: venue id -> (storage key, quote, pair)
        feeds: dict[str, tuple[Key, str, Pair | None]] = {}
        quote = ""
        capabilities = {"depth": True, "trades": True}
        #: A market list or a rate is still on its way, so venues may be missing.
        unresolved = False
        #: A market list could not be read, or a rate is missing: an empty answer then says
        #: nothing about whether the pair exists.
        unknown = False
        if kind == "crypto":
            base, quote = parse_symbol(symbol)  # type: ignore[misc]
            wanted = [
                v
                for v in VENUE_IDS
                if hub.config.enabled(v) and (venues == "all" or v == "binance")
            ]
            lists = {
                v: self._job(("markets", v), partial(hub.markets.pairs, hub.venues[v]))
                for v in wanted
            }
            await self._wait([t for t in lists.values() if t is not None], deadline)
            pairs: dict[str, Pair] = {}
            unread: list[str] = []
            for venue_id, task in lists.items():
                if task is None or not task.done():
                    unresolved = True
                    unread.append(venue_id)
                elif task.exception() is not None:
                    unknown = True
                    unread.append(venue_id)
                else:
                    pair = choose_pair(task.result(), base, quote, venue_id)
                    if pair is not None:
                        pairs[venue_id] = pair
            if any(q in ("USDT", "USDC") for q in [quote, *(p.quote for p in pairs.values())]):
                rates_task = self._job(("rates",), hub.rates.refresh)
                if rates_task is not None:
                    await self._wait([rates_task], deadline)
                if rates_task is None or not rates_task.done():
                    unresolved = True
            for venue_id, pair in pairs.items():
                if hub.rates.past_factor(pair.quote, quote) is not None:
                    feeds[venue_id] = (("crypto", pair.symbol, venue_id), pair.quote, pair)
                else:
                    unknown = True
            if unread:
                feeds.update(await self._saved_feeds(unread, base, quote, frm, to))
                feeds = {v: feeds[v] for v in VENUE_IDS if v in feeds}
        elif kind == "stock":
            source = hub.sources.for_symbol(symbol)
            if source is not None and source.visible_to(who):
                if not source.capabilities.trades:
                    raise FlowError(501, "no_trades", f"{source.name} has depth only, no trades")
                capabilities = source.capabilities.as_dict()
                feeds[source.id] = ((source.id, symbol, source.id), "", None)
        if not feeds and not unresolved:
            if unknown:
                raise FlowError(
                    503,
                    "temporarily_unavailable",
                    "the exchanges cannot all be asked right now; try again shortly",
                )
            raise FlowError(404, "no_source", f"no order flow source for {symbol}")

        stock = kind == "stock"
        times = bar_times(interval, frm, to, stock)
        start, end = times[0], min(times[-1], now // 60 * 60 + 60)
        # The last day is read minute by minute (memory holds it too); older bars come as sums
        # from the database, in spans that no bar boundary cuts.
        span = math.gcd(1800, *times)
        cut = min(max(start, (now - REST_WINDOW_S) // span * span), end)
        #: Price levels for the newest bars only, and never more than `MAX_LEVEL_MINUTES`.
        levels_from = max(
            times[max(0, len(times) - 1 - MAX_LEVEL_BARS)], end - MAX_LEVEL_MINUTES * 60
        )
        held = {v: hub.recorder.minutes(key, cut, end) for v, (key, _, _) in feeds.items()}
        memory_oldest = [hub.recorder.oldest_with_levels(key) for key, _, _ in feeds.values()]
        older: dict[str, dict[int, tuple[float, float, int]]] = {}

        def stored() -> list[int | None]:
            for venue_id, (key, _, _) in feeds.items():
                older[venue_id] = hub.store.totals(key, start, cut, span) if start < cut else {}
                for second, minute in hub.store.read(key, cut, end, levels).items():
                    mine = held[venue_id].get(second)
                    if mine is None or better(minute, mine):
                        held[venue_id][second] = minute
            return [hub.store.oldest(key) for key, _, _ in feeds.values()]

        async with self._reading(who):
            db_oldest = await asyncio.to_thread(stored)

        # Recent trades and Binance's klines: start what is missing, wait a moment, take what
        # came. The second pass says what is still to come.
        klines: tuple[int, dict[int, tuple[float, float]]] | None = None
        pending = unresolved
        for last in (False, True):
            tasks: list[asyncio.Task[Any]] = []
            waiting = False
            for venue_id, (key, _, pair) in feeds.items():
                if pair is None:
                    continue
                task, more = self._want_trades(venue_id, key, pair, held[venue_id], start, end, now)
                waiting |= more
                if task is not None:
                    tasks.append(task)
            binance = feeds.get("binance")
            if binance is not None and binance[2] is not None:
                covered, rows, more_tasks, more = self._klines_of(binance[2], interval, times, now)
                klines = (covered, rows)
                waiting |= more
                tasks += more_tasks
            if last:
                pending |= waiting
            elif tasks:
                await self._wait(tasks, deadline)

        rates = {v: hub.rates.last(q) if q else 1.0 for v, (_, q, _) in feeds.items()}
        build = partial(
            assemble,
            times=times,
            held=held,
            older=older,
            older_levels=(
                [
                    (v, partial(hub.store.level_rows, key, levels_from, cut))
                    for v, (key, _, _) in feeds.items()
                ]
                if levels and levels_from < cut
                else []
            ),
            older_step=(
                partial(_max_step, hub, [f[0] for f in feeds.values()], levels_from, cut)
                if levels and levels_from < cut
                else None
            ),
            levels_from=levels_from,
            stock=stock,
            klines=klines,
            quotes={v: q for v, (_, q, _) in feeds.items()},
            quote=quote,
            rates=rates,
            quote_rate=hub.rates.last(quote) if quote else 1.0,
            now=now,
            levels=levels,
            step=step,
        )
        async with self._reading(who):
            answer = await asyncio.to_thread(build)
        oldest = [o for o in [*memory_oldest, *db_oldest] if o is not None]
        fresh = [m for minutes in held.values() for m, v in minutes.items() if v.levels]
        return {
            "symbol": symbol,
            "interval": interval_name,
            **answer,
            "levelsFrom": min([*oldest, *fresh], default=None),
            "capabilities": capabilities,
            "pending": pending,
        }


class Sessions:
    """The minutes a stock is expected to trade: the regular New York session, holidays and
    early closes included. Minutes outside it (extended hours) never make a bar partial."""

    def __init__(self) -> None:
        self._days: dict[date, tuple[int, int]] = {}

    def _day(self, day: date) -> tuple[int, int]:
        found = self._days.get(day)
        if found is None:
            found = (0, 0)
            if is_trading_day(day):
                opened = datetime.combine(day, US_OPEN, US_TZ)
                closed = datetime.combine(day, close_time(day), US_TZ)
                found = (int(opened.timestamp()), int(closed.timestamp()))
            self._days[day] = found
        return found

    def holds(self, second: int) -> bool:
        opened, closed = self._day(datetime.fromtimestamp(second, US_TZ).date())
        return opened <= second < closed

    def minutes(self, start: int, end: int) -> int:
        """Session minutes in [start, end)."""
        day = datetime.fromtimestamp(start, US_TZ).date()
        last = datetime.fromtimestamp(max(start, end - 1), US_TZ).date()
        total = 0
        while day <= last:
            opened, closed = self._day(day)
            total += max(0, min(closed, end) - max(opened, start)) // 60
            day += timedelta(days=1)
        return total


def assemble(
    *,
    times: list[int],
    held: dict[str, dict[int, Minute]],
    klines: tuple[int, dict[int, tuple[float, float]]] | None,
    quotes: dict[str, str],
    quote: str,
    rates: dict[str, float | None],
    quote_rate: float | None,
    now: int,
    levels: bool,
    step: float | None,
    older: dict[str, dict[int, tuple[float, float, int]]] | None = None,
    older_levels: LevelSources = (),
    older_step: Callable[[], float] | None = None,
    levels_from: int = 0,
    stock: bool = False,
) -> dict[str, Any]:
    """The columns of the answer. `times` are the bar open times plus the end of the last.
    `held` are single minutes, `older` sums by time span before them."""
    venues = list(held)
    count = len(times) - 1
    running_end = now // 60 * 60 + 60
    sessions = Sessions() if stock else None
    cells: list[dict[str, list[float]]] = [{} for _ in range(count)]  # venue -> buy, sell, whole
    by_bar: list[list[tuple[str, Minute]]] = [[] for _ in range(count)]
    for venue, minutes in held.items():
        for second, minute in minutes.items():
            i = bisect_right(times, second) - 1
            if not 0 <= i < count:
                continue
            cell = cells[i].setdefault(venue, [0.0, 0.0, 0.0])
            cell[0] += minute.buy
            cell[1] += minute.sell
            if sessions is None or sessions.holds(second):
                cell[2] += minute.complete
            if second >= levels_from:
                by_bar[i].append((venue, minute))
    for venue, spans in (older or {}).items():
        for second, (buy, sell, complete) in spans.items():
            i = bisect_right(times, second) - 1
            if not 0 <= i < count:
                continue
            cell = cells[i].setdefault(venue, [0.0, 0.0, 0.0])
            cell[0] += buy
            cell[1] += sell
            # A span never crosses the open or the close: both are whole half hours.
            if sessions is None or sessions.holds(second):
                cell[2] += complete
    whole: list[set[str]] = [set() for _ in range(count)]
    for i in range(count):
        last = min(times[i + 1], running_end)
        expected = (last - times[i]) // 60 if sessions is None else sessions.minutes(times[i], last)
        whole[i] = {v for v, cell in cells[i].items() if cell[2] >= expected}
    if klines is not None:
        covered, rows = klines
        totals: dict[int, list[float]] = {}
        for opened, (buy, sell) in rows.items():
            i = bisect_right(times, opened) - 1
            if 0 <= i < count and times[i] >= covered:
                total = totals.setdefault(i, [0.0, 0.0, 1.0])
                total[0] += buy
                total[1] += sell
        for i, total in totals.items():
            if "binance" not in whole[i]:
                cells[i]["binance"] = total
                whole[i].add("binance")

    out: dict[str, Any] = {"t": [], "buy": [], "sell": [], "coverage": [], "partial": []}
    kept: list[int] = []
    for i in range(count):
        if not cells[i]:
            continue
        kept.append(i)
        out["t"].append(times[i])
        out["buy"].append(round(sum(c[0] for c in cells[i].values()), 8))
        out["sell"].append(round(sum(c[1] for c in cells[i].values()), 8))
        out["coverage"].append(sum(1 << venues.index(v) for v in cells[i]))
        out["partial"].append(int(any(v not in whole[i] for v in cells[i])))
    out["venues"] = venues
    if levels:
        out["levels"] = price_levels(
            times, kept, by_bar, quotes, quote, rates, quote_rate, step, older_levels, older_step
        )
    return out


def _max_step(hub: FlowHub, keys: list[Key], start: int, end: int) -> float:
    return max((hub.store.max_step(key, start, end) for key in keys), default=0.0)


def price_levels(
    times: list[int],
    kept: list[int],
    by_bar: list[list[tuple[str, Minute]]],
    quotes: dict[str, str],
    quote: str,
    rates: dict[str, float | None],
    quote_rate: float | None,
    step: float | None,
    older: LevelSources = (),
    older_step: Callable[[], float] | None = None,
) -> dict[str, Any]:
    def factor(venue: str, minute: Minute) -> float | None:
        if quotes[venue] == quote:
            return 1.0
        have = minute.rate or rates[venue]
        return None if have is None or not quote_rate else have / quote_rate

    shown = set(kept[-MAX_LEVEL_BARS:])
    stored = older_step() if older_step else 0.0
    price = 0.0
    for i in shown:
        for _, minute in by_bar[i]:
            if minute.levels:
                stored = max(stored, minute.step)
                price = price or next(iter(minute.levels)) * minute.step
    if step is None and not price:
        for _, read in older:
            first = next((m for m in read() if m.levels), None)
            if first is not None:
                price = next(iter(first.levels)) * first.step
                break
    if step is None:
        step = nice_step(price * 8e-5) if price else 0.0
    step = max(step or 0.0, stored)
    tables: dict[int, dict[int, list[float]]] = {}

    def fold(i: int, venue: str, minute: Minute) -> None:
        f = factor(venue, minute)
        if f is None:
            return
        table = tables.setdefault(i, {})
        for index, (buy, sell) in minute.levels.items():
            at = (index + 1e-6) * minute.step * f
            row = table.setdefault(bucket(at, step), [0.0, 0.0])
            row[0] += buy
            row[1] += sell

    if step:
        for i in shown:
            for venue, minute in by_bar[i]:
                fold(i, venue, minute)
        for venue, read in older:
            for minute in read():
                i = bisect_right(times, minute.minute) - 1
                if i in shown:
                    fold(i, venue, minute)
    rows = [
        [
            [row_price(k, step), round(b, 8), round(s, 8)]
            for k, (b, s) in sorted(tables.get(i, {}).items())
        ]
        for i in kept
    ]
    return {"step": step, "rows": rows}
