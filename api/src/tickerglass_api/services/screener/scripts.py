"""Script columns (docs/screener.md): one plot output of a saved script, evaluated over the
screener universe by the alerts service. The API never runs script code; it hands out work,
serves stored daily bars and stores what comes back.

A column is due when its run key (script revision, output, inputs and the last finished
snapshot date) differs from `done_key`. A run writes its values under the new key, and only a
successful end swaps it in.
"""

import hashlib
import json
import math
from collections.abc import Mapping
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ... import models as m
from ...ownership import is_system, owned_get
from ...providers.exchanges import split_symbol
from ...userdata.schemas import aware
from ..cache_source import SCRIPT_RUN_FLOOR_KEY
from .fields import SCRIPT_PREFIX, script_field
from .schemas import FieldDef

MAX_COLUMNS = 5
MAX_ATTEMPTS = 3
RETRY_AFTER = timedelta(hours=1)
CLAIM_TTL = timedelta(minutes=5)
#: Daily bars of one symbol a script sees.
BARS_PER_SYMBOL = 450
MAX_BAR_SYMBOLS = 25
BARS_TIMEZONE = "America/New_York"
_FINISHED = ("done", "partial")
#: `USER_SCRIPT_API_VERSION` of packages/indicators: older manifests are stale.
SCRIPT_API_VERSION = 1
MAX_STRING_INPUT = 200
PRICE_SOURCES = ("open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4", "hlcc4")


class ColumnError(Exception):
    """A column that cannot be saved or run; `code` is the API's error code."""

    def __init__(self, code: str, message: str, status: int = 422) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


# ------------------------------------------------------------------ manifest


def _number(value: object) -> bool:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _input_problem(definition: Mapping[str, Any], value: object) -> str | None:
    """Why `value` does not fit an input definition of the manifest, else None."""
    kind = definition.get("kind")
    if kind in ("int", "float", "time"):
        if not _number(value):
            return "must be a finite number"
        assert isinstance(value, int | float)
        if kind == "int" and value != int(value):
            return "must be a whole number"
        low, high = definition.get("min"), definition.get("max")
        if _number(low) and value < low:  # type: ignore[operator]
            return f"must be at least {low}"
        if _number(high) and value > high:  # type: ignore[operator]
            return f"must be at most {high}"
        return None
    if kind == "bool":
        return None if isinstance(value, bool) else "must be true or false"
    if not isinstance(value, str) or len(value) > MAX_STRING_INPUT:
        return "must be a short string"
    if kind == "source":
        return None if value in PRICE_SOURCES else "is not a price source"
    if kind == "enum":
        options = definition.get("options")
        return None if isinstance(options, list) and value in options else "is not an option"
    return None if kind == "color" else "has an unsupported kind"


def _input_defs(manifest: Mapping[str, Any]) -> dict[str, Mapping[str, Any]]:
    raw = manifest.get("inputs")
    if not isinstance(raw, dict):
        return {}
    return {k: v for k, v in raw.items() if isinstance(v, dict)}


def _plot(manifest: Mapping[str, Any], output: str) -> Mapping[str, Any] | None:
    raw = manifest.get("outputs")
    for item in raw if isinstance(raw, list) else ():
        if isinstance(item, dict) and item.get("id") == output and item.get("type") == "plot":
            return item
    return None


def resolve_inputs(manifest: Mapping[str, Any], inputs: Mapping[str, Any]) -> dict[str, Any]:
    """Every input of the manifest: the given value, else its default. Raises `ColumnError`
    for a value that does not fit; keys the manifest does not have are ignored."""
    out: dict[str, Any] = {}
    for key, definition in _input_defs(manifest).items():
        if key not in inputs:
            out[key] = definition.get("default")
            continue
        problem = _input_problem(definition, inputs[key])
        if problem is not None:
            raise ColumnError("bad_inputs", f"input {key[:64]!r} {problem}")
        out[key] = inputs[key]
    return out


def checked_inputs(
    script: m.UserScript | None, output: str, inputs: Mapping[str, Any]
) -> tuple[m.UserScript, dict[str, Any], dict[str, Any]]:
    """`(script, manifest, resolved inputs)` of a column that can run, else `ColumnError`."""
    if script is None:
        raise ColumnError("unknown_script", "script was deleted", 404)
    manifest = script.manifest
    if not isinstance(manifest, dict) or script.api_version != SCRIPT_API_VERSION:
        raise ColumnError(
            "no_manifest", "the script has no current manifest: save it so that it compiles"
        )
    if manifest.get("repaints"):
        raise ColumnError("repaints", "scripts that repaint cannot be screener columns")
    if _plot(manifest, output) is None:
        raise ColumnError("bad_output", "the output is not a plot of the script")
    return script, manifest, resolve_inputs(manifest, inputs)


def check_new(script: m.UserScript | None, output: str, inputs: Mapping[str, Any]) -> None:
    """The checks of a column being saved: also refuses inputs the manifest does not have."""
    if script is None:
        raise ColumnError("unknown_script", "unknown script", 404)
    _, manifest, _ = checked_inputs(script, output, inputs)
    unknown = sorted(set(inputs) - set(_input_defs(manifest)))
    if unknown:
        raise ColumnError("bad_inputs", f"the script has no input {unknown[0][:64]!r}")


