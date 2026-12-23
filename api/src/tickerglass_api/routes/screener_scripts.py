"""Script columns API (docs/screener.md): the user's columns, and the routes the alerts
service pulls work from (same `X-Alerts-Token` guard as the alert write routes)."""

import math
from collections import Counter
from datetime import UTC, date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from pydantic.alias_generators import to_camel
from sqlalchemy import delete, or_, select, update

from .. import models as m
from ..deps import OwnedSessionDep, SettingsDep, SystemSessionDep
from ..ownership import owned_get
from ..services.screener import scripts as sx
from ..userdata import schemas as s
from ..userdata import store
from ._cache_headers import set_no_cache
from .alerts import ONLINE_WITHIN, ServiceOnly, ServiceState

router = APIRouter(prefix="/screener/scripts", tags=["screener"])

MAX_VALUES = 200
MAX_INPUT_KEYS = 64


class _Wire(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class ColumnIn(_Wire):
    script_id: str = Field(max_length=36)
    output: str = Field(max_length=64)
    inputs: dict[Annotated[str, Field(max_length=64)], Any] = Field(
        default_factory=dict, max_length=MAX_INPUT_KEYS
    )
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]


class ResultValue(_Wire):
    symbol: str = Field(max_length=32)
    #: Finiteness is checked by the route (a validation error could not echo NaN as JSON).
    value: float | None
    prev: float | None


class ResultsIn(_Wire):
    column_id: str = Field(max_length=36)
    owner_id: str = Field(min_length=1, max_length=32)
    key: str = Field(max_length=64)
    values: list[ResultValue] = Field(max_length=MAX_VALUES)
    #: The run's running total.
    failed: int = Field(ge=0, le=1_000_000)
    done: bool
    error: str | None = Field(default=None, max_length=10_000)


def _error(exc: sx.ColumnError) -> HTTPException:
    return HTTPException(exc.status, {"code": exc.code, "message": exc.message})


def _now() -> datetime:
    return datetime.now(UTC)


# ------------------------------------------------------------ alerts service


def _universe(session: SystemSessionDep) -> list[str]:
    """Every tracked symbol with a snapshot (so: with daily bars), by rank."""
    sym = m.ScreenerSymbol
    return list(
        session.scalars(
            select(sym.symbol)
            .join(m.ScreenerSnapshot, m.ScreenerSnapshot.symbol == sym.symbol)
            .where(sym.tombstoned_at.is_(None))
            .order_by(sym.rank, sym.symbol)
        )
    )


def _servable(columns: list[m.ScreenerScriptColumn]) -> list[m.ScreenerScriptColumn]:
    """Each owner's first `MAX_COLUMNS` (by age), oldest due first. `columns` come ordered by
    `created_at, id`."""
    seen: Counter[str] = Counter()
    out = []
    for column in columns:
        seen[column.owner_id] += 1
        if seen[column.owner_id] <= sx.MAX_COLUMNS:
            out.append(column)
    return sorted(out, key=lambda c: (s.aware(c.computed_at or c.created_at), c.id))


