"""SEC EDGAR data (docs/sec.md): insider trades (`/api/insiders/{symbol}`), the filings feed
(`/api/filings/{symbol}`), institutional holders (`/api/holders/{symbol}`) and the User-Agent
SEC asks automated clients to send plus the 13F switch (`/api/sec/config`, admin only)."""

from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from ..deps import (
    AdminDep,
    FilingsDep,
    HoldersDep,
    HoldersJobDep,
    InsidersDep,
    InsiderSweepDep,
    SettingsDep,
)
from ..services.sec import f13
from ..services.sec.config import (
    holders_enabled,
    resolve_identity,
    save_holders,
    save_screener_insiders,
    save_user_agent,
    screener_insiders_enabled,
    validate_user_agent,
)
from ..services.sec.filings import DEFAULT_LIMIT, MAX_LIMIT
from ..services.sec.holders import DEFAULT_LIMIT as HOLDERS_LIMIT
from ..services.sec.holders import MAX_LIMIT as HOLDERS_MAX
from ..services.sec.insider_sweep import clear_rows
from ..services.sec.insiders import DEFAULT_DAYS, MAX_DAYS
from ._cache_headers import set_max_age
from ._symbol import SymbolParam

router = APIRouter(tags=["sec"])

#: Stored rows change at most a few times a day; the service caches harder.
INSIDERS_MAX_AGE_S = 300
FILINGS_MAX_AGE_S = 60
HOLDERS_MAX_AGE_S = 300


@router.get("/insiders/{symbol}")
def insiders(
    symbol: SymbolParam,
    response: Response,
    service: InsidersDep,
    days: Annotated[int, Query(ge=1, le=MAX_DAYS)] = DEFAULT_DAYS,
) -> dict[str, Any]:
    """Form 4 insider transactions of a US-listed symbol, newest first, with a 90-day summary.
    `status` is `ok`, `unsupported` (not a US ticker), `not_configured` (no SEC User-Agent set)
    or `unknown` (SEC has no CIK for it). `stale` means SEC could not be reached and the
    stored rows are shown."""
    out = service.get(symbol, days)
    if out["status"] == "ok" and not out["stale"]:
        set_max_age(response, INSIDERS_MAX_AGE_S)
    return out


@router.get("/filings/{symbol}")
def filings(
    symbol: SymbolParam,
    response: Response,
    service: FilingsDep,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = DEFAULT_LIMIT,
) -> dict[str, Any]:
    """SEC filings (10-K, 10-Q, 8-K, ...; not Forms 3 / 4 / 5) of a US-listed symbol, newest
    first. `status` and `stale` are as for insiders."""
    out = service.get(symbol, limit)
    if out["status"] == "ok" and not out["stale"]:
        set_max_age(response, FILINGS_MAX_AGE_S)
    return out


@router.get("/holders/{symbol}")
def holders(
    symbol: SymbolParam,
    response: Response,
    service: HoldersDep,
    limit: Annotated[int, Query(ge=1, le=HOLDERS_MAX)] = HOLDERS_LIMIT,
) -> dict[str, Any]:
    """Institutional holders (SEC 13F) of a US-listed symbol: the largest by shares with their
    change since the previous quarter, and the largest closed positions. `status` is `ok`,
    `unsupported`, `not_configured`, `disabled` (the admin has not enabled the download),
    `no_data` (nothing ingested yet, or the issuer is not in the data), `unmapped` (no CUSIP
    found) or `unknown`."""
    out = service.get(symbol, limit)
    if out["status"] == "ok":
        set_max_age(response, HOLDERS_MAX_AGE_S)
    return out


def _holders_view(request: Request) -> dict[str, Any]:
    state = f13.load_state(request.app.state.engine)
    job = request.app.state.holders_job
    return {
        "enabled": holders_enabled(request.app.state.engine),
        "period": state.get("period"),
        "prevPeriod": state.get("prev_period"),
        "window": state.get("window"),
        "ingestedAt": state.get("ingested_at"),
        "filers": int(state.get("filers") or 0),
        "securities": int(state.get("securities") or 0),
        "running": bool(job.active()),
        "error": state.get("error"),
    }


