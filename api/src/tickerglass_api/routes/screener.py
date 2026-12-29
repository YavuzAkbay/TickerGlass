"""Server-side screener API (docs/design/server-screener.md §4).

Every endpoint here reads the database only and never calls the provider: scans and snapshots
come from the nightly tables, `/runs` asks the job (`stack.screener`) to start a run, which does
its own upstream work in the background. Saved screens live in `routes/screens.py`.
"""

import hashlib
import json
import threading
import time
from collections import OrderedDict
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Header, HTTPException, Query, Request, Response
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from ..accounts import CurrentUser
from ..deps import AdminDep, SessionDep, SettingsDep, UserDep
from ..localns import is_local_symbol
from ..models import Bar, ScreenerFundamental, ScreenerRun, ScreenerSnapshot, ScreenerSymbol
from ..ownership import session_owner, system_session
from ..services.screener import universe as uv
from ..services.screener.fields import definitions, provider_has_screen_info
from ..services.screener.job import RunInProgress
from ..services.screener.query import (
    CURRENT_LAG_DAYS,
    ScanError,
    ScriptScope,
    current_cutoff,
    data_version,
    iso,
    latest_finished_run,
    run_distribution,
    run_scan,
    script_refs,
    snapshot_values,
    target_date,
    validate_request,
)
from ..services.screener.schemas import (
    DistributionRequest,
    DistributionResponse,
    FieldsResponse,
    ListPut,
    ListSummary,
    RunRequest,
    RunResponse,
    ScanRequest,
    ScanResponse,
    ScreenerClass,
    SnapshotResponse,
    StatusBudget,
    StatusCoverage,
    StatusResponse,
    StatusRunning,
)
from ..services.screener.scripts import active_provider, script_definitions
from ..services.sec.config import screener_insiders_enabled
from ..settings import Settings
from ._cache_headers import NO_CACHE, set_no_cache

router = APIRouter(prefix="/screener", tags=["screener"])

MAX_SNAPSHOT_SYMBOLS = 200
#: Longest `symbols` query string: 200 symbols of 32 characters plus the commas.
MAX_SNAPSHOT_QUERY = MAX_SNAPSHOT_SYMBOLS * 33
SCAN_CACHE_SIZE = 64
_FINISHED = ("done", "partial")
#: `count(*)` over millions of bars is slow: `/status` reports a count at most this old.
BARS_ROWS_TTL_S = 600.0

# ------------------------------------------------------------------ helpers


def _bars_rows(request: Request, session: Session, version: datetime | None) -> int:
    """Row count of `bars`, cached on the app for `BARS_ROWS_TTL_S` (an estimate for display).
    `version` (the newest snapshot's `computed_at`) ends the cache early: bars only change in
    bulk when a run stores snapshots, so the count is re-read after each of those."""
    state = request.app.state
    cached: tuple[float, datetime | None, int] | None = getattr(state, "screener_bars_rows", None)
    now = time.monotonic()
    if cached is not None and now - cached[0] < BARS_ROWS_TTL_S and cached[1] == version:
        return cached[2]
    rows = session.scalar(select(func.count()).select_from(Bar)) or 0
    state.screener_bars_rows = (now, version, rows)
    return rows


def _etag(value: str) -> str:
    return f'"{value}"'


def _matches(header: str | None, etag: str) -> bool:
    """Whether an `If-None-Match` header names `etag` (weak comparison, `*` matches)."""
    if not header:
        return False
    tags = [t.strip() for t in header.split(",")]
    return "*" in tags or any(t.removeprefix("W/") == etag for t in tags)


def _not_modified(etag: str) -> Response:
    return Response(status_code=304, headers={"ETag": etag, "Cache-Control": NO_CACHE})


def _screener(request: Request) -> Any:
    """`stack.screener` (WP2's `ScreenerJob`), None while the stack has none."""
    return getattr(request.app.state.market_stack, "screener", None)


def fundamentals_available(app: Any) -> bool:
    """Whether the active provider offers the optional `ScreenInfoProvider` capability."""
    return provider_has_screen_info(app.state.runtime.provider.inner)


def _fundamentals_available(request: Request) -> bool:
    return fundamentals_available(request.app)


def insiders_available(app: Any) -> bool:
    """Whether the admin switched the insider sweep on (the insider fields have data)."""
    return screener_insiders_enabled(app.state.engine)


def _job_target(screener: Any) -> date | None:
    fn = getattr(screener, "target_date", None)
    if not callable(fn):
        return None
    out = fn()
    return out if isinstance(out, date) else None


def _text(value: Any) -> str | None:
    if value is None:
        return None
    return iso(value) if isinstance(value, datetime) else str(value)


