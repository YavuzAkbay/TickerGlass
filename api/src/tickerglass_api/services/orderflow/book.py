"""The local order book of one venue, and the checksum that guards Kraken's."""

import zlib
from bisect import bisect_left, bisect_right, insort
from collections.abc import Iterable, Iterator
from decimal import Decimal

from .types import Level, bucket


class Side:
    """One side: price -> size, with the prices kept sorted ascending."""

    def __init__(self, *, bids: bool) -> None:
        self.bids = bids
        self.sizes: dict[float, float] = {}
        self._prices: list[float] = []

    def load(self, levels: Iterable[Level]) -> None:
        self.sizes = {p: s for p, s in levels if s > 0 and p > 0}
        self._prices = sorted(self.sizes)

    def set(self, price: float, size: float) -> None:
        if size > 0:
            if price <= 0:
                return
            if price not in self.sizes:
                insort(self._prices, price)
            self.sizes[price] = size
        elif self.sizes.pop(price, None) is not None:
            del self._prices[bisect_left(self._prices, price)]

    def truncate(self, depth: int) -> None:
        """Drop everything beyond the best `depth` levels."""
        extra = len(self._prices) - depth
        if extra <= 0:
            return
        if self.bids:
            gone, self._prices = self._prices[:extra], self._prices[extra:]
        else:
            gone, self._prices = self._prices[-extra:], self._prices[:-extra]
        for price in gone:
            del self.sizes[price]

    def groups(self, step: float, factor: float, limit: int) -> Iterator[tuple[int, float]]:
        """(group index, total size) of the first `limit` price groups, best first, of prices
        times `factor` grouped like `types.bucket`. Sums slices: no work per level."""
        prices, size_of = self._prices, self.sizes.__getitem__
        low, high = 0, len(prices)
        for _ in range(limit):
            if low >= high:
                return
            price = prices[high - 1] if self.bids else prices[low]
            index = bucket(price * factor, step)
            slack = max(1e-9, abs(index) * 1e-12)
            if self.bids:
                start = min(bisect_left(prices, (index - slack) * step / factor, 0, high), high - 1)
                yield index, sum(map(size_of, prices[start:high]))
                high = start
            else:
                bound = (index + 1 - slack) * step / factor
                end = max(bisect_left(prices, bound, low), low + 1)
                yield index, sum(map(size_of, prices[low:end]))
                low = end

    def size_to(self, price: float) -> float:
        """The total size from the touch up to and including `price`."""
        if self.bids:
            part = self._prices[bisect_left(self._prices, price) :]
        else:
            part = self._prices[: bisect_right(self._prices, price)]
        return sum(map(self.sizes.__getitem__, part))

    def __len__(self) -> int:
        return len(self._prices)

    def best(self) -> float | None:
        if not self._prices:
            return None
        return self._prices[-1] if self.bids else self._prices[0]

    def worst(self) -> float | None:
        if not self._prices:
            return None
        return self._prices[0] if self.bids else self._prices[-1]

    def __iter__(self) -> Iterator[Level]:
        """Levels best first."""
        sizes = self.sizes
        for price in reversed(self._prices) if self.bids else iter(self._prices):
            yield price, sizes[price]


class Book:
    """`bid_floor` / `ask_ceiling` are how far from the touch the book is known to be complete
    (None: all of it). Levels beyond them are real but possibly not all there."""

    def __init__(self) -> None:
        self.bids = Side(bids=True)
        self.asks = Side(bids=False)
        self.bid_floor: float | None = None
        self.ask_ceiling: float | None = None

    def load(self, bids: Iterable[Level], asks: Iterable[Level]) -> None:
        self.bids.load(bids)
        self.asks.load(asks)

    def apply(self, bids: Iterable[Level], asks: Iterable[Level]) -> None:
        for price, size in bids:
            self.bids.set(price, size)
        for price, size in asks:
            self.asks.set(price, size)

    def capped(self, depth: int) -> None:
        """A feed of the best `depth` levels: cut to it, and what is known ends at the worst
        level of a full side."""
        self.bids.truncate(depth)
        self.asks.truncate(depth)
        self.bid_floor = self.bids.worst() if len(self.bids) >= depth else None
        self.ask_ceiling = self.asks.worst() if len(self.asks) >= depth else None

    def crossed(self) -> bool:
        bid, ask = self.bids.best(), self.asks.best()
        return bid is not None and ask is not None and bid > ask


def checksum_text(value: str) -> str:
    """A price or quantity as Kraken's checksum spells it: the number as sent (never in
    exponent form), without the point and leading zeros."""
    if "e" in value or "E" in value:
        value = format(Decimal(value), "f")
    return value.replace(".", "").lstrip("0")


def kraken_checksum(asks: Iterable[str], bids: Iterable[str]) -> int:
    """CRC32 of the top ten asks (lowest first) then bids (highest first), each level as
    `checksum_text(price) + checksum_text(qty)`."""
    return zlib.crc32(("".join(asks) + "".join(bids)).encode())
