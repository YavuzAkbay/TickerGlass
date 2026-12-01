"""Peers API: `GET /api/peers/{symbol}` (docs/fundamentals.md). Reads the database only."""

from typing import Annotated, Literal

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from ..deps import SessionDep
from ..services.peers import find_peers
from ._cache_headers import NO_CACHE
from ._symbol import SymbolParam

router = APIRouter(prefix="/peers", tags=["fundamentals"])
MAX_LIMIT = 30


class _Camel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class PeerRowOut(_Camel):
    symbol: str
    name: str
    mcap: float | None
    pe: float | None
    fwd_pe: float | None
    div_yield: float | None
    perf1y: float | None = Field(alias="perf1y")
    chg1d: float | None = Field(alias="chg1d")
    is_self: bool = Field(alias="self")


class PeersOut(_Camel):
    symbol: str
    sector: str | None
    industry: str | None
    basis: Literal["industry", "sector"] | None
    rows: list[PeerRowOut]


@router.get("/{symbol}", response_model=PeersOut, response_model_by_alias=True)
def peers(
    symbol: SymbolParam,
    session: SessionDep,
    response: Response,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = 10,
) -> PeersOut:
    """Same-industry (else same-sector) stocks of the screener, nearest market cap first, the
    symbol itself first with `self: true`. Empty with `basis: null` for a symbol the screener
    does not track or has no sector for."""
    found = find_peers(session, symbol, limit)
    response.headers["Cache-Control"] = NO_CACHE
    return PeersOut(
        symbol=found.symbol,
        sector=found.sector,
        industry=found.industry,
        basis=found.basis,
        rows=[PeerRowOut.model_validate(vars(r)) for r in found.rows],
    )