class _ScanCache:
    """In-process LRU of serialized scan responses, keyed by their ETag."""

    def __init__(self, size: int) -> None:
        self._size = size
        self._items: OrderedDict[str, bytes] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: str) -> bytes | None:
        with self._lock:
            body = self._items.get(key)
            if body is not None:
                self._items.move_to_end(key)
            return body

    def put(self, key: str, body: bytes) -> None:
        with self._lock:
            self._items[key] = body
            self._items.move_to_end(key)
            while len(self._items) > self._size:
                self._items.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._items.clear()


_scan_cache = _ScanCache(SCAN_CACHE_SIZE)
_distribution_cache = _ScanCache(SCAN_CACHE_SIZE)


# ----------------------------------------------------------------- universe


@router.get("/universe")
def universe(
    session: SessionDep,
    cls: Annotated[ScreenerClass, Query()],
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    """The bundled symbol universe of a class (the web `Universe` shape); ETag = bundle hash."""
    etag = _etag(uv.bundle_hash())
    if _matches(if_none_match, etag):
        return _not_modified(etag)
    body = json.dumps(uv.universe_payload(session, cls), separators=(",", ":"))
    return Response(
        body, media_type="application/json", headers={"ETag": etag, "Cache-Control": NO_CACHE}
    )


@router.get("/lists", response_model=list[ListSummary])
def lists(session: SessionDep, response: Response) -> list[dict[str, Any]]:
    out = uv.list_lists(session)
    set_no_cache(response)
    return out


@contextmanager
def _list_session(
    request: Request, session: Session, who: CurrentUser, list_id: str
) -> Iterator[Session]:
    """The session a list write runs in: the user's own (custom lists belong to the owner), or,
    for a shared list (an id of the bundle, or a stored list with no owner), writable by admins
    only, a system session. Anything else is the user's: an id someone else holds is a 409 from
    the write itself."""
    stored = uv.find_list(session, list_id)
    if list_id not in uv.bundle().lists and (stored is None or stored.owner_id is not None):
        yield session
        return
    if not who.is_admin:
        raise HTTPException(403, "shared lists are managed by admins")
    with system_session(request.app.state.sessionmaker) as shared:
        yield shared


@router.put("/lists/{list_id}", response_model=ListSummary)
def put_list(
    request: Request, session: SessionDep, who: UserDep, list_id: str, body: ListPut
) -> dict[str, Any]:
    """Create a custom list or override a bundled one (source 'upload'; admins only)."""
    with _list_session(request, session, who, list_id) as target:
        try:
            out = uv.put_list(target, list_id, body.name, body.as_of, body.symbols)
        except uv.ListInUse:
            target.rollback()
            raise HTTPException(409, "id in use") from None
        except uv.ListError as exc:
            target.rollback()
            raise HTTPException(422, {"code": exc.code, "message": str(exc), "path": ""}) from None
        target.commit()
    return out


@router.delete("/lists/{list_id}")
def delete_list(
    request: Request, session: SessionDep, who: UserDep, list_id: str
) -> dict[str, str]:
    """Revert an overridden bundled list (admins only) or remove a custom one; 404 if none."""
    with _list_session(request, session, who, list_id) as target:
        status = uv.delete_list(target, list_id)
        if status == "missing":
            target.rollback()
            raise HTTPException(404, f"list not found: {list_id}")
        target.commit()
    return {"status": status}


# ------------------------------------------------------------------- fields


@router.get("/fields", response_model=FieldsResponse)
def fields(request: Request, response: Response, session: SessionDep) -> FieldsResponse:
    """Every field with its operators; fundamentals are `available: false` when the provider
    cannot serve them. The caller's script columns follow the built-in fields."""
    set_no_cache(response)
    return FieldsResponse(
        fields=[
            *definitions(
                fundamentals=_fundamentals_available(request),
                insiders=insiders_available(request.app),
            ),
            *script_definitions(session, active_provider(request.app)),
        ]
    )


# --------------------------------------------------------------------- scan


@router.post("/scan", response_model=ScanResponse, responses={304: {"description": "unchanged"}})
def scan(
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    body: ScanRequest,
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    """Run a scan on the stored snapshots. 422 `{detail:{code,message,path}}` for a request
    that does not hold together, 404 for an unknown list or watchlist. ETag-cached."""
    try:
        etag, payload = scan_payload(request.app, session, settings, body, if_none_match)
    except ScanError as exc:
        raise HTTPException(exc.status, exc.detail()) from None
    if payload is None:
        return _not_modified(etag)
    return Response(
        payload, media_type="application/json", headers={"ETag": etag, "Cache-Control": NO_CACHE}
    )


def scan_payload(
    app: Any,
    session: Session,
    settings: Settings,
    body: ScanRequest,
    if_none_match: str | None = None,
) -> tuple[str, bytes | None]:
    """`(etag, serialized ScanResponse)` of a scan in the session's owner scope; the payload
    is None when `if_none_match` already names the etag. Raises `ScanError` (422, or 404 for a
    list or watchlist that does not exist). Shared by `POST /scan` and the MCP tool."""
    now = datetime.now(UTC)
    fundamentals = fundamentals_available(app)
    scripts = ScriptScope(session, script_refs(body.filter, body.sort, body.fields))
    validate_request(body, fundamentals=fundamentals, fields=scripts.fields)  # before the scan
    target = _job_target(getattr(app.state.market_stack, "screener", None))
    canonical = json.dumps(
        body.model_dump(mode="json", by_alias=True), sort_keys=True, separators=(",", ":")
    )
    # The owner is part of the key: the result depends on the user's own watchlists and lists.
    version = data_version(session, now)
    key = (
        f"{session_owner(session)}|{version}|{scripts.version}|{int(fundamentals)}|{target}"
        f"|{canonical}"
    )
    etag = _etag(hashlib.sha1(key.encode()).hexdigest())
    if _matches(if_none_match, etag):
        return etag, None
    payload = _scan_cache.get(etag)
    if payload is None:
        result = run_scan(
            session, body, settings=settings, now=now, fundamentals=fundamentals, target=target
        )
        payload = result.model_dump_json(by_alias=True).encode()
        _scan_cache.put(etag, payload)
    return etag, payload


@router.post("/distribution", response_model=DistributionResponse)
def distribution(
    request: Request, session: SessionDep, settings: SettingsDep, body: DistributionRequest
) -> Response:
    """Histograms of fields and the count left after each top-level rule, for the recipe of the
    screener page. Reads the database only; errors as `/scan`. Cached like a scan."""
    app = request.app
    now = datetime.now(UTC)
    fundamentals = fundamentals_available(app)
    scripts = ScriptScope(session, script_refs(body.filter, None, body.fields))
    target = _job_target(getattr(app.state.market_stack, "screener", None))
    canonical = json.dumps(
        body.model_dump(mode="json", by_alias=True), sort_keys=True, separators=(",", ":")
    )
    key = (
        f"{session_owner(session)}|{data_version(session, now)}|{scripts.version}"
        f"|{int(fundamentals)}|{target}|{canonical}"
    )
    payload = _distribution_cache.get(key)
    if payload is None:
        try:
            result = run_distribution(
                session,
                body,
                settings=settings,
                now=now,
                fundamentals=fundamentals,
                target=target,
            )
        except ScanError as exc:
            raise HTTPException(exc.status, exc.detail()) from None
        payload = result.model_dump_json(by_alias=True).encode()
        _distribution_cache.put(key, payload)
    return Response(payload, media_type="application/json", headers={"Cache-Control": NO_CACHE})


# ------------------------------------------------------------------- status


def _disabled_runtime(rate: float) -> dict[str, Any]:
    return {
        "enabled": False,
        "supported": False,
        "reason": "disabled",
        "running": None,
        "nextRunAt": None,
        "ratePerMin": rate,
    }


@router.get("/status", response_model=StatusResponse)
def status(
    request: Request, response: Response, session: SessionDep, settings: SettingsDep
) -> StatusResponse:
    """The screener's state: job runtime (or a disabled stub) plus counts from the database."""
    screener = _screener(request)
    rt = (
        screener.runtime()
        if screener is not None
        else _disabled_runtime(settings.screener_rate_per_min)
    )
    spec = request.app.state.provider_spec
    snap = ScreenerSnapshot.__table__.c
    sym = ScreenerSymbol.__table__.c
    target = _job_target(screener) or target_date(session)

    live = sym.tombstoned_at.is_(None)
    present = session.scalar(select(func.count()).where(live)) or 0
    tombstoned = session.scalar(select(func.count()).where(sym.tombstoned_at.is_not(None))) or 0
    failed = session.scalar(select(func.count()).where(live, sym.fail_count > 0)) or 0
    fresh = stale = 0
    if target is not None:
        tracked_snaps = (
            select(snap.as_of_date, snap.computed_at)
            .select_from(
                ScreenerSymbol.__table__.join(ScreenerSnapshot.__table__, snap.symbol == sym.symbol)
            )
            .where(live)
            .subquery()
        )
        # Current: the target session's bar, or one day behind (crypto) and computed once
        # nothing newer could exist (same rule as `run_scan`'s `stale`).
        current = or_(
            tracked_snaps.c.as_of_date >= target,
            and_(
                tracked_snaps.c.as_of_date >= target - timedelta(days=CURRENT_LAG_DAYS),
                tracked_snaps.c.computed_at >= current_cutoff(target, settings),
            ),
        )
        fresh = session.scalar(select(func.count()).select_from(tracked_snaps).where(current)) or 0
        stale = session.scalar(select(func.count()).select_from(tracked_snaps).where(~current)) or 0
    newest_computed = session.scalar(select(func.max(snap.computed_at)))
    as_of, computed_at = latest_finished_run(session)
    run = ScreenerRun.__table__.c
    fundamentals_as_of = session.scalar(
        select(func.max(run.target_date)).where(
            run.kind == "fundamentals", run.status.in_(_FINISHED)
        )
    )
    if fundamentals_as_of is None:
        quote_at = session.scalar(select(func.max(ScreenerFundamental.__table__.c.quote_at)))
        fundamentals_as_of = quote_at.date() if quote_at is not None else None
    tokens = session.scalar(
        select(run.tokens)
        .where(run.kind == "snapshot", run.status != "running")
        .order_by(run.started_at.desc(), run.id.desc())
        .limit(1)
    )
    bars_rows = _bars_rows(request, session, newest_computed)

    watchlist_extra = uv.WATCHLIST_ALLOWANCE if settings.screener_include_watchlists else 0
    reason = rt.get("reason")
    if reason is None and as_of is None:
        reason = "first_run"
    running = rt.get("running")
    set_no_cache(response)
    return StatusResponse(
        enabled=bool(rt.get("enabled")),
        supported=bool(rt.get("supported")),
        reason=reason,
        provider=spec.id if spec is not None else "custom",
        as_of=as_of.isoformat() if as_of is not None else None,
        computed_at=iso(computed_at),
        fundamentals_as_of=fundamentals_as_of.isoformat() if fundamentals_as_of else None,
        coverage=StatusCoverage(
            tracked=min(present, max(0, settings.screener_max_symbols) + watchlist_extra),
            fresh=fresh,
            stale=stale,
            failed=failed,
            tombstoned=tombstoned,
        ),
        running=(
            StatusRunning(
                run_id=running["runId"],
                kind=running["kind"],
                done=running["done"],
                total=running["total"],
                started_at=_text(running.get("startedAt")),
                eta_s=running.get("etaS"),
            )
            if running
            else None
        ),
        next_run_at=_text(rt.get("nextRunAt")),
        budget=StatusBudget(
            rate_per_min=float(rt.get("ratePerMin", settings.screener_rate_per_min)),
            tokens_last_run=tokens,
        ),
        bars_rows=bars_rows,
    )


@router.post("/runs", status_code=202, response_model=RunResponse)
def start_run(_: AdminDep, request: Request, body: RunRequest) -> RunResponse:
    """Ask the job to start a run now (admins only). 409 if one is running, 503 if the
    screener is off."""
    screener = _screener(request)
    if screener is None or not screener.runtime().get("enabled"):
        raise HTTPException(
            503, {"code": "disabled", "message": "the screener is disabled", "path": ""}
        )
    try:
        run_id = screener.trigger(body.kind)
    except RunInProgress as exc:
        # The job words the reason: a run going, or a finished one's cooldown ("retry after ...").
        raise HTTPException(
            409,
            {"code": "run_in_progress", "message": str(exc) or "a run is already in progress"},
        ) from None
    return RunResponse(run_id=run_id)


# ----------------------------------------------------------------- snapshot


@router.get("/snapshot", response_model=SnapshotResponse)
def snapshot(
    response: Response,
    session: SessionDep,
    settings: SettingsDep,
    symbols: Annotated[str, Query(min_length=1, max_length=MAX_SNAPSHOT_QUERY)],
) -> SnapshotResponse:
    """Stored values of every non-meta field for up to 200 symbols (database only). Symbols the
    screener does not track are left out of `rows`."""
    # Like the other bulk symbol lists: invalid symbols are skipped, the rest still answers.
    parsed = list(
        dict.fromkeys(
            u
            for s in symbols.split(",")
            # Imported symbols are never tracked, so they get no row.
            if uv.SYMBOL_RE.fullmatch(u := s.strip().upper()) or is_local_symbol(u)
        )
    )
    if not parsed:
        raise HTTPException(422, "symbols must not be empty")
    if len(parsed) > MAX_SNAPSHOT_SYMBOLS:
        raise HTTPException(422, f"at most {MAX_SNAPSHOT_SYMBOLS} symbols")
    as_of, rows = snapshot_values(session, parsed, settings=settings, now=datetime.now(UTC))
    set_no_cache(response)
    return SnapshotResponse(as_of=as_of, rows=rows)