def _config_view(request: Request, settings: Any) -> dict[str, Any]:
    identity = resolve_identity(request.app.state.engine, settings)
    return {
        "userAgent": identity.user_agent,
        "source": identity.source,
        "configured": identity.user_agent is not None,
        "locked": identity.source == "env",
        "holders": _holders_view(request),
        "screenerInsiders": request.app.state.insider_sweep.status(),
    }


@router.get("/sec/config")
def get_config(request: Request, _: AdminDep, settings: SettingsDep) -> dict[str, Any]:
    """The User-Agent in force and where it comes from: `env` (`SEC_USER_AGENT`, locks the
    in-app field), `app` (set in Settings) or `none`; plus the state of the 13F holders feature."""
    return _config_view(request, settings)


class SecConfigBody(BaseModel):
    #: Omitted: unchanged. None or "" clears the in-app value.
    userAgent: str | None = Field(default=None, max_length=1000)
    #: Omitted: unchanged. Switches the 13F holders download on or off.
    holders: bool | None = None
    #: Omitted: unchanged. Switches the insider sweep behind the screener's insider fields on or
    #: off (off forgets the stored summaries).
    screenerInsiders: bool | None = None


@router.put("/sec/config")
async def put_config(
    body: SecConfigBody, request: Request, _: AdminDep, settings: SettingsDep
) -> dict[str, Any]:
    engine = request.app.state.engine
    if "userAgent" in body.model_fields_set:
        if settings.sec_user_agent and settings.sec_user_agent.strip():
            raise HTTPException(409, "the SEC User-Agent is set by the server environment")
        value: str | None = None
        if body.userAgent and body.userAgent.strip():
            try:
                value = validate_user_agent(body.userAgent)
            except ValueError as exc:
                raise HTTPException(422, f"User-Agent {exc}") from None
        await run_in_threadpool(save_user_agent, engine, value)
        if value is not None:
            # A User-Agent just arrived: features waiting for it check at once.
            if await run_in_threadpool(screener_insiders_enabled, engine):
                request.app.state.insider_sweep.wake()
            if await run_in_threadpool(holders_enabled, engine):
                request.app.state.holders_job.wake()
    if body.holders is not None:
        await run_in_threadpool(save_holders, engine, body.holders)
        if body.holders:
            request.app.state.holders_job.wake()
    if body.screenerInsiders is not None:
        await run_in_threadpool(save_screener_insiders, engine, body.screenerInsiders)
        if body.screenerInsiders:
            request.app.state.insider_sweep.wake()
        else:
            await run_in_threadpool(clear_rows, engine)
    return _config_view(request, settings)


@router.post("/sec/holders/ingest", status_code=202)
async def ingest_holders(request: Request, _: AdminDep, job: HoldersJobDep) -> dict[str, bool]:
    """Ingest the newest 13F data set now, in the background. `started` is false when an ingest
    is already running; 409 while holders are off, SEC is not configured or the data was
    downloaded less than an hour ago."""
    reason = await run_in_threadpool(job.unavailable)
    if reason is not None:
        raise HTTPException(409, reason)
    if not await run_in_threadpool(job.active):
        reason = await run_in_threadpool(job.cooldown)
        if reason is not None:
            raise HTTPException(409, reason)
    return {"started": await job.run_now()}


@router.post("/sec/insiders/sweep", status_code=202)
async def sweep_insiders(_: AdminDep, job: InsiderSweepDep) -> dict[str, bool]:
    """Sweep the insider filings of the screener's stocks now, in the background. `started` is
    false when a sweep is already running; 409 while the fields are off or SEC is not
    configured."""
    reason = await run_in_threadpool(job.unavailable)
    if reason is not None:
        raise HTTPException(409, reason)
    return {"started": await job.run_now()}


class CusipBody(BaseModel):
    #: None or "" forgets the override (the CUSIP is resolved again on the next request).
    cusip: str | None = Field(default=None, max_length=20)


@router.put("/sec/cusip/{symbol}")
async def put_cusip(
    symbol: SymbolParam, body: CusipBody, _: AdminDep, service: HoldersDep
) -> dict[str, Any]:
    """Pin the CUSIP of a US ticker for the 13F holders (check digit validated)."""
    try:
        return await run_in_threadpool(service.set_cusip, symbol, body.cusip)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
