"""Loose search text read as canonical (Yahoo-style) symbols: `btcusd` and `btc usd` mean
`BTC-USD`, `eurusd` means `EURUSD=X`, `brk.b` means `BRK-B`, `bitcoin` means `BTC-USD`.

These are guesses: `SymbolService` only offers one the active provider's search confirms."""

import re

from ..providers.crypto.base import canonical_asset

#: Names people type instead of a ticker, keyed without spaces or punctuation.
_NAMES = {
    # crypto
    "bitcoin": "BTC-USD",
    "ethereum": "ETH-USD",
    "ether": "ETH-USD",
    "solana": "SOL-USD",
    "ripple": "XRP-USD",
    "dogecoin": "DOGE-USD",
    "cardano": "ADA-USD",
    "litecoin": "LTC-USD",
    "polkadot": "DOT-USD",
    "avalanche": "AVAX-USD",
    "chainlink": "LINK-USD",
    # indices
    "sp500": "^GSPC",
    "spx": "^GSPC",
    "nasdaq": "^IXIC",
    "nasdaq100": "^NDX",
    "ndx": "^NDX",
    "dow": "^DJI",
    "dowjones": "^DJI",
    "russell2000": "^RUT",
    "vix": "^VIX",
    "dax": "^GDAXI",
    "ftse": "^FTSE",
    "ftse100": "^FTSE",
    "nikkei": "^N225",
    "nikkei225": "^N225",
    "bist100": "XU100.IS",
    "xu100": "XU100.IS",
    # commodity futures
    "gold": "GC=F",
    "xauusd": "GC=F",
    "silver": "SI=F",
    "xagusd": "SI=F",
    "oil": "CL=F",
    "crudeoil": "CL=F",
    "wti": "CL=F",
    "brent": "BZ=F",
    "naturalgas": "NG=F",
}

_FIAT_CODES = "USD EUR GBP JPY CHF CAD AUD NZD TRY CNY HKD SEK NOK DKK PLN ZAR MXN INR SGD KRW BRL"
_FIAT = frozenset(_FIAT_CODES.split())
#: Quote currencies recognised at the end of a pair, longest first.
_QUOTES = ("USDT", "USDC", *sorted(_FIAT), "BTC", "ETH")
_STABLE = ("USDT", "USDC")

_NOT_ALNUM = re.compile(r"[^a-z0-9]")
_SEPARATED = re.compile(r"([A-Z0-9]{2,10})(?:\s*[-/_:]\s*|\s+)([A-Z]{3,4})")
_COMPACT = re.compile(rf"([A-Z0-9]{{2,6}}?)({'|'.join(_QUOTES)})")
_SHARE_CLASS = re.compile(r"([A-Z]{1,5})\.([A-Z])")


def _pair(base: str, quote: str) -> list[str]:
    base, quote = canonical_asset(base), canonical_asset(quote)
    if base == quote:
        return []
    if base in _FIAT and quote in _FIAT:
        return [f"{base}{quote}=X"]
    found = [f"{base}-{quote}"]
    if quote in _STABLE:
        found.append(f"{base}-USD")  # for a provider that lists no stablecoin pair
    return found


def candidates(query: str) -> list[str]:
    """Canonical symbols `query` may mean, most likely first; never the query as typed."""
    text = query.strip().upper()
    named = _NAMES.get(_NOT_ALNUM.sub("", query.casefold()))
    if named is not None:
        found = [named]
    elif (match := _SEPARATED.fullmatch(text)) and match[2] in _QUOTES:
        found = _pair(match[1], match[2])
    elif match := _SHARE_CLASS.fullmatch(text):
        found = [f"{match[1]}-{match[2]}"]
    elif match := _COMPACT.fullmatch(text):
        found = _pair(match[1], match[2])
    else:
        found = []
    return [symbol for symbol in found if symbol != text]