def active_provider(app: Any) -> str:
    """The provider id as snapshot runs record it."""
    screener = getattr(app.state.market_stack, "screener", None)
    if screener is not None:
        return str(screener.provider_id)
    spec = getattr(app.state, "provider_spec", None)
    return str(spec.id if spec is not None else "custom")[:16]


def current_run(session: Session, provider: str) -> m.ScreenerRun | None:
    """The snapshot run columns are computed for: the newest finished one that refreshed any
    symbol (a rerun with nothing to do, or one that failed everywhere, changes nothing),
    unless it is of another provider or older than the last cache wipe."""
    run = m.ScreenerRun
    row = session.scalars(
        select(run)
        .where(run.kind == "snapshot", run.status.in_(_FINISHED), run.done > 0)
        .order_by(run.id.desc())
        .limit(1)
    ).first()
    floor = session.get(m.AppMeta, SCRIPT_RUN_FLOOR_KEY)
    if row is None or row.provider != provider or (floor is not None and row.id <= floor.value):
        return None
    return row


def run_key(script: m.UserScript, column: m.ScreenerScriptColumn, run: m.ScreenerRun) -> str:
    parts = [
        script.id,
        script.revision,
        aware(script.created_at).isoformat(),  # an id deleted and created again
        column.output,
        column.inputs,
        run.id,
        run.provider,
    ]
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).hexdigest()


def error_text(raw: str) -> str:
    """A worker's error message without NUL and control characters, capped for the column."""
    text = "".join(c if c.isprintable() else " " for c in raw).strip()
    return text[:500] or "the run failed"


def is_due(column: m.ScreenerScriptColumn, key: str, now: datetime) -> bool:
    if key == column.done_key:
        return False
    if key != column.claim_key or column.claimed_at is None:
        return True
    age = now - aware(column.claimed_at)
    if column.status == "error":
        return column.attempts < MAX_ATTEMPTS and age >= RETRY_AFTER
    return age >= CLAIM_TTL


# ------------------------------------------------------------------ user side


def _epoch(value: datetime | None) -> int | None:
    return None if value is None else int(aware(value).timestamp())


def column_out(
    session: Session,
    column: m.ScreenerScriptColumn,
    run: m.ScreenerRun | None,
    now: datetime,
) -> dict[str, Any]:
    """The wire shape of a column of the session's owner, with its derived status."""
    script = owned_get(session, m.UserScript, column.script_id, owner_id=column.owner_id)
    value = m.ScreenerScriptValue
    covered = 0
    if column.done_key is not None:
        covered = (
            session.scalar(
                select(func.count())
                .select_from(value)
                .where(
                    value.owner_id == column.owner_id,
                    value.column_id == column.id,
                    value.key == column.done_key,
                    value.value.is_not(None),
                )
            )
            or 0
        )
    has_values = column.done_key is not None
    status, error = "stale" if has_values else "waiting", None
    title: str | None = None
    try:
        script_row, manifest, _ = checked_inputs(script, column.output, column.inputs)
        plot = _plot(manifest, column.output)
        raw = plot.get("title") if plot is not None else None
        title = raw if isinstance(raw, str) else None
        key = None if run is None else run_key(script_row, column, run)
        if key is not None and key == column.done_key:
            status = "ready"
        elif key is not None and key == column.claim_key:
            if column.status == "error":
                status, error = "error", column.error
            elif column.status == "running" and not is_due(column, key, now) and not has_values:
                status = "running"
    except ColumnError as exc:
        status, error = "error", exc.message
    return {
        "id": column.id,
        "fieldId": script_field_id(column.id),
        "scriptId": column.script_id,
        "scriptName": script.name if script is not None else None,
        "output": column.output,
        "outputTitle": title,
        "inputs": column.inputs,
        "name": column.name,
        "status": status,
        "error": error,
        "computedAt": _epoch(column.computed_at),
        "failed": column.failed,
        "covered": covered,
    }


def script_field_id(column_id: str) -> str:
    return SCRIPT_PREFIX + column_id


def own_columns(session: Session) -> list[m.ScreenerScriptColumn]:
    """The columns of an owner-scoped session, oldest first."""
    column = m.ScreenerScriptColumn
    return list(session.scalars(select(column).order_by(column.created_at, column.id)))


def script_definitions(session: Session, provider: str) -> list[FieldDef]:
    """The caller's columns as fields of `GET /screener/fields` (none for the alerts service)."""
    if is_system(session):
        return []
    out: list[FieldDef] = []
    now = datetime.now(UTC)
    values = m.ScreenerScriptValue.__table__
    run = current_run(session, provider)
    for column in own_columns(session):
        spec = script_field(column.id, values.c.value, values.c.prev)
        status = column_out(session, column, run, now)["status"]
        has_values = column.done_key is not None
        out.append(
            spec.definition(fundamentals=True).model_copy(
                update={
                    "label": column.name,
                    "available": has_values or status != "error",
                    "stale": has_values and status != "ready",
                }
            )
        )
    return out


