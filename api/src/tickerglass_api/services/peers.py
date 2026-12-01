"""Peers of a symbol: stocks of the same industry (else sector) from the stored screener
fundamentals, nearest market cap first. Database only; never calls the provider.

Peers exist only for symbols the screener tracks and has fetched `info` for (sector and
industry come from the weekly pass), so a fresh install has none until it has run.
"""

import math
from dataclasses import dataclass
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import ScreenerFundamental, ScreenerSnapshot, ScreenerSymbol

Basis = Literal["industry", "sector"]
#: Fewer same-industry peers than this fall back to the whole sector.
MIN_INDUSTRY_PEERS = 3


@dataclass(frozen=True)
class PeerRow:
    symbol: str
    name: str
    mcap: float | None
    pe: float | None
    fwd_pe: float | None
    div_yield: float | None
    perf1y: float | None
    chg1d: float | None
    self: bool = False


@dataclass(frozen=True)
class Peers:
    symbol: str
    sector: str | None
    industry: str | None
    basis: Basis | None
    rows: list[PeerRow]


def _row(f: ScreenerFundamental, name: str, snap: ScreenerSnapshot | None, me: bool) -> PeerRow:
    return PeerRow(
        symbol=f.symbol,
        name=name,
        mcap=f.mcap,
        pe=f.pe,
        fwd_pe=f.fwd_pe,
        div_yield=f.div_yield_pct,
        perf1y=snap.perf_1y if snap else None,
        chg1d=snap.chg1d_pct if snap else None,
        self=me,
    )


def _distance(mcap: float | None, own: float | None) -> tuple[int, float]:
    """Sort key: rows with a market cap first, nearest (in ratio) to `own` first."""
    if mcap is None or mcap <= 0:
        return (1, 0.0)
    if own is None or own <= 0:
        return (0, -mcap)  # no anchor: biggest first
    return (0, abs(math.log(mcap / own)))


def find_peers(session: Session, symbol: str, limit: int) -> Peers:
    sym = symbol.upper()
    q = (
        select(ScreenerFundamental, ScreenerSymbol.name, ScreenerSnapshot)
        .join(ScreenerSymbol, ScreenerSymbol.symbol == ScreenerFundamental.symbol)
        .outerjoin(ScreenerSnapshot, ScreenerSnapshot.symbol == ScreenerFundamental.symbol)
        .where(ScreenerSymbol.tombstoned_at.is_(None), ScreenerSymbol.cls == "stocks")
    )
    rows = session.execute(q).all()
    mine = next((r for r in rows if r[0].symbol == sym), None)
    if mine is None or not mine[0].sector:
        return Peers(sym, None, None, None, [])
    fund = mine[0]
    others = [r for r in rows if r[0].symbol != sym]
    basis: Basis = "industry"
    pool = [r for r in others if fund.industry and r[0].industry == fund.industry]
    if len(pool) < MIN_INDUSTRY_PEERS:
        basis = "sector"
        pool = [r for r in others if r[0].sector == fund.sector]
    pool.sort(key=lambda r: (_distance(r[0].mcap, fund.mcap), r[0].symbol))
    out = [_row(fund, mine[1], mine[2], True)]
    out += [_row(f, name, snap, False) for f, name, snap in pool[:limit]]
    return Peers(sym, fund.sector, fund.industry, basis, out)
