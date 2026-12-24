import logging
import time
from collections.abc import Callable
from concurrent.futures import Executor
from contextlib import AbstractContextManager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import Engine
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..breadthns import is_breadth
from ..localns import is_local
from ..models import SymbolMeta
from ..namespaces import is_internal
from ..providers.base import MarketDataProvider, ProviderError, SymbolNotFound
from ..settings import Settings
from ..statsns import is_stats
from .breadth.store import BreadthStore
from .cache import SmartCache
from .cache_gate import CacheGate, CacheRetired
from .local import LocalStore
from .official.service import OfficialService
from .sessions import StoredInfo
from .stats import CacheStats
from .symbol_query import candidates, stands_in_for_spot

log = logging.getLogger(__name__)

# Default metadata TTL (`Settings.symbol_info_ttl_s`).
SYMBOL_TTL = timedelta(hours=24)
# Distinct search queries remembered (least recently used dropped first).
SEARCH_MAX_ENTRIES = 1024
# Rows fetched to confirm a guessed symbol, even when the caller wants fewer.
GUESS_MIN_ROWS = 5
# Added to the name of a future listed for a spot query (`xauusd`): the prices differ.
NOT_SPOT = " (USD futures, not spot)"
# Symbols whose metadata fetch is remembered (only "unknown" outcomes are kept long).
INFO_MAX_ENTRIES = 1024


@dataclass(frozen=True)
class _Search:
    """Results of one query as fetched: up to `limit` rows, best match first."""

    limit: int
    rows: list[dict[str, Any]]


