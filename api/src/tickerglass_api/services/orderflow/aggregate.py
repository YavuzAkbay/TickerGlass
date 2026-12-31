"""Several venues' books as one: converted to the requested quote, grouped by price, totalled.

A venue's *reach* on a side is how far its book is known to be complete. Rows not reached by
every venue are marked (`full` 0). Imbalance and share count `HEADLINE_RANGE` each side of the
mid, narrowed to the range all of them cover, whatever rows are asked for."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from .book import Book
from .types import nice_step, row_price

#: Each side of the mid, as a part of it: what imbalance and share are counted over.
HEADLINE_RANGE = 0.005


@dataclass
class VenueBook:
    id: str
    book: Book
    #: Price multiplier into the requested quote.
    factor: float = 1.0


def step_choices(mid: float) -> list[float]:
    """The groupings offered around a price."""
    out: list[float] = []
    step = nice_step(mid * 4e-6)
    while step <= mid * 6e-3 and len(out) < 12:
        out.append(step)
        step = nice_step(step * 1.5)
    return out or [nice_step(mid * 1e-4)]


def auto_step(mid: float) -> float:
    return nice_step(mid * 8e-5)


def _side_rows(venues: Sequence[VenueBook], step: float, levels: int, bids: bool) -> list[Any]:
    """[[row index, size, mask, {venue index: size}]] best first."""
    total: dict[int, list[float]] = {}
    for i, venue in enumerate(venues):
        side = venue.book.bids if bids else venue.book.asks
        for index, size in side.groups(step, venue.factor, levels):
            row = total.get(index)
            if row is None:
                row = total[index] = [0.0] * len(venues)
            row[i] += size
    return sorted(total.items(), reverse=bids)[:levels]


def aggregate(venues: Sequence[VenueBook], *, step: float | None, levels: int) -> dict[str, Any]:
    """The fields of a `book` frame (all but `type`, `symbol` and `t`). Venues with an empty
    side still count; `venues` must be the live ones only."""
    best_bid: tuple[float, float, str] | None = None
    best_ask: tuple[float, float, str] | None = None
    spread: tuple[float, str] | None = None
    for v in venues:
        bid, ask = v.book.bids.best(), v.book.asks.best()
        if bid is not None and (best_bid is None or bid * v.factor > best_bid[0]):
            best_bid = (bid * v.factor, v.book.bids.sizes[bid], v.id)
        if ask is not None and (best_ask is None or ask * v.factor < best_ask[0]):
            best_ask = (ask * v.factor, v.book.asks.sizes[ask], v.id)
        if bid is not None and ask is not None:
            value = max(0.0, (ask - bid) * v.factor)
            if spread is None or value < spread[0]:
                spread = (value, v.id)
    touches = [t[0] for t in (best_bid, best_ask) if t is not None]
    mid = sum(touches) / len(touches) if touches else None
    step = step or auto_step(mid or 1.0)
    floors = [None if v.book.bid_floor is None else v.book.bid_floor * v.factor for v in venues]
    ceilings = [
        None if v.book.ask_ceiling is None else v.book.ask_ceiling * v.factor for v in venues
    ]
    out: dict[str, Any] = {}
    for key, bids in (("bids", True), ("asks", False)):
        rows = []
        for index, sizes in _side_rows(venues, step, levels, bids):
            low, high = row_price(index, step), row_price(index + 1, step)
            mask = 0
            for i, size in enumerate(sizes):
                if size > 0:
                    mask |= 1 << i
            if bids:
                full = all(f is None or f <= low + step * 1e-6 for f in floors)
            else:
                full = all(c is None or c >= high - step * 1e-6 for c in ceilings)
            rows.append([low, round(sum(sizes), 8), mask, int(full)])
        out[key] = rows
    imbalance = None
    near = [0.0] * len(venues)
    if mid is not None and venues:
        reach = mid * HEADLINE_RANGE
        reach = min([reach] + [mid - f for f in floors if f is not None])
        reach = min([reach] + [c - mid for c in ceilings if c is not None])
        if reach > 0:
            bought = sold = 0.0
            for i, v in enumerate(venues):
                below = v.book.bids.size_to((mid - reach) / v.factor)
                above = v.book.asks.size_to((mid + reach) / v.factor)
                bought, sold, near[i] = bought + below, sold + above, below + above
            if bought + sold > 0:
                imbalance = (bought - sold) / (bought + sold)
    total = sum(near)
    return {
        "step": step,
        "steps": step_choices(mid) if mid else [step],
        "venues": [v.id for v in venues],
        **out,
        "best": {
            "bid": None
            if best_bid is None
            else {"price": round(best_bid[0], 10), "size": best_bid[1], "venue": best_bid[2]},
            "ask": None
            if best_ask is None
            else {"price": round(best_ask[0], 10), "size": best_ask[1], "venue": best_ask[2]},
        },
        "spread": None if spread is None else {"value": round(spread[0], 10), "venue": spread[1]},
        "mid": None if mid is None else round(mid, 10),
        "imbalance": imbalance,
        "share": {v.id: near[i] / total if total else 0.0 for i, v in enumerate(venues)},
    }
