"""Which pairs each exchange lists (cached), and which one serves a symbol."""

import asyncio
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field

from ...providers.base import ProviderError, ProviderNotConfigured
from .types import USD_LIKE
from .venues.base import Pair, Venue

log = logging.getLogger(__name__)

TTL_S = 6 * 3600.0
RETRY_S = 60.0


class MarketsUnavailable(Exception):
    """The message is a plain sentence."""


@dataclass
class _Entry:
    pairs: dict[tuple[str, str], str] | None = None
    loaded: float = 0.0
    failed: float = 0.0
    reason: str = ""
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class Markets:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self.clock = clock
        self._entries: dict[str, _Entry] = {}

    async def pairs(self, venue: Venue) -> dict[tuple[str, str], str]:
        entry = self._entries.setdefault(venue.id, _Entry())
        async with entry.lock:
            now = self.clock()
            if entry.pairs is not None and now - entry.loaded < TTL_S:
                return entry.pairs
            if entry.failed and now - entry.failed < RETRY_S:
                if entry.pairs is not None:
                    return entry.pairs
                raise MarketsUnavailable(entry.reason)
            try:
                entry.pairs = await asyncio.to_thread(venue.load_markets)
            except (ProviderError, KeyError, TypeError, ValueError, AttributeError) as exc:
                entry.failed = now
                entry.reason = (
                    f"{venue.name} refused the request: it may block this region"
                    if isinstance(exc, ProviderNotConfigured)
                    else f"{venue.name} cannot be reached"
                )
                log.warning("order flow %s: no market list (%s)", venue.id, type(exc).__name__)
                if entry.pairs is None:
                    raise MarketsUnavailable(entry.reason) from None
                return entry.pairs
            entry.loaded, entry.failed = now, 0.0
            return entry.pairs


#: Exchanges whose USD pairs are side markets with a tiny part of the volume (Binance BTCUSD
#: traded 0.06% of BTCUSDT on 2026-12-31, Bybit's 0.5%): a USD request uses their USDT pair.
THIN_USD = frozenset({"binance", "bybit"})


def quote_order(quote: str, venue: str = "") -> list[str]:
    """The quotes that serve a symbol on an exchange, best first: the requested one, then USD,
    USDT, USDC (on a `THIN_USD` exchange a USD request takes USD last); a quote outside those
    only itself."""
    if quote not in USD_LIKE:
        return [quote]
    if quote == "USD" and venue in THIN_USD:
        return ["USDT", "USDC", "USD"]
    return [quote, *(q for q in USD_LIKE if q != quote)]


def choose_pair(
    pairs: dict[tuple[str, str], str], base: str, quote: str, venue: str = ""
) -> Pair | None:
    """The pair of `quote_order` the exchange lists."""
    order = quote_order(quote, venue)
    for candidate in order:
        ident = pairs.get((base, candidate))
        if ident is not None:
            return Pair(base, candidate, ident)
    return None
