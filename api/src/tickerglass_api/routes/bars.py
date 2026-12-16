import contextvars
import logging
import math
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel

from ..breadthns import is_breadth
from ..deps import BarServiceDep, UpstreamGuardDep
from ..intervals import IntervalSpec, resolve_interval
from ..localns import is_local
from ..providers.guard import Priority, UpstreamGuard
from ..services.bars import BarService
from ._cache_headers import set_max_age, set_no_cache
from ._priority import PriorityDep
from ._symbol import SymbolParam, clean_symbol_list

router = APIRouter(tags=["bars"])
logger = logging.getLogger(__name__)

HISTORY_MAX_AGE_S = 300
# A page ending this many bar intervals before now holds only closed, settled bars.
SETTLED_BARS = 2
# Unix-second bounds for `from`/`to`: 1900-01-01 (old index history is pre-1970) to 2100-01-01.
# Anything wider is a client bug and would overflow the database integer.
MIN_TS = -2_208_988_800
MAX_TS = 4_102_444_800
MAX_SPARKLINE_SYMBOLS = 50
SPARKLINE_WORKERS = 4
SPARKLINE_MAX_AGE_S = 60
# One pool for all requests: concurrent chunk calls share these workers instead of each
# spawning their own. Workers only run `load` (they never wait on other tasks), so queuing is safe.
_SPARKLINE_POOL = ThreadPoolExecutor(max_workers=SPARKLINE_WORKERS, thread_name_prefix="sparkline")


class BarsResponse(BaseModel):
    """Columnar bars. `t` is bar open time in unix seconds (UTC)."""

    symbol: str
    interval: str
    adjusted: bool
    prepost: bool
    t: list[int]
    o: list[float]
    h: list[float]
    l: list[float]  # noqa: E741
    c: list[float]
    v: list[float]
    hasMore: bool


@router.get("/bars", response_model=BarsResponse)
def get_bars(
    response: Response,
    bars: BarServiceDep,
    guard: UpstreamGuardDep,
    priority: PriorityDep,
    symbol: SymbolParam,
    interval: str = "1d",
    start: Annotated[
        int | None,
        Query(alias="from", description="Inclusive unix seconds", ge=MIN_TS, le=MAX_TS),
    ] = None,
    end: Annotated[
        int | None,
        Query(alias="to", description="Exclusive unix seconds", ge=MIN_TS, le=MAX_TS),
    ] = None,
    limit: Annotated[int, Query(ge=1, le=20_000)] = 2000,
    adjusted: bool = False,
    prepost: bool = False,
) -> BarsResponse:
    """Most recent `limit` bars in [from, to). Page backwards by passing the
    oldest returned `t` as the next `to`, while `hasMore` is true. Upstream calls run at
    `interactive` priority unless the `X-TickerGlass-Priority` header asks for a lower one."""
    try:
        spec = resolve_interval(interval)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    out = load_bars(
        bars,
        guard,
        priority,
        symbol,
        spec,
        start=start,
        end=end,
        limit=limit,
        adjusted=adjusted,
        prepost=prepost,
    )
    # Imported history changes with a re-import, however old.
    settled = end is not None and end <= time.time() - SETTLED_BARS * spec.seconds
    if settled and not is_local(symbol) and not is_breadth(symbol):
        set_max_age(response, HISTORY_MAX_AGE_S)
    else:
        set_no_cache(response)
    return out


def load_bars(
    bars: BarService,
    guard: UpstreamGuard,
    priority: Priority,
    symbol: str,
    spec: IntervalSpec,
    *,
    start: int | None,
    end: int | None,
    limit: int,
    adjusted: bool,
    prepost: bool,
) -> BarsResponse:
    """The columnar bars of `GET /bars`; the MCP `get_bars` tool reads them the same way."""
    with guard.priority(priority):
        res = bars.get_bars(
            symbol, spec, prepost, start=start, end=end, limit=limit, adjusted=adjusted
        )
    df = res.bars
    return BarsResponse(
        symbol=symbol.upper(),
        interval=spec.name,
        adjusted=adjusted,
        prepost=bars.effective_prepost(symbol, spec, prepost),
        t=df["ts"].astype("int64").tolist(),
        o=df["open"].tolist(),
        h=df["high"].tolist(),
        l=df["low"].tolist(),
        c=df["close"].tolist(),
        v=df["volume"].tolist(),
        hasMore=res.has_more,
    )


class Sparkline(BaseModel):
    """Daily closes, oldest first; `time` holds each bar's open time in unix seconds."""

    closes: list[float]
    time: list[int]


@router.get("/sparklines", response_model=dict[str, Sparkline | None])
def get_sparklines(
    response: Response,
    bars: BarServiceDep,
    guard: UpstreamGuardDep,
    symbols: Annotated[str, Query(min_length=1, max_length=2000)],
    limit: Annotated[int, Query(ge=2, le=400)] = 30,
) -> dict[str, Sparkline | None]:
    """Last `limit` daily closes for several symbols in one call, keyed by upper-cased symbol.
    A symbol that is unknown or fails (rate limit, outage) maps to null instead of failing the
    whole call. Reads the same bars path as `/bars` (cached database bars are reused), always
    at `background` priority: it never waits for tokens and leaves the burst reserve to charts."""
    parsed = list(dict.fromkeys(s.upper() for s in clean_symbol_list(symbols)))
    if not parsed:
        raise HTTPException(422, "symbols must not be empty")
    if len(parsed) > MAX_SPARKLINE_SYMBOLS:
        raise HTTPException(422, f"at most {MAX_SPARKLINE_SYMBOLS} symbols")
    spec = resolve_interval("1d")

    def load(symbol: str) -> Sparkline | None:
        if len(symbol) > 32:
            return None
        try:
            with guard.priority("background"):
                df = bars.get_bars(symbol, spec, False, limit=limit).bars
        except Exception as exc:  # noqa: BLE001 - one bad symbol must not fail the batch
            logger.debug("sparkline for %s failed: %s", symbol, exc)
            return None
        closes: list[float] = []
        times: list[int] = []
        for ts, close in zip(df["ts"].astype("int64").tolist(), df["close"].tolist(), strict=True):
            if math.isfinite(close):
                closes.append(close)
                times.append(ts)
        return Sparkline(closes=closes, time=times) if closes else None

    # Worker threads start with an empty context; run each in a copy of this one.
    futures = [_SPARKLINE_POOL.submit(contextvars.copy_context().run, load, s) for s in parsed]
    out = {s: f.result() for s, f in zip(parsed, futures, strict=True)}
    if any(v is None for v in out.values()) or any(is_local(s) or is_breadth(s) for s in parsed):
        # A null may be a transient failure (rate limit, outage): the browser must retry it.
        # Imported bars change with a re-import, breadth series with every nightly run.
        set_no_cache(response)
    else:
        set_max_age(response, SPARKLINE_MAX_AGE_S)
    return out