@router.get("/work", dependencies=ServiceOnly)
def work(request: Request, response: Response, session: SystemSessionDep) -> dict[str, Any] | None:
    """The oldest due column, marked running; null when nothing is due."""
    set_no_cache(response)
    run = sx.current_run(session, sx.active_provider(request.app))
    if run is None:
        return None
    # Read now: a commit or rollback below would expire the row.
    as_of = run.target_date
    symbols = _universe(session)
    if not symbols:
        return None
    col = m.ScreenerScriptColumn
    now = _now()
    columns = session.scalars(select(col).order_by(col.created_at, col.id)).all()
    for column in _servable(list(columns)):
        script = owned_get(session, m.UserScript, column.script_id, owner_id=column.owner_id)
        try:
            script, manifest, inputs = sx.checked_inputs(script, column.output, column.inputs)
        except sx.ColumnError:
            continue  # the column list shows why
        key = sx.run_key(script, column, run)
        if not sx.is_due(column, key, now):
            continue
        same = column.claim_key == key
        attempts = column.attempts if same else 0
        if same and column.status == "running":  # the earlier hand-out was abandoned
            attempts += 1
        out = {
            "columnId": column.id,
            "ownerId": column.owner_id,
            "key": key,
            "scriptId": script.id,
            "revision": script.revision,
            "source": script.source,
            "manifest": manifest,
            "inputs": inputs,
            "output": column.output,
            "symbols": symbols,
            "asOf": as_of.isoformat(),
        }
        exhausted = attempts >= sx.MAX_ATTEMPTS
        # Conditional: another poll that claimed it meanwhile wins.
        claimed = session.execute(
            update(col)
            .where(
                col.id == column.id,
                or_(
                    col.claim_key.is_(None),
                    col.claim_key != key,
                    col.status.is_distinct_from("running"),
                    col.claimed_at < now - sx.CLAIM_TTL,
                ),
            )
            .values(
                claim_key=key,
                status="error" if exhausted else "running",
                claimed_at=now,
                attempts=attempts,
                error="the run did not finish" if exhausted else None,
            )
            .execution_options(synchronize_session=False)
        )
        if store.rowcount(claimed) != 1:
            session.rollback()
            continue
        # A run starts over: only the finished values stay.
        value = m.ScreenerScriptValue
        staged = [value.column_id == column.id]
        if column.done_key is not None:
            staged.append(value.key != column.done_key)
        session.execute(delete(value).where(*staged))
        session.commit()
        if exhausted:
            continue
        return out
    return None


@router.get("/bars", dependencies=ServiceOnly)
def bars(
    response: Response,
    session: SystemSessionDep,
    settings: SettingsDep,
    symbols: Annotated[str, Query(min_length=1, max_length=sx.MAX_BAR_SYMBOLS * 33)],
    as_of: Annotated[date, Query(alias="asOf")],
) -> dict[str, Any]:
    """Stored completed daily bars up to `asOf`; never a provider call."""
    wanted = list(dict.fromkeys(u for x in symbols.split(",") if (u := x.strip().upper())))
    if len(wanted) > sx.MAX_BAR_SYMBOLS:
        raise HTTPException(422, f"at most {sx.MAX_BAR_SYMBOLS} symbols")
    set_no_cache(response)
    return {"series": sx.daily_series(session, wanted, as_of, _now(), settings.screener_tz)}


@router.post("/results", dependencies=ServiceOnly)
def results(request: Request, session: SystemSessionDep, body: ResultsIn) -> dict[str, bool]:
    """Store a batch of a run; the last one swaps the new values in, or records the failure.
    409 when the run is no longer the column's current one."""
    column = owned_get(session, m.ScreenerScriptColumn, body.column_id, owner_id=body.owner_id)
    key = None
    run = sx.current_run(session, sx.active_provider(request.app))
    if column is not None and run is not None:
        script = owned_get(session, m.UserScript, column.script_id, owner_id=column.owner_id)
        try:
            script, _, _ = sx.checked_inputs(script, column.output, column.inputs)
            key = sx.run_key(script, column, run)
        except sx.ColumnError:
            key = None
    if (
        column is None
        or key != body.key
        or column.claim_key != body.key
        or column.status != "running"
    ):
        raise HTTPException(409, "this run is no longer current")
    values = {v.symbol: v for v in body.values}
    for item in values.values():
        if any(x is not None and not math.isfinite(x) for x in (item.value, item.prev)):
            raise HTTPException(422, "values must be finite numbers or null")
    if values:
        sym = m.ScreenerSymbol
        known = set(session.scalars(select(sym.symbol).where(sym.symbol.in_(list(values)))))
        if len(known) != len(values):
            raise HTTPException(422, "symbol outside the screener universe")

    value = m.ScreenerScriptValue
    mine = (value.owner_id == column.owner_id, value.column_id == column.id)
    now = s.now()
    column.claimed_at = now
    error = body.error
    if error is None and body.done and not sx.any_daily_bars(session, _universe(session)):
        error = "no daily prices are stored yet"  # an all-null column must not look ready
    if error is not None:
        # The previous key's values stay.
        session.execute(delete(value).where(*mine, value.key == body.key))
        column.status = "error"
        column.error = sx.error_text(error)
        column.attempts += 1
    else:
        if values:
            session.execute(
                delete(value).where(*mine, value.key == body.key, value.symbol.in_(list(values)))
            )
            session.add_all(
                value(
                    owner_id=column.owner_id,
                    column_id=column.id,
                    key=body.key,
                    symbol=symbol,
                    value=item.value,
                    prev=item.prev,
                )
                for symbol, item in values.items()
            )
        if body.done:
            session.flush()
            session.execute(delete(value).where(*mine, value.key != body.key))
            column.done_key = body.key
            column.computed_at = now
            column.failed = body.failed
            column.status = None
            column.error = None
    session.commit()
    return {"ok": True}


