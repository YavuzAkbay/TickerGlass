"""Calendar API: `GET /api/calendar` (docs/calendar.md). Reads the database only."""

from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from ..deps import OwnedSessionDep
from ..services.calendar import CLASSES, MAX_ITEMS, calendar_items, window
from ._cache_headers import NO_CACHE

router = APIRouter(prefix="/calendar", tags=["calendar"])


class CalendarRow(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    symbol: str
    name: str
    kind: Literal["earnings", "dividend"]
    t: int
    mcap: float | None
    yield_pct: float | None = None


class CalendarResponse(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    scope: str
    start: int
    end: int
    items: list[CalendarRow] = Field(default_factory=list)


@router.get("", response_model=CalendarResponse, response_model_by_alias=True)
def calendar(
    session: OwnedSessionDep,
    response: Response,
    scope: Annotated[
        Literal["watchlists", "stocks", "etfs", "crypto", "commodities"], Query()
    ] = "watchlists",
    kinds: Annotated[str, Query(max_length=40)] = "earnings,dividend",
    days: Annotated[int, Query(ge=1, le=90)] = 30,
    limit: Annotated[int, Query(ge=1, le=MAX_ITEMS)] = 200,
) -> CalendarResponse:
    """Earnings and ex-dividend dates from yesterday to `days` ahead for the user's watchlists
    or a screener class, soonest first. Empty until the first fundamentals run."""
    assert scope == "watchlists" or scope in CLASSES
    wanted = frozenset(k for k in kinds.split(",") if k in ("earnings", "dividend"))
    start, end = window(datetime.now(UTC), days)
    items = calendar_items(session, start=start, end=end, kinds=wanted, scope=scope, limit=limit)
    response.headers["Cache-Control"] = NO_CACHE
    return CalendarResponse(
        scope=scope,
        start=start,
        end=end,
        items=[
            CalendarRow(
                symbol=i.symbol, name=i.name, kind=i.kind, t=i.t, mcap=i.mcap, yield_pct=i.yield_pct
            )
            for i in items
        ],
    )
