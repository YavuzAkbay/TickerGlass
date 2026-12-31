"""Server maintenance for self-hosters (docs/self-hosting.md): what the instance
runs and holds, a one-click SQLite backup, and clearing the market-data cache.
Not user data — no revisions, no offline queue; guarded by password auth when
`AUTH_PASSWORD` is set."""

import logging
import os
import tempfile
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from .. import __version__, restart
from .. import models as m
from ..backups.snapshot import sqlite_copy, strip_order_flow
from ..deps import AdminDep, SettingsDep, UserDep
from ..intervals import ALIASES
from ..mcp.switch import save_enabled as save_mcp_enabled
from ..ownership import system_session
from ..providers.registry import is_configured
from ..services.archive import HistoryArchive
from ..services.archive_config import save_archive_config
from ..services.cache_source import CACHE_SOURCE_KEY, LEGACY_SOURCE
from ..stack import SwitchRefused
from ..userdata.alerts import ServiceHeartbeat
from .backups import UPLOAD_HEADER
from .backups import summary as backup_summary

log = logging.getLogger(__name__)

router = APIRouter(prefix="/server", tags=["server"])

ONLINE_WITHIN = timedelta(seconds=90)  # same rule as GET /alerts/service
#: Filters of `DELETE /server/archive`.
ARCHIVE_FILTERS = frozenset({"source", "symbol", "interval"})

ArchiveFilter = Annotated[str | None, Query(min_length=1, max_length=64)]


def _alerts_service(request: Request) -> dict[str, Any]:
    """The evaluation service's heartbeat, in the `GET /alerts/service` shape."""
    state = request.app.state.alerts_service
    heartbeat: ServiceHeartbeat | None = state.heartbeat
    last_at: datetime | None = state.last_at
    if heartbeat is None or last_at is None:
        return {"online": False}
    when = last_at if last_at.tzinfo else last_at.replace(tzinfo=UTC)
    return {
        "online": datetime.now(UTC) - when < ONLINE_WITHIN,
        "version": heartbeat.version,
        "startedAt": heartbeat.started_at.isoformat(),
        "series": heartbeat.series,
        "liveSymbols": heartbeat.live_symbols,
        "polledSeries": heartbeat.polled_series,
        "lastError": heartbeat.last_error,
        "waiting": heartbeat.model_dump(mode="json", by_alias=True)["waiting"],
    }


def _database(request: Request) -> dict[str, Any]:
    engine: Engine = request.app.state.engine
    kind = engine.dialect.name
    size: int | None = None
    db_file = engine.url.database if kind == "sqlite" else None
    if db_file and db_file != ":memory:":
        size = os.path.getsize(db_file)
    elif kind != "sqlite":
        with Session(engine) as session:
            size = int(session.scalar(text("SELECT pg_database_size(current_database())")) or 0)
    return {"kind": kind, "sizeBytes": size}


def _counts(session: Any) -> dict[str, int]:
    out = {}
    for name, table in (
        ("watchlists", m.Watchlist),
        ("layouts", m.Layout),
        ("drawings", m.DrawingRow),
        ("notes", m.Note),
        ("userScripts", m.UserScript),
        ("alerts", m.Alert),
        ("screens", m.Screen),
        ("series", m.SeriesMeta),
        ("bars", m.Bar),
    ):
        out[name] = session.scalar(select(func.count()).select_from(table)) or 0
    return out


@router.get("/status")
def status(request: Request, settings: SettingsDep, who: UserDep) -> dict[str, Any]:
    """Admins get everything (counts span every user); other users the version, auth
    methods and provider name only."""
    spec = getattr(request.app.state, "provider_spec", None)
    if not who.is_admin:
        return {
            "version": __version__,
            "provider": {"id": spec.id if spec else None, "name": spec.name if spec else None},
            "auth": {"enabled": bool(settings.auth_methods), "methods": settings.auth_methods},
        }
    with system_session(request.app.state.sessionmaker) as session:
        counts = _counts(session)
        cache_source = session.get(m.AppMeta, CACHE_SOURCE_KEY)
    return {
        "version": __version__,
        "uptimeSeconds": int(time.time() - request.app.state.started_at)
        if hasattr(request.app.state, "started_at")
        else None,
        "provider": {
            "id": spec.id if spec else None,
            "name": spec.name if spec else None,
            "configured": bool(spec and is_configured(spec)),
            "cacheSource": cache_source.value if cache_source else LEGACY_SOURCE,
        },
        "alertsService": _alerts_service(request),
        "database": _database(request),
        "backup": backup_summary(request.app.state.backups),
        "counts": counts,
        "auth": {"enabled": bool(settings.auth_methods), "methods": settings.auth_methods},
    }


class McpBody(BaseModel):
    enabled: bool


@router.get("/mcp")
def mcp_status(_: UserDep, request: Request) -> dict[str, bool]:
    """Whether AI clients can connect (`/api/mcp`)."""
    return {"enabled": request.app.state.mcp is not None}


@router.put("/mcp")
async def mcp_set(body: McpBody, _: AdminDep, request: Request) -> dict[str, bool]:
    """Turn the MCP server on or off, for every user; at once, and kept across restarts."""
    state = request.app.state
    await state.mcp_switch.set(body.enabled)
    await run_in_threadpool(save_mcp_enabled, state.engine, body.enabled)
    log.warning("MCP server turned %s in the app", "on" if body.enabled else "off")
    return {"enabled": state.mcp is not None}