# ------------------------------------------------------------------ the user


def _service_online(request: Request) -> bool:
    state: ServiceState = request.app.state.alerts_service
    if state.heartbeat is None or state.last_at is None:
        return False
    return state.heartbeat.screener is not False and s.now() - state.last_at < ONLINE_WITHIN


def _get(session: OwnedSessionDep, column_id: str) -> m.ScreenerScriptColumn:
    row = owned_get(session, m.ScreenerScriptColumn, column_id)
    if row is None:
        raise HTTPException(
            404, {"code": "unknown_column", "message": f"script column not found: {column_id}"}
        )
    return row


def _out(
    request: Request, session: OwnedSessionDep, column: m.ScreenerScriptColumn
) -> dict[str, Any]:
    run = sx.current_run(session, sx.active_provider(request.app))
    return sx.column_out(session, column, run, _now())


def _check(session: OwnedSessionDep, body: ColumnIn) -> None:
    script = owned_get(session, m.UserScript, body.script_id)
    try:
        sx.check_new(script, body.output, body.inputs)
    except sx.ColumnError as exc:
        raise _error(exc) from None


@router.get("")
def list_columns(request: Request, response: Response, session: OwnedSessionDep) -> dict[str, Any]:
    set_no_cache(response)
    run = sx.current_run(session, sx.active_provider(request.app))
    now = _now()
    return {
        "columns": [sx.column_out(session, c, run, now) for c in sx.own_columns(session)],
        "max": sx.MAX_COLUMNS,
        "serviceOnline": _service_online(request),
    }


@router.post("", status_code=201)
def create_column(request: Request, session: OwnedSessionDep, body: ColumnIn) -> dict[str, Any]:
    if len(sx.own_columns(session)) >= sx.MAX_COLUMNS:
        raise _error(sx.ColumnError("too_many", f"at most {sx.MAX_COLUMNS} script columns"))
    _check(session, body)
    row = m.ScreenerScriptColumn(
        id=s.new_id(),
        script_id=body.script_id,
        output=body.output,
        inputs=body.inputs,
        name=body.name,
        failed=0,
        attempts=0,
        created_at=s.now(),
    )
    session.add(row)
    session.commit()
    return _out(request, session, row)


@router.put("/{column_id}")
def update_column(
    request: Request, session: OwnedSessionDep, column_id: str, body: ColumnIn
) -> dict[str, Any]:
    """Old values stay visible (stale) until a run for the new definition finishes."""
    row = _get(session, column_id)
    _check(session, body)
    row.script_id, row.output = body.script_id, body.output
    row.inputs, row.name = body.inputs, body.name
    session.commit()
    return _out(request, session, row)


@router.delete("/{column_id}", status_code=204)
def delete_column(session: OwnedSessionDep, column_id: str) -> Response:
    row = _get(session, column_id)
    value = m.ScreenerScriptValue
    session.execute(delete(value).where(value.owner_id == row.owner_id, value.column_id == row.id))
    session.delete(row)
    session.commit()
    return Response(status_code=204)
