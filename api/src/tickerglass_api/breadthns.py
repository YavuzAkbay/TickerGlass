"""The namespace of market-breadth series, `BREADTH:<UNIVERSE>.<METRIC>` (docs/breadth.md).
Anything with the prefix belongs to this instance and never reaches an upstream provider,
whether or not the rest of it names a stored series."""

import re

BREADTH_PREFIX = "BREADTH:"
MAX_BREADTH_SYMBOL_LEN = 32
#: A full breadth symbol, upper case: universe and metric are letters and digits.
_BREADTH_SYMBOL = re.compile(r"BREADTH:([A-Z0-9]+)\.([A-Z0-9]+)")

#: Metrics, in display order.
METRICS = (
    "ABOVE20",
    "ABOVE50",
    "ABOVE200",
    "HIGHS",
    "LOWS",
    "NHNL",
    "ADV",
    "DEC",
    "NETADV",
    "ADLINE",
    "MCO",
)


def is_breadth(symbol: str) -> bool:
    """True for every symbol in the breadth namespace, in any case."""
    return symbol.strip().upper().startswith(BREADTH_PREFIX)


def parse_breadth(symbol: str) -> tuple[str, str] | None:
    """`(universe, metric)` of a well-formed breadth symbol (any case), else None. Does not
    check that the universe or the metric exists."""
    text = symbol.strip().upper()
    if len(text) > MAX_BREADTH_SYMBOL_LEN:
        return None
    m = _BREADTH_SYMBOL.fullmatch(text)
    return (m.group(1), m.group(2)) if m else None


def is_breadth_symbol(symbol: str) -> bool:
    """True for a well-formed breadth symbol (upper case)."""
    return symbol == symbol.upper() and parse_breadth(symbol) is not None


def breadth_symbol(universe: str, metric: str) -> str:
    return f"{BREADTH_PREFIX}{universe}.{metric}"