# ------------------------------------------------------------------ bars


def any_daily_bars(session: Session, symbols: list[str]) -> bool:
    """Whether any of `symbols` has a stored daily bar."""
    bar = m.Bar
    found = session.scalar(
        select(bar.symbol)
        .where(bar.symbol.in_(symbols), bar.interval == "1d", bar.prepost.is_(False))
        .limit(1)
    )
    return found is not None


def _static_hours(symbol: str, cls: str | None) -> tuple[str | None, str | None]:
    """`(timezone, session)` known without stored metadata, else None each: crypto and FX
    trade around the clock, a Yahoo suffix names its exchange, a plain stock or ETF is a US
    listing. Futures and indices have no static rule."""
    if cls == "crypto":
        return "UTC", "0000-2359"
    if symbol.endswith("=X"):
        return None, "0000-2359"
    _, exchange = split_symbol(symbol)
    if exchange is not None:
        return exchange.timezone, exchange.session
    if cls in ("stocks", "etfs") and not any(c in symbol for c in ".=^"):
        return "America/New_York", "0930-1600"
    return None, None


def bars_cutoff(as_of: date, zone: str, now: datetime, *, crypto: bool) -> int:
    """Exclusive unix-time bound of the completed daily bars dated `as_of` or earlier (a bar
    is dated in its symbol's zone, crypto in UTC, where today's bar is still forming)."""
    last = as_of
    if crypto:
        last = min(as_of, now.astimezone(UTC).date() - timedelta(days=1))
        tz: Any = UTC
    else:
        try:
            tz = ZoneInfo(zone)
        except (ZoneInfoNotFoundError, ValueError):
            tz = ZoneInfo(BARS_TIMEZONE)
    return int(datetime.combine(last + timedelta(days=1), time(), tz).timestamp())


def _volume(value: float | None) -> float:
    return value if value is not None and math.isfinite(value) else 0.0


def _zone(info: object) -> str | None:
    """The IANA zone of stored symbol metadata, None when it has no usable one."""
    zone = info.get("timezone") if isinstance(info, dict) else None
    if not isinstance(zone, str) or not zone:
        return None
    try:
        ZoneInfo(zone)
    except (ZoneInfoNotFoundError, ValueError):
        return None
    return zone


def _session_hours(info: object) -> str | None:
    """The trading session of stored symbol metadata, as `GET /symbols/{symbol}` gives it to
    the alerts service."""
    value = info.get("session") if isinstance(info, dict) else None
    return value if isinstance(value, str) else None


def daily_series(
    session: Session, symbols: list[str], as_of: date, now: datetime, default_zone: str
) -> dict[str, dict[str, Any]]:
    """The last `BARS_PER_SYMBOL` completed daily bars of each symbol, from `bars` only (one
    primary-key range read per symbol). Symbols without bars are left out."""
    meta = {
        symbol: data
        for symbol, data in session.execute(
            select(m.SymbolMeta.symbol, m.SymbolMeta.data).where(m.SymbolMeta.symbol.in_(symbols))
        )
    }
    classes = {
        symbol: cls
        for symbol, cls in session.execute(
            select(m.ScreenerSymbol.symbol, m.ScreenerSymbol.cls).where(
                m.ScreenerSymbol.symbol.in_(symbols)
            )
        )
    }
    bar = m.Bar
    fallback = _zone({"timezone": default_zone}) or BARS_TIMEZONE
    out: dict[str, dict[str, Any]] = {}
    for symbol in symbols:
        crypto = classes.get(symbol) == "crypto"
        static_zone, static_session = _static_hours(symbol, classes.get(symbol))
        zone = "UTC" if crypto else _zone(meta.get(symbol)) or static_zone or fallback
        hours = _session_hours(meta[symbol]) if symbol in meta else static_session
        cutoff = bars_cutoff(as_of, zone, now, crypto=crypto)
        rows = session.execute(
            select(bar.ts, bar.open, bar.high, bar.low, bar.close, bar.volume)
            .where(
                bar.symbol == symbol,
                bar.interval == "1d",
                bar.prepost.is_(False),
                bar.ts < cutoff,
            )
            .order_by(bar.ts.desc())
            .limit(BARS_PER_SYMBOL)
        ).all()
        series: dict[str, list[float]] = {
            k: [] for k in ("time", "open", "high", "low", "close", "volume")
        }
        for ts, o, h, low, close, volume in reversed(rows):
            if close is None or not math.isfinite(close):
                continue
            series["time"].append(int(ts))
            # Same gap filling as the snapshot's built-in technicals.
            for name, price in (("open", o), ("high", h), ("low", low)):
                series[name].append(price if price is not None and math.isfinite(price) else close)
            series["close"].append(close)
            series["volume"].append(_volume(volume))
        if series["time"]:
            out[symbol] = {
                **series,
                "timezone": zone,
                "session": hours,
            }
    return out
