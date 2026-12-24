"""The namespace of official statistics, `STATS:<AREA>.<SERIES>` (docs/statistics.md). Anything
with the prefix is answered by `services.official` and never reaches the market data provider,
whether or not the rest of it names a known series."""

import re

STATS_PREFIX = "STATS:"
MAX_STATS_SYMBOL_LEN = 32
#: A full statistics symbol, upper case: a two-letter area and a series word.
_STATS_SYMBOL = re.compile(r"STATS:([A-Z]{2})\.([A-Z]+)")


def is_stats(symbol: str) -> bool:
    """True for every symbol in the statistics namespace, in any case."""
    return symbol.strip().upper().startswith(STATS_PREFIX)


def parse_stats(symbol: str) -> tuple[str, str] | None:
    """`(area, series)` of a well-formed statistics symbol (any case), else None. Does not
    check that the area or the series exists."""
    text = symbol.strip().upper()
    if len(text) > MAX_STATS_SYMBOL_LEN:
        return None
    m = _STATS_SYMBOL.fullmatch(text)
    return (m.group(1), m.group(2)) if m else None


def is_stats_symbol(symbol: str) -> bool:
    """True for a well-formed statistics symbol (upper case)."""
    return symbol == symbol.upper() and parse_stats(symbol) is not None


def stats_symbol(area: str, series: str) -> str:
    return f"{STATS_PREFIX}{area}.{series}"
