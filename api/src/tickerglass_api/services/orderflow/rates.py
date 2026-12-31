"""Live USDT and USDC rates in USD (Kraken). A rate older than `MAX_AGE_S` is no rate."""

import asyncio
import logging
import time
from collections.abc import Callable

from ...providers.base import ProviderError
from ...providers.http import JsonHttp, Send

log = logging.getLogger(__name__)

MAX_AGE_S = 120.0
REFRESH_S = 10.0
#: Kraken's result keys.
_KEYS = {"USDT": "USDTZUSD", "USDC": "USDCUSD"}


class Rates:
    def __init__(self, send: Send | None = None, clock: Callable[[], float] = time.monotonic):
        self.http = JsonHttp("https://api.kraken.com", send=send, timeout_s=8, provider="kraken")
        self.clock = clock
        self._rates: dict[str, tuple[float, float]] = {}
        self._tried = float("-inf")
        self._lock = asyncio.Lock()

    def set(self, quote: str, value: float) -> None:
        self._rates[quote] = (value, self.clock())

    def usd(self, quote: str) -> float | None:
        """The USD value of one unit of `quote`; None when unknown or stale. Quotes outside the
        USD family count as 1 (they only ever match themselves)."""
        if quote not in _KEYS:
            return 1.0
        found = self._rates.get(quote)
        if found is None or self.clock() - found[1] > MAX_AGE_S:
            return None
        return found[0]

    def last(self, quote: str) -> float | None:
        """`usd`, however old: for minutes already traded, not for what is on screen."""
        if quote not in _KEYS:
            return 1.0
        found = self._rates.get(quote)
        return None if found is None else found[0]

    def past_factor(
        self, venue_quote: str, quote: str, recorded: float | None = None
    ) -> float | None:
        """`factor` for trades already made, from the rate saved with them or the last one
        seen; None only when a needed rate was never known."""
        if venue_quote == quote:
            return 1.0
        have = recorded or self.last(venue_quote)
        want = self.last(quote)
        return None if have is None or not want else have / want

    def factor(self, venue_quote: str, quote: str) -> float | None:
        """What a price in `venue_quote` is multiplied by to be one in `quote`."""
        if venue_quote == quote:
            return 1.0
        have, want = self.usd(venue_quote), self.usd(quote)
        return None if have is None or not want else have / want

    async def refresh(self) -> None:
        """Fetch when the last try is `REFRESH_S` old; failures leave the old values to age."""
        async with self._lock:
            if self.clock() - self._tried < REFRESH_S:
                return
            self._tried = self.clock()
            try:
                body = await asyncio.to_thread(
                    self.http.get, "/0/public/Ticker", {"pair": "USDTZUSD,USDCUSD"}
                )
                result = body["result"]
                for quote, key in _KEYS.items():
                    mid = (float(result[key]["a"][0]) + float(result[key]["b"][0])) / 2
                    if mid > 0:
                        self.set(quote, mid)
            except (ProviderError, KeyError, TypeError, ValueError, IndexError) as exc:
                log.warning("currency rates unavailable: %s", type(exc).__name__)
