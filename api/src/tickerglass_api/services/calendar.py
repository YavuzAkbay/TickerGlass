"""Market-wide calendar: upcoming earnings and ex-dividend dates read from the stored
screener fundamentals (nightly quote-extras pass). Database only; never calls the provider.

Scope is the user's watchlists or a screener class (`stocks`, `etfs`, ...). Dates are what the
provider reported at the last fundamentals run, so an earnings date may be an estimate.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import ScreenerFundamental, ScreenerSymbol, Watchlist

CalendarKind = Literal["earnings", "dividend"]
CLASSES = ("stocks", "etfs", "crypto", "commodities")
MAX_ITEMS = 500


@dataclass(frozen=True)
class CalendarItem:
    symbol: str
    name: str
    kind: CalendarKind
    #: Unix seconds UTC.
    t: int
    mcap: float | None
    #: Dividend yield in percent (dividend rows only).
    yield_pct: float | None = None


def watchlist_symbols(session: Session) -> list[str]:
    """Every symbol of the (owner-scoped) session's watchlists, upper case, de-duplicated."""
    seen: dict[str, None] = {}
    for items in session.scalars(select(Watchlist.items)):
        for it in items or []:
            if isinstance(it, dict) and it.get("type") == "symbol":
                sym = it.get("symbol")
                if isinstance(sym, str) and sym:
                    seen[sym.upper()] = None
    return list(seen)


def calendar_items(
    session: Session,
    *,
    start: int,
    end: int,
    kinds: frozenset[str],
    scope: str,
    limit: int = MAX_ITEMS,
    symbols: Sequence[str] | None = None,
) -> list[CalendarItem]:
    """Items with `start <= t < end`, soonest first (ties: larger market cap first). `symbols`
    (scope `watchlists` only) replaces the watchlists as the symbol set."""
    f = ScreenerFundamental
    q = (
        select(f, ScreenerSymbol.name)
        .join(ScreenerSymbol, ScreenerSymbol.symbol == f.symbol)
        .where(ScreenerSymbol.tombstoned_at.is_(None))
    )
    if scope == "watchlists":
        wanted = list(symbols) if symbols is not None else watchlist_symbols(session)
        if not wanted:
            return []
        q = q.where(f.symbol.in_(wanted))
    else:
        q = q.where(ScreenerSymbol.cls == scope)
    out: list[CalendarItem] = []
    for row, name in session.execute(q):
        e, d = row.next_earnings_ts, row.ex_dividend_ts
        if "earnings" in kinds and e is not None and start <= e < end:
            out.append(CalendarItem(row.symbol, name, "earnings", e, row.mcap))
        if "dividend" in kinds and d is not None and start <= d < end:
            out.append(CalendarItem(row.symbol, name, "dividend", d, row.mcap, row.div_yield_pct))
    out.sort(key=lambda i: (i.t, -(i.mcap or 0.0), i.symbol, i.kind))
    return out[:limit]


def window(now: datetime, days: int) -> tuple[int, int]:
    """`[start of yesterday UTC, +days)`: yesterday stays so a report from this morning shows."""
    midnight = now.astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    start = int(midnight.timestamp()) - 86_400
    return start, start + (days + 1) * 86_400
