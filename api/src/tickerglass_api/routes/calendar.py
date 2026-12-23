"""Calendar API: `GET /api/calendar` and `GET /api/calendar/macro` (docs/calendar.md). Both read
the database only."""

from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from ..deps import OwnedSessionDep, SettingsDep
from ..services.calendar import CLASSES, MAX_ITEMS, calendar_items, window
from ..services.holidays import US_TZ
from ..services.macro.bls_schedule import COVERED_UNTIL
from ..services.macro.catalogue import Impact
from ..services.macro.job import LOCAL, PUBLIC_IDS, SOURCES
from ..services.macro.store import day_start, events_between, load_state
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


class MacroRow(BaseModel):
    slug: str
    title: str
    period: str | None
    impact: Impact
    t: int
    source: str


class MacroSource(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    id: str
    ok: bool
    #: Unix seconds of the last successful refresh.
    updated_at: int | None
    #: Last day (inclusive, `YYYY-MM-DD`) of the source's checked-in table (`bls` only).
    covered_until: str | None


class MacroResponse(BaseModel):
    enabled: bool
    start: int
    end: int
    items: list[MacroRow] = Field(default_factory=list)
    sources: list[MacroSource] = Field(default_factory=list)


def _macro_sources(state: dict[str, Any]) -> list[MacroSource]:
    """One entry per public id; `fed` is as good as the worse of its two documents. The sources
    computed here (`bls`, `claims`) are always ok."""
    parts: dict[str, list[str]] = {}
    for source in SOURCES:
        parts.setdefault(PUBLIC_IDS.get(source, source), []).append(source)
    out: list[MacroSource] = []
    for public, sources in parts.items():
        entries = [state.get(s) or {} for s in sources]
        updated = [e.get("updatedAt") for e in entries]
        done = [u for u in updated if u is not None]
        ok = public in LOCAL or (
            len(done) == len(updated) and all(e.get("error") is None for e in entries)
        )
        out.append(
            MacroSource(
                id=public,
                ok=ok,
                updated_at=min(done) if len(done) == len(updated) else None,
                covered_until=COVERED_UNTIL.isoformat() if public == "bls" else None,
            )
        )
    return out


@router.get("/macro", response_model=MacroResponse, response_model_by_alias=True)
def macro_calendar(
    session: OwnedSessionDep,
    settings: SettingsDep,
    response: Response,
    days: Annotated[int, Query(ge=1, le=90)] = 30,
    impact: Annotated[Impact, Query()] = "low",
) -> MacroResponse:
    """US economic releases from yesterday to `days` ahead (New York dates, `end` exclusive),
    soonest first. `impact` is the minimum level. Empty until the first refresh."""
    today = datetime.now(UTC).astimezone(US_TZ).date()
    start = day_start(today - timedelta(days=1))
    end = day_start(today + timedelta(days=days + 1))
    response.headers["Cache-Control"] = NO_CACHE
    if not settings.macro_calendar:
        return MacroResponse(enabled=False, start=start, end=end)
    return MacroResponse(
        enabled=True,
        start=start,
        end=end,
        items=[
            MacroRow(
                slug=r.slug,
                title=r.title,
                period=r.period,
                impact=r.impact,  # type: ignore[arg-type]
                t=r.t,
                source=PUBLIC_IDS.get(r.source, r.source),
            )
            for r in events_between(session, start, end, impact)
        ],
        sources=_macro_sources(load_state(session)),
    )
