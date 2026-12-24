"""Official statistics, `/api/statistics` (docs/statistics.md): which countries are ticked, what is
stored, and the agencies' state. The series are read through the market routes as
`STATS:<AREA>.<SERIES>`."""

from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from ..deps import AdminDep, OfficialDep, UserDep
from ._cache_headers import set_no_cache

router = APIRouter(prefix="/statistics", tags=["statistics"])


class AreasBody(BaseModel):
    """The whole selection: an area left out is switched off and its values are deleted."""

    areas: list[Annotated[str, Field(min_length=2, max_length=2)]] = Field(max_length=300)


@router.get("")
async def overview(who: UserDep, official: OfficialDep, response: Response) -> dict[str, Any]:
    """Every area with its series, ticked or not; the agencies with their licence, today's
    requests and last error; and what the downloaded values take up."""
    set_no_cache(response)
    return {**await run_in_threadpool(official.overview), "canEdit": who.is_admin}


@router.put("/areas")
async def put_areas(who: AdminDep, official: OfficialDep, body: AreasBody) -> dict[str, Any]:
    """Tick exactly these areas. Nothing is downloaded until a series is opened."""
    try:
        await run_in_threadpool(official.set_areas, body.areas)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    return {**await run_in_threadpool(official.overview), "canEdit": who.is_admin}


@router.delete("/cache", status_code=204)
async def clear_cache(_: AdminDep, official: OfficialDep) -> Response:
    """Delete the downloaded values; series are downloaded again when opened."""
    await run_in_threadpool(official.clear)
    return Response(status_code=204)
