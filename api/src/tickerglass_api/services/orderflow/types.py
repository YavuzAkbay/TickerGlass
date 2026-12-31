"""Records shared by the order flow venues, sources, aggregator and recorder."""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

#: Aggressor side: +1 bought (lifted the ask), -1 sold (hit the bid).
Side = Literal[1, -1]
VenueState = Literal["live", "connecting", "stale", "unavailable", "off"]
#: A book level: price, size.
Level = tuple[float, float]

#: Quotes that count as one market.
USD_LIKE = ("USD", "USDT", "USDC")


@dataclass(frozen=True)
class Trade:
    time_ms: int
    price: float
    size: float
    side: Side
    #: The venue's trade id (for de-duplication across reconnects); "" when it has none.
    id: str = ""


@dataclass(frozen=True)
class BookSnapshot:
    """A full book (any order). What stock sources deliver."""

    bids: Sequence[Level]
    asks: Sequence[Level]


@dataclass(frozen=True)
class BookDelta:
    """Absolute new sizes of changed levels (size 0 removes one)."""

    bids: Sequence[Level]
    asks: Sequence[Level]


@dataclass(frozen=True)
class FlowCapabilities:
    depth: bool
    trades: bool

    def as_dict(self) -> dict[str, bool]:
        return {"depth": self.depth, "trades": self.trades}


def nice_step(value: float) -> float:
    """The smallest of 1, 2, 5 x 10^k that is at least `value`."""
    if not value > 0 or not math.isfinite(value):
        return 1e-8
    exp = math.floor(math.log10(value))
    for mult in (1, 2, 5, 10):
        step = mult * 10.0**exp
        if step >= value * (1 - 1e-9):
            return round(step, 12)
    return round(10.0 ** (exp + 1), 12)


def bucket(price: float, step: float) -> int:
    """The index of the group `price` falls in: `floor(price / step)`, forgiving float error."""
    q = price / step
    return math.floor(q + max(1e-9, abs(q) * 1e-12))


def row_price(index: int, step: float) -> float:
    return round(index * step, 10)
