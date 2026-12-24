import contextvars
import logging
import threading
import time
from collections import deque
from collections.abc import Callable
from concurrent.futures import FIRST_COMPLETED, Executor, Future, ThreadPoolExecutor, wait
from contextlib import AbstractContextManager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from ..breadthns import is_breadth
from ..localns import is_local
from ..namespaces import is_internal
from ..providers.base import (
    FILINGS_UNAVAILABLE,
    MarketDataProvider,
    PartialQuotes,
    ProviderError,
    ProviderUnsupported,
    QuoteList,
    RateLimited,
    SymbolNotFound,
    UpstreamUnavailable,
)
from ..settings import Settings
from ..statsns import is_stats
from .bars import SessionLookup
from .breadth.store import BreadthStore
from .cache import BatchResult, SmartCache
from .local import LocalStore
from .official.service import OfficialService
from .options import select_expiries, summarize, term_structure
from .sessions import METADATA_MAX_AGE, TradingHours
from .stats import CacheStats

log = logging.getLogger(__name__)

#: Chains of a term structure fetched at once, and the time the whole fan-out may take.
TERM_WORKERS = 3
TERM_DEADLINE_S = 10.0
#: Threads of the pool shared by every term structure request (each uses at most TERM_WORKERS).
TERM_POOL_SIZE = 6

Row = dict[str, Any]

# `marketState` values of an extended session (before or after the regular one).
_SESSION_STATES = frozenset({"PRE", "PREPRE", "POST", "POSTPOST"})
# Longest a closed market's quote stays fresh when its exchange hours are unknown (a
# configured closed TTL of a day or more assumes known hours).
UNKNOWN_HOURS_CLOSED_TTL_S = 3600.0


def _upstream_symbol(symbol: str, feature: str) -> str:
    """`symbol` upper-cased, for a feature only a provider has."""
    sym = symbol.upper()
    if is_local(sym):
        raise ProviderUnsupported(feature, "local")
    if is_breadth(sym):
        raise ProviderUnsupported(feature, "breadth")
    if is_stats(sym):
        raise ProviderUnsupported(feature, "official statistics")
    return sym


class TTLCache:
    """Thread-safe in-memory cache with per-cache TTL (monotonic clock)."""

    def __init__(self, ttl: float, max_entries: int = 2048) -> None:
        self._ttl = ttl
        self._max = max_entries
        self._lock = threading.Lock()
        self._data: dict[Any, tuple[float, Any]] = {}

    def get(self, key: Any) -> tuple[bool, Any]:
        with self._lock:
            hit = self._data.get(key)
            if hit is None or hit[0] <= time.monotonic():
                self._data.pop(key, None)
                return False, None
            return True, hit[1]

    def put(self, key: Any, value: Any) -> None:
        with self._lock:
            if len(self._data) >= self._max:
                now = time.monotonic()
                self._data = {k: v for k, v in self._data.items() if v[0] > now}
                if len(self._data) >= self._max:
                    self._data.pop(next(iter(self._data)))
            self._data[key] = (time.monotonic() + self._ttl, value)

    def get_or_load(self, key: Any, load: Callable[[], Any]) -> Any:
        found, value = self.get(key)
        if found:
            return value
        value = load()
        self.put(key, value)
        return value


@dataclass(frozen=True)
class _News:
    """News of one symbol as fetched: up to `limit` items, newest first."""

    limit: int
    items: list[Row]


