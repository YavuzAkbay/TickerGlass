"""Imported data, `/api/local` (docs/design/local-bars.md): list, import and delete the
`LOCAL:` symbols of this instance. Everyone reads; only admins write. The bars themselves
are read through the market routes."""

from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from ..deps import AdminDep, LocalStoreDep, SettingsDep, UserDep
from ..intervals import IntervalSpec, resolve_interval
from ..localns import MAX_LOCAL_SYMBOL_LEN, is_local_symbol
from ..services.local import ImportMode, ImportRequest, SymbolType
from ..services.local_csv import DateOrder, DecimalMark, ImportRefused
from ._cache_headers import set_no_cache

router = APIRouter(prefix="/local", tags=["local"])

#: Largest CSV upload.
MAX_UPLOAD_BYTES = 32 * 1024 * 1024
#: Required: not a type a cross-origin page can send without a CORS preflight.
CSV_TYPE = "text/csv"

ColumnName = Annotated[str | None, Query(min_length=1, max_length=200)]


def _symbol(value: str) -> str:
    symbol = value.strip().upper()
    if not is_local_symbol(symbol):
        raise HTTPException(
            422,
            f"symbol must be LOCAL:NAME of at most {MAX_LOCAL_SYMBOL_LEN} characters, NAME "
            "being letters and digits with single '.', '_' or '-' between them",
        )
    return symbol


def _interval(name: str) -> IntervalSpec:
    try:
        return resolve_interval(name)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/symbols")
def list_symbols(_: UserDep, store: LocalStoreDep, response: Response) -> list[dict[str, Any]]:
    set_no_cache(response)
    return store.list_symbols()


async def _read_csv(request: Request) -> bytes:
    """The request body, refused with 413 up front from `Content-Length` and while reading
    for bodies without one (chunked)."""
    too_large = HTTPException(413, f"upload larger than {MAX_UPLOAD_BYTES} bytes")
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > MAX_UPLOAD_BYTES:
        raise too_large
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_UPLOAD_BYTES:
            raise too_large
        chunks.append(chunk)
    return b"".join(chunks)


@router.post("/symbols/{symbol}/bars", response_model=None)
async def import_bars(
    _: AdminDep,
    store: LocalStoreDep,
    settings: SettingsDep,
    request: Request,
    symbol: str,
    interval: Annotated[str, Query(max_length=8)],
    timezone: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    mode: ImportMode = "replace",
    dry_run: Annotated[bool, Query(alias="dryRun")] = False,
    name: Annotated[str | None, Query(max_length=200)] = None,
    kind: Annotated[SymbolType | None, Query(alias="type")] = None,
    currency: Annotated[str | None, Query(pattern=r"^[A-Za-z0-9]{1,10}$")] = None,
    date_order: Annotated[DateOrder, Query(alias="dateOrder")] = "auto",
    decimal: DecimalMark = "auto",
    time_column: Annotated[ColumnName, Query(alias="timeColumn")] = None,
    clock_column: Annotated[ColumnName, Query(alias="clockColumn")] = None,
    open_column: Annotated[ColumnName, Query(alias="openColumn")] = None,
    high_column: Annotated[ColumnName, Query(alias="highColumn")] = None,
    low_column: Annotated[ColumnName, Query(alias="lowColumn")] = None,
    close_column: Annotated[ColumnName, Query(alias="closeColumn")] = None,
    adj_close_column: Annotated[ColumnName, Query(alias="adjCloseColumn")] = None,
    volume_column: Annotated[ColumnName, Query(alias="volumeColumn")] = None,
) -> dict[str, Any] | JSONResponse:
    """Import the CSV body (`Content-Type: text/csv`) as `symbol`'s series of `interval`.
    `mode=replace` swaps the series, `merge` upserts by time; `dryRun=true` only reports.
    Absent `timezone`, `name`, `type` and `currency` keep what is stored. 415 for another
    content type, 413 over the upload, row or instance limit, 422 for a file that cannot be
    mapped or a `timezone` other than that of stored bars the import would keep
    (`{"detail", "headers"}`)."""
    symbol = _symbol(symbol)
    spec = _interval(interval)
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != CSV_TYPE:
        raise HTTPException(415, f"Content-Type must be {CSV_TYPE}")
    columns = {
        "time": time_column,
        "clock": clock_column,
        "open": open_column,
        "high": high_column,
        "low": low_column,
        "close": close_column,
        "adjClose": adj_close_column,
        "volume": volume_column,
    }
    wanted = ImportRequest(
        spec=spec,
        timezone=timezone,
        mode=mode,
        dry_run=dry_run,
        name=(name or "").strip() or None,
        type=kind,
        # "usd" is meant as USD; mixed case is kept ("GBp" is pence).
        currency=currency.upper() if currency is not None and currency.islower() else currency,
        date_order=date_order,
        decimal=decimal,
        columns={key: value for key, value in columns.items() if value is not None},
    )
    data = await _read_csv(request)
    try:
        # Parsing and writing are slow for large files: off the event loop.
        return await run_in_threadpool(
            store.import_csv, symbol, data, wanted, max_rows=settings.local_bars_max_rows
        )
    except ImportRefused as exc:
        return JSONResponse({"detail": exc.detail, "headers": exc.headers}, status_code=exc.status)


@router.delete("/symbols/{symbol}", status_code=204)
def delete_symbol(
    _: AdminDep,
    store: LocalStoreDep,
    symbol: str,
    interval: Annotated[str | None, Query(max_length=8)] = None,
) -> Response:
    """Delete an imported symbol with its bars, or only its `interval` series."""
    symbol = _symbol(symbol)
    name = None if interval is None else _interval(interval).name
    if not store.delete(symbol, name):
        what = f"no {name} series of {symbol}" if name else f"symbol not found: {symbol}"
        raise HTTPException(404, what)
    return Response(status_code=204)
