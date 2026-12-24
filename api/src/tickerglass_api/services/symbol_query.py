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
}

#: Commodity names (English and German) and the future that stands for each. Unlike `_NAMES`
#: they may carry the words of `_COMMODITY`: `gold futures`, `spot gold`, `Goldpreis`.
_COMMODITIES = {
    "gold": "GC=F",
    "xau": "GC=F",
    "silver": "SI=F",
    "silber": "SI=F",
    "xag": "SI=F",
    "platinum": "PL=F",
    "platin": "PL=F",
    "xpt": "PL=F",
    "palladium": "PA=F",
    "xpd": "PA=F",
    "copper": "HG=F",
    "kupfer": "HG=F",
    "oil": "CL=F",
    "oel": "CL=F",
    "crude": "CL=F",
    "crudeoil": "CL=F",
    "rohoel": "CL=F",
    "wti": "CL=F",
    "brent": "BZ=F",
    "naturalgas": "NG=F",
    "erdgas": "NG=F",
}
_METAL_CODES = frozenset({"xau", "xag", "xpt", "xpd"})
_COMMODITY = re.compile(
    rf"(spot)?({'|'.join(sorted(_COMMODITIES, key=len, reverse=True))})"
    r"((?:spot|futures?|price|preis|kurs|cfd|usd|eur)*)x?"
)

_FIAT_CODES = "USD EUR GBP JPY CHF CAD AUD NZD TRY CNY HKD SEK NOK DKK PLN ZAR MXN INR SGD KRW BRL"
_FIAT = frozenset(_FIAT_CODES.split())
#: Quote currencies recognised at the end of a pair, longest first.
_QUOTES = ("USDT", "USDC", *sorted(_FIAT), "BTC", "ETH")
_STABLE = ("USDT", "USDC")

_NOT_ALNUM = re.compile(r"[^a-z0-9]")
_SEPARATED = re.compile(r"([A-Z0-9]{2,10})(?:\s*[-/_:]\s*|\s+)([A-Z]{3,4})")
_COMPACT = re.compile(rf"([A-Z0-9]{{2,6}}?)({'|'.join(_QUOTES)})")
#: A continuous contract as other platforms write it: `GC1!`.
_CONTINUOUS = re.compile(r"([A-Z]{1,3})[12]!")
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


def _squash(query: str) -> str:
    """`query` without case, spaces or punctuation, umlauts written out."""
    text = query.casefold()
    for umlaut, plain in (("ä", "ae"), ("ö", "oe"), ("ü", "ue")):
        text = text.replace(umlaut, plain)
    return _NOT_ALNUM.sub("", text)


def _commodity(query: str) -> tuple[str, bool] | None:
    """The future a commodity name means, and whether the query asked for the spot price."""
    match = _COMMODITY.fullmatch(_squash(query))
    if match is None:
        return None
    before, name, after = match[1], match[2], match[3]
    if name in _METAL_CODES and not (before or after):
        return None  # `XAU` alone is a ticker of its own
    spot = bool(before) or name in _METAL_CODES or "spot" in after or "cfd" in after
    return _COMMODITIES[name], spot


def stands_in_for_spot(query: str) -> bool:
    """Whether `query` asks for a spot price (`xauusd`, `spot gold`) and `candidates` answers
    with a future, whose price differs."""
    found = _commodity(query)
    return found is not None and found[1]


def candidates(query: str) -> list[str]:
    """Canonical symbols `query` may mean, most likely first; never the query as typed."""
    text = query.strip().upper()
    named = _NAMES.get(_squash(query))
    commodity = _commodity(query)
    if named is not None:
        found = [named]
    elif commodity is not None:
        found = [commodity[0]]
    elif match := _CONTINUOUS.fullmatch(text):
        found = [f"{match[1]}=F"]
    elif (match := _SEPARATED.fullmatch(text)) and match[2] in _QUOTES:
        found = _pair(match[1], match[2])
    elif match := _SHARE_CLASS.fullmatch(text):
        found = [f"{match[1]}-{match[2]}"]
    elif match := _COMPACT.fullmatch(text):
        found = _pair(match[1], match[2])
    else:
        found = []
    return [symbol for symbol in found if symbol != text]