class SymbolService:
    """Symbol metadata (persisted) and search (cached in memory, see `SmartCache`).
    Imported symbols (`LOCAL:...`) are answered from their own tables; searches list them
    beside the provider's matches, and so are the breadth series (`BREADTH:...`) and the official
    statistics (`STATS:...`)."""

    def __init__(
        self,
        engine: Engine,
        provider: MarketDataProvider,
        *,
        settings: Settings | None = None,
        stats: CacheStats | None = None,
        refresher: Executor | None = None,
        background: Callable[[], AbstractContextManager[object]] | None = None,
        clock: Callable[[], float] = time.monotonic,
        gate: CacheGate | None = None,
        generation: int = 0,
    ) -> None:
        self._engine = engine
        self._provider = provider
        self._local = LocalStore(engine)
        self._breadth = BreadthStore(engine)
        self._official = OfficialService.shared(engine)
        # With a gate, commits of this service stop once its `generation` is retired.
        self._gate = gate
        self._generation = generation
        self._stats = stats if stats is not None else CacheStats()
        s = settings if settings is not None else Settings()
        self._ttl = timedelta(seconds=s.symbol_info_ttl_s)
        self._search: SmartCache[str, _Search] = SmartCache(
            "search",
            ttl=s.search_ttl_s,
            stale_ttl=s.cache_stale_max_s,
            max_entries=SEARCH_MAX_ENTRIES,
            negative_ttl=s.cache_negative_ttl_s,
            stats=stats,
            clock=clock,
            refresher=refresher,
            background=background,
        )
        # Metadata itself is stored in the DB; this only remembers unknown symbols (and
        # merges concurrent fetches). A fetched value is stale at once (TTL 0).
        self._fetches: SmartCache[str, dict[str, Any]] = SmartCache(
            "symbol_info",
            ttl=0,
            stale_ttl=0,
            max_entries=INFO_MAX_ENTRIES,
            negative_ttl=s.cache_negative_ttl_s,
            stats=stats,
            clock=clock,
        )

    def clear_caches(self) -> int:
        """Drop the search results and the in-memory symbol-info entries; returns
        the number dropped. Stored symbol metadata (the DB) is not touched."""
        return self._search.clear() + self._fetches.clear()

    def info(self, symbol: str) -> dict[str, Any]:
        symbol = symbol.upper()
        if is_local(symbol):
            return self._local.info(symbol)
        if is_breadth(symbol):
            return self._breadth.info(symbol)
        if is_stats(symbol):
            return self._official.info(symbol)
        now = datetime.now(UTC)
        with Session(self._engine) as s:
            row = s.get(SymbolMeta, symbol)
            if row is not None:
                fetched = (
                    row.fetched_at if row.fetched_at.tzinfo else row.fetched_at.replace(tzinfo=UTC)
                )
                if now - fetched < self._ttl:
                    self._ensure_current()
                    return row.data
            try:
                data = self._fetches.get(
                    symbol, lambda: self._provider.symbol_info(symbol), swr=False
                )
            except SymbolNotFound:
                raise
            except ProviderError as exc:
                if row is None:
                    raise
                # Stale metadata beats an error; the next request tries again.
                log.warning("symbol info refresh failed for %s, serving cached: %s", symbol, exc)
                self._ensure_current()
                return row.data
            # An upsert, not merge(): concurrent first requests both miss the read above.
            insert = pg_insert if s.get_bind().dialect.name == "postgresql" else sqlite_insert
            stmt = insert(SymbolMeta).values(symbol=symbol, data=data, fetched_at=now)
            s.execute(
                stmt.on_conflict_do_update(
                    index_elements=["symbol"],
                    set_={"data": stmt.excluded.data, "fetched_at": stmt.excluded.fetched_at},
                )
            )
            self._commit(s)
            return data

    def _ensure_current(self) -> None:
        """Raise `CacheRetired` when this service's generation is retired: a row read after
        a switch wiped the cache is not this service's provider's."""
        if self._gate is not None and self._gate.generation != self._generation:
            self._stats.incr("symbols.retired_read")
            raise CacheRetired("symbols")

    def _commit(self, s: Session) -> None:
        """Commit the session's cache writes, unless this service's generation is retired:
        then roll back and raise `CacheRetired`."""
        if self._gate is None:
            s.commit()
            return
        with self._gate.writing(self._generation) as current:
            if current:
                s.commit()
                return
            s.rollback()
        self._stats.incr("symbols.retired_write")
        raise CacheRetired("symbols")

    def cached_info(self, symbol: str) -> StoredInfo | None:
        """Stored metadata of `symbol` whatever its age (`fetched_at` tells it), or None;
        never calls upstream."""
        if is_local(symbol):
            return self._local.cached_info(symbol)
        if is_breadth(symbol):
            return self._breadth.cached_info(symbol)
        if is_stats(symbol):
            return self._official.cached_info(symbol)
        with Session(self._engine) as s:
            row = s.get(SymbolMeta, symbol.upper())
            return None if row is None else StoredInfo(row.data, fetched_at=row.fetched_at)

    def search(self, query: str, limit: int) -> list[dict[str, Any]]:
        """Best `limit` matches. Queries differing in case or surrounding spaces share one
        entry, and one fetch serves every smaller limit; a larger one fetches again.
        A loosely typed symbol (`btcusd`, `bitcoin`) also lists what it means, see `_widen`.

        Imported symbols starting with the query come before the provider's matches, those
        merely containing it after. A query in one of the app's own namespaces never reaches the
        provider, and a failing provider search still answers with the imported matches."""
        text = query.strip()
        first, rest = self._local.search(text)
        b_first, b_rest = self._breadth.search(text)
        s_first, s_rest = self._official.search(text)
        first, rest = [*first, *b_first, *s_first], [*rest, *b_rest, *s_rest]
        if is_internal(text):
            return [*first, *rest][:limit]
        try:
            found = self._widen(text, self._provider_search(text, limit), limit)
        except ProviderError as exc:
            if not (first or rest):
                raise
            log.warning("symbol search failed, answering with imported symbols: %s", exc)
            found = []
        return [*first, *found, *rest][:limit]

    def _provider_search(self, text: str, limit: int) -> list[dict[str, Any]]:
        return self._search.get(
            text.casefold(),
            lambda: _Search(limit, self._provider.search(text, limit)),
            accept=lambda r: r.limit >= limit,
        ).rows[:limit]

    def _widen(self, text: str, rows: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
        """`rows` with the symbol `text` loosely means moved or added to the front: the first
        of `candidates` found in `rows` or by searching for it. A row whose ticker is exactly
        `text` stays ahead of it. A future listed for a spot price says so in its name. A
        failing confirmation leaves `rows` as they are."""
        for guess in candidates(text):
            hit = _row_of(rows, guess)
            if hit is None:
                try:
                    hit = _row_of(self._provider_search(guess, max(limit, GUESS_MIN_ROWS)), guess)
                except ProviderError as exc:
                    log.info("could not confirm %s for search %r: %s", guess, text, exc)
                    return rows
            if hit is not None:
                exact = _row_of(rows, text.upper())
                first = [hit] if exact is None else [exact, hit]
                rest = [r for r in rows if r not in first]
                if stands_in_for_spot(text):
                    # A copy: the row itself is cached for every query.
                    first[-1] = {**hit, "name": f"{hit.get('name') or guess}{NOT_SPOT}"}
                return [*first, *rest][:limit]
        return rows


def _row_of(rows: list[dict[str, Any]], symbol: str) -> dict[str, Any] | None:
    return next((r for r in rows if str(r.get("symbol", "")).upper() == symbol), None)