@router.post("/restart", status_code=202)
def restart_server(_: AdminDep, request: Request) -> dict[str, str]:
    """Restart the server, which applies a staged restore. Answers with the id of this start:
    the new one is up when `GET /health/ready` carries another (`X-TickerGlass-Boot`)."""
    if request.headers.get(UPLOAD_HEADER) != "1":  # not from another site's page
        raise HTTPException(403, f"the restart needs the `{UPLOAD_HEADER}: 1` header")
    if not restart.available():
        raise HTTPException(501, "this server cannot restart itself")
    if request.app.state.backups.running:
        raise HTTPException(409, "a backup is running; try again when it has finished")
    log.warning("restart requested in the app")
    restart.request()
    return {"boot": restart.BOOT_ID}


@router.post("/cache/clear", response_model=None)
async def cache_clear(_: AdminDep, request: Request) -> dict[str, Any] | JSONResponse:
    """Wipe cached market data: the bars DB (bars, series bookkeeping, symbol
    metadata) and the in-memory caches (the market stack is rebuilt; requests still
    running on the old one cannot write). Everything is refetched from the provider
    on demand. User data is never touched."""
    try:
        stack, deleted, cleared = await request.app.state.switcher.clear_cache()
    except SwitchRefused as exc:
        return JSONResponse({"detail": exc.detail, "code": exc.code}, status_code=exc.status)
    log.warning(
        "market data cache cleared (generation %s): %s, %s in-memory entries",
        stack.generation,
        deleted,
        cleared,
    )
    return {
        "cleared": True,
        "generation": stack.generation,
        "deletedRows": deleted,
        "memoryEntries": cleared,
    }


@router.get("/archive")
def archive_status(_: AdminDep, request: Request) -> dict[str, Any]:
    """The local history archive: whether it is on, its size and the series in it."""
    archive: HistoryArchive = request.app.state.archive
    return {**archive.status(), "copying": request.app.state.switcher.archive_seeding}


class ArchiveConfigBody(BaseModel):
    #: Omitted: unchanged.
    enabled: bool | None = None
    #: Archived bars allowed; omitted: unchanged. Lowering it deletes nothing.
    maxRows: int | None = Field(default=None, ge=1, le=1_000_000_000)


@router.put("/archive", response_model=None)
async def archive_config(
    body: ArchiveConfigBody, _: AdminDep, request: Request
) -> dict[str, Any] | JSONResponse:
    """Switch the archive on or off and set its limit; takes effect at once and is kept
    across restarts. Answers like the GET."""
    state = request.app.state
    archive: HistoryArchive = state.archive
    # Stored first: what runs must not differ from what the next start uses.
    await run_in_threadpool(
        save_archive_config, state.engine, enabled=body.enabled, max_rows=body.maxRows
    )
    if body.maxRows is not None:
        archive.max_rows = body.maxRows
    if body.enabled is not None:
        try:
            await state.switcher.set_archive(body.enabled)
        except SwitchRefused as exc:
            return JSONResponse({"detail": exc.detail, "code": exc.code}, status_code=exc.status)
    return await run_in_threadpool(archive_status, _, request)


@router.delete("/archive")
def archive_delete(
    _: AdminDep,
    request: Request,
    source: ArchiveFilter = None,
    symbol: ArchiveFilter = None,
    interval: ArchiveFilter = None,
) -> dict[str, int]:
    """Delete archived bars matching the given filters; without any, the whole archive.
    Cached bars are not touched."""
    unknown = sorted(set(request.query_params) - ARCHIVE_FILTERS)
    if unknown:
        # A misspelt filter must not widen the delete.
        raise HTTPException(422, f"unknown parameter(s): {', '.join(unknown)}")
    archive: HistoryArchive = request.app.state.archive
    return {
        "deleted": archive.delete(
            source=source,
            symbol=symbol.upper() if symbol is not None else None,
            interval=ALIASES.get(interval, interval) if interval is not None else None,
        )
    }


@router.get("/backup")
def backup(_: AdminDep, request: Request) -> Response:
    """Download a consistent snapshot of a SQLite database. Postgres backups are
    out of scope on purpose: `pg_dump` is the right tool there."""
    engine: Engine = request.app.state.engine
    if engine.dialect.name != "sqlite":
        raise HTTPException(
            501,
            "backup is available for SQLite; for Postgres use pg_dump "
            "(e.g. `docker compose exec postgres pg_dump ...`)",
        )
    db_file = engine.url.database
    if not db_file or db_file == ":memory:":
        raise HTTPException(503, "no SQLite database file found")
    path = Path(db_file)
    if not path.exists():
        raise HTTPException(503, "no SQLite database file found")
    fd, tmp = tempfile.mkstemp(suffix=".db", prefix="tickerglass-backup-")
    os.close(fd)
    try:
        sqlite_copy(path, Path(tmp))  # consistent snapshot, including the WAL
        strip_order_flow(Path(tmp))
    except Exception:
        os.unlink(tmp)
        raise
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    return FileResponse(
        tmp,
        filename=f"tickerglass-backup-{stamp}.db",
        media_type="application/x-sqlite3",
        background=BackgroundTask(os.unlink, tmp),
    )