class MarketService:
    """Quotes, events, news and fundamentals, cached in memory (see `SmartCache`).

    Quotes are served fresh or fetched, and stale only when the upstream fails. Events
    and fundamentals are served stale while one background refresh runs on `refresher`
    (under `background()`), so slow data never blocks a request once cached.

    With a `session_lookup` (stored symbol metadata, never an upstream call) a quote of a
    closed market stays fresh until the exchange opens next, at most `quote_closed_ttl_s`.
    With a `quote_pacer` (seconds between refreshes the upstream's credits allow, the one
    the live poller uses) a quote is never fresh for less than that.

    Imported symbols (`LOCAL:...`) never reach the provider: their quotes are computed from
    `local` (omitted without it), they have no extended quotes, and the other features
    raise `ProviderUnsupported`. Breadth series (`BREADTH:...`) are the same, with quotes from
    `breadth`.
    """

    def __init__(
        self,
        provider: MarketDataProvider,
        *,
        settings: Settings | None = None,
        stats: CacheStats | None = None,
        refresher: Executor | None = None,
        background: Callable[[], AbstractContextManager[object]] | None = None,
        clock: Callable[[], float] = time.monotonic,
        session_lookup: SessionLookup | None = None,
        metadata_max_age: timedelta = METADATA_MAX_AGE,
        utcnow: Callable[[], datetime] = lambda: datetime.now(UTC),
        quote_pacer: Callable[[], float] | None = None,
        local: LocalStore | None = None,
        breadth: BreadthStore | None = None,
        official: OfficialService | None = None,
    ) -> None:
        self._provider = provider
        self._local = local
        self._breadth = breadth
        self._official = official
        self._quote_pacer = quote_pacer
        self._session_lookup = session_lookup
        self._metadata_max_age = metadata_max_age
        self._utcnow = utcnow
        s = settings if settings is not None else Settings()
        self._news_fetch_limit = s.news_fetch_limit
        stats = stats if stats is not None else CacheStats()

        self._quote_ttl = s.quote_ttl_s
        self._closed_ttl = s.quote_closed_ttl_s
        self._session_ttl = s.extended_ttl_s

        def cache(
            name: str,
            ttl: float,
            ttl_for: Callable[[Row], float] | None = None,
            negative_ttl: float = s.cache_negative_ttl_s,
        ) -> SmartCache[str, Any]:
            return SmartCache(
                name,
                ttl=ttl,
                stale_ttl=s.cache_stale_max_s,
                max_entries=s.cache_max_entries,
                negative_ttl=negative_ttl,
                stats=stats,
                clock=clock,
                refresher=refresher,
                background=background,
                ttl_for=ttl_for,
            )

        # A symbol missing from a quote answer is remembered only briefly.
        self._quotes: SmartCache[str, Row] = cache(
            "quotes", s.quote_ttl_s, self._quote_ttl_for, s.quote_negative_ttl_s
        )
        self._extended: SmartCache[str, Row] = cache(
            "extended", s.extended_ttl_s, negative_ttl=s.quote_negative_ttl_s
        )
        self._events: SmartCache[str, Row] = cache("events", s.events_ttl_s)
        self._options: SmartCache[str, Row] = cache("options", s.options_ttl_s)
        self._news: SmartCache[str, _News] = cache("news", s.news_ttl_s)
        self._fundamentals_ttl = s.fundamentals_ttl_s
        self._fundamentals_partial_ttl = s.fundamentals_partial_ttl_s
        self._fundamentals: SmartCache[str, Row] = cache(
            "fundamentals", s.fundamentals_ttl_s, self._fundamentals_ttl_for
        )
        self._term_lock = threading.Lock()
        self._term_executor: ThreadPoolExecutor | None = None

    def _term_pool(self) -> ThreadPoolExecutor:
        """The bounded pool term structure fetches share, created on first use."""
        with self._term_lock:
            if self._term_executor is None:
                self._term_executor = ThreadPoolExecutor(
                    max_workers=TERM_POOL_SIZE, thread_name_prefix="options-term"
                )
            return self._term_executor

    def close(self) -> None:
        """Retire the service: queued term fetches are dropped, a running one finishes on its
        own thread. A later term request starts a fresh pool."""
        with self._term_lock:
            pool, self._term_executor = self._term_executor, None
        if pool is not None:
            pool.shutdown(wait=False, cancel_futures=True)

    def clear_caches(self) -> int:
        """Drop every in-memory entry (quotes, extended hours, events, news,
        fundamentals); returns the number dropped. The bars DB is not touched."""
        return sum(
            c.clear()
            for c in (
                self._quotes,
                self._extended,
                self._events,
                self._options,
                self._news,
                self._fundamentals,
            )
        )

    def quotes(
        self, symbols: list[str], *, max_age: float | None = None, stale_ok: bool = True
    ) -> list[Row]:
        """Latest quote per known symbol, in request order; unknown symbols are omitted.

        `stale_ok=False` never serves a stale value after a failed load: such symbols
        are omitted (and the error raised when nothing at all can be returned)."""
        wanted = list(dict.fromkeys(s.upper() for s in symbols))
        imported = [s for s in wanted if is_local(s)]
        local = (
            {q["symbol"]: q for q in self._local.quotes(imported)}
            if imported and self._local is not None
            else {}
        )
        series = [s for s in wanted if is_breadth(s)]
        if series and self._breadth is not None:
            local = {**local, **{q["symbol"]: q for q in self._breadth.quotes(series)}}
        published = [s for s in wanted if is_stats(s)]
        if published and self._official is not None:
            local = {**local, **{q["symbol"]: q for q in self._official.quotes(published)}}
        remote = [s for s in wanted if not is_internal(s)]
        found: dict[str, Row] = {}
        if remote:
            try:
                found = self._quotes.get_many(
                    remote, self._load_quotes, max_age=max_age, stale_ok=stale_ok
                )
            except ProviderError as exc:
                if not local:
                    raise
                log.warning("quotes failed, answering with imported symbols only: %s", exc)
        found = {**found, **local}
        return [found[sym] for sym in wanted if sym in found]

    def _fundamentals_ttl_for(self, row: Row) -> float:
        """Full TTL, or a short one for an answer whose filing dates could not be loaded."""
        if row.get(FILINGS_UNAVAILABLE):
            return min(self._fundamentals_ttl, self._fundamentals_partial_ttl)
        return self._fundamentals_ttl

    def _quote_ttl_for(self, row: Row) -> float:
        """Freshness of a quote by its session: closed markets barely change."""
        state = row.get("marketState")
        if state == "CLOSED":
            return self._closed_ttl_for(row)
        if state in _SESSION_STATES:
            return self._paced(self._session_ttl)
        return self._paced(self._quote_ttl)

    def _paced(self, ttl: float) -> float:
        """`ttl`, or the pacer's interval when that is longer."""
        if self._quote_pacer is None:
            return ttl
        return max(ttl, self._quote_pacer())

    def _closed_ttl_for(self, row: Row) -> float:
        """A closed market's quote is fresh until the next session opens, at most the
        closed TTL; without known hours (or when always open) just the closed TTL."""
        symbol = row.get("symbol")
        unknown = min(self._closed_ttl, UNKNOWN_HOURS_CLOSED_TTL_S)
        if self._session_lookup is None or not isinstance(symbol, str):
            return unknown
        now = self._utcnow()
        try:
            info = self._session_lookup(symbol.upper())
            hours = (
                TradingHours.from_symbol_info(info, now=now, max_age=self._metadata_max_age)
                if info is not None
                else None
            )
        except Exception:
            # Stored metadata is an optimisation here: never fail a quote over it.
            log.warning("session lookup failed for %s", symbol, exc_info=True)
            return unknown
        if hours is None:
            return unknown
        if hours.is_open(now):
            # CLOSED during the regular session (a halt, or a lagging upstream): the
            # market may reopen any moment.
            return self._paced(self._quote_ttl)
        until_open = (hours.next_open(now) - now).total_seconds()
        return min(self._closed_ttl, until_open)

    def _load_quotes(self, symbols: list[str]) -> BatchResult[str, Row]:
        rows = self._provider.quotes(symbols)
        # A symbol without a row is cached as unknown only when the provider says its
        # answer covered every symbol; otherwise it may merely have failed to load, and
        # is asked for again next time.
        confirmed = isinstance(rows, QuoteList) and rows.confirmed
        return BatchResult({q["symbol"].upper(): q for q in rows}, complete=confirmed)

    def extended_quotes(self, symbols: list[str], *, max_age: float | None = None) -> list[Row]:
        """Pre/post-market quote per known symbol, in request order.

        Raises `PartialQuotes` only when nothing at all can be returned.
        """
        wanted = [s for s in dict.fromkeys(s.upper() for s in symbols) if not is_internal(s)]
        if not wanted:
            return []
        found = self._extended.get_many(wanted, self._load_extended, max_age=max_age)
        return [found[sym] for sym in wanted if sym in found]

    def _load_extended(self, symbols: list[str]) -> BatchResult[str, Row]:
        try:
            rows = self._provider.extended_quotes(symbols)
        except PartialQuotes as exc:
            # A failed chunk is "unknown", never cached as absent; the rest answered.
            return BatchResult(
                {q["symbol"].upper(): q for q in exc.quotes},
                complete=True,
                failed=[s.upper() for s in exc.failed],
                error=exc,
            )
        # Every chunk answered: a symbol without a row does not exist upstream.
        return BatchResult({q["symbol"].upper(): q for q in rows}, complete=True)

    def events(self, symbol: str) -> Row:
        sym = _upstream_symbol(symbol, "events")
        return self._events.get(sym, lambda: self._provider.events(sym))

    def options(self, symbol: str, expiry: str | None) -> Row:
        """Option chain of `expiry` (None: the nearest) with its `summary`."""
        sym = _upstream_symbol(symbol, "options")

        def load() -> Row:
            chain = self._provider.options(sym, expiry)
            return {**chain, "summary": summarize(chain, datetime.now(UTC))}

        return self._options.get(f"{sym}|{expiry or ''}", load)

    def options_term(
        self,
        symbol: str,
        horizon_days: float,
        max_points: int = 12,
        *,
        now: datetime | None = None,
    ) -> Row:
        """Expected-move term structure: the ATM-IV move of up to `max_points` expiries within
        `horizon_days` (the nearest one at least). One call lists the expiries and brings the
        nearest chain; the others come through `options()`, so they share its per-expiry cache.
        An expiry that cannot be fetched lands in `failed` (`partial`); no more are requested
        after the upstream refused one. Raises the first error when no chain could be had."""
        now = now or datetime.now(UTC)
        first = self.options(symbol, None)
        chosen = select_expiries(first.get("expiries") or [], now, horizon_days, max_points)
        if not chosen:
            raise SymbolNotFound(symbol.upper())
        chains: dict[str, Row] = {}
        if first.get("expiry") in chosen:
            chains[first["expiry"]] = first
        todo = deque(e for e in chosen if e not in chains)
        failed: list[dict[str, str]] = []
        errors: list[ProviderError] = []
        if todo:
            pool = self._term_pool()
            pending: dict[Future[Row], str] = {}
            deadline = time.monotonic() + TERM_DEADLINE_S
            refused = False
            try:
                while True:
                    while (
                        todo
                        and not refused
                        and len(pending) < TERM_WORKERS
                        and time.monotonic() < deadline
                    ):
                        exp = todo.popleft()
                        ctx = contextvars.copy_context()
                        try:
                            fut = pool.submit(ctx.run, self.options, symbol, exp)
                        except RuntimeError:  # the service was retired meanwhile
                            pool = self._term_pool()
                            fut = pool.submit(ctx.run, self.options, symbol, exp)
                        pending[fut] = exp
                    if not pending:
                        break
                    done, _ = wait(
                        pending,
                        timeout=max(deadline - time.monotonic(), 0),
                        return_when=FIRST_COMPLETED,
                    )
                    if not done:
                        break
                    for fut in done:
                        exp = pending.pop(fut)
                        try:
                            chain = fut.result()
                        except ProviderError as exc:
                            log.warning("options term %s %s: %s", symbol, exp, exc)
                            errors.append(exc)
                            # Rate limits and an open outage breaker both mean: ask no more.
                            stop = isinstance(exc, (RateLimited, UpstreamUnavailable))
                            refused = refused or stop
                            failed.append(
                                {
                                    "expiry": exp,
                                    "reason": "rate limited"
                                    if isinstance(exc, RateLimited)
                                    else "upstream error",
                                }
                            )
                            continue
                        if chain.get("expiry") != exp:
                            # The upstream fell back to another expiry: it is no longer listed.
                            failed.append({"expiry": exp, "reason": "expiry no longer listed"})
                            continue
                        chains[exp] = chain
            finally:
                # Queued fetches are dropped; a running one finishes on its pool thread.
                for fut in pending:
                    fut.cancel()
            left = "not fetched after a refusal" if refused else "timed out"
            failed += [{"expiry": e, "reason": left} for e in [*pending.values(), *todo]]
        if not chains:
            if errors:
                raise errors[0]
            if failed:
                raise UpstreamUnavailable("options term structure unavailable")
            raise UpstreamUnavailable("options term structure timed out")
        points, skipped = term_structure(list(chains.values()), now)
        failed.sort(key=lambda f: f["expiry"])
        return {
            "symbol": first.get("symbol") or symbol.upper(),
            "spot": first.get("spot"),
            "asOf": int(now.timestamp()),
            "horizonDays": horizon_days,
            "partial": bool(failed),
            "expiries": points,
            "failed": failed,
            "skipped": skipped,
        }

    def news(self, symbol: str, limit: int) -> list[Row]:
        """Newest `limit` items. One fetch of at least `news_fetch_limit` items per symbol
        serves every smaller limit."""
        sym = _upstream_symbol(symbol, "news")
        fetch = max(limit, self._news_fetch_limit)
        cached = self._news.get(
            sym,
            lambda: _News(fetch, self._provider.news(sym, fetch)),
            swr=False,
            accept=lambda n: n.limit >= limit,
        )
        return cached.items[:limit]

    def fundamentals(self, symbol: str) -> Row:
        sym = _upstream_symbol(symbol, "fundamentals")
        return self._fundamentals.get(sym, lambda: self._provider.fundamentals(sym))
