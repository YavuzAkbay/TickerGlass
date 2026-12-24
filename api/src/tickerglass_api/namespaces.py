"""The symbols TickerGlass answers itself (`LOCAL:`, `BREADTH:`, `STATS:`), which must never
reach the market data provider."""

from .breadthns import is_breadth
from .localns import is_local
from .statsns import is_stats


def is_internal(symbol: str) -> bool:
    """True for every symbol in one of the app's own namespaces, in any case."""
    return is_local(symbol) or is_breadth(symbol) or is_stats(symbol)
