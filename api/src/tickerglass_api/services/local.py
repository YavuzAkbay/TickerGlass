"""Imported symbols (`LOCAL:<NAME>`, docs/design/local-bars.md): storage, import and the
reads the market services delegate here. Nothing in this module calls a provider.

A series is served as stored; otherwise it is derived from a finer stored one (see
`_plan`), reading only as much of the source as the requested page needs. Bars live in
their own tables, which the cache wipe, pruning and cache clear never touch.
"""

import logging
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np
import pandas as pd
from sqlalchemy import Engine, delete, exists, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..intervals import DAY, INTERVALS, IntervalSpec
from ..models import LocalBar, LocalSymbol
from ..providers.base import BAR_COLUMNS, SymbolNotFound
from ..providers.resample import Rule, resample_bars
from .local_csv import DateOrder, DecimalMark, ImportRefused, ParsedCsv, parse_csv
from .sessions import StoredInfo

log = logging.getLogger(__name__)

SymbolType = Literal["equity", "index", "crypto", "forex", "future", "etf"]
ImportMode = Literal["replace", "merge"]

LOCAL_EXCHANGE = "LOCAL"
#: Stored types the app's metadata names differently.
_APP_TYPES = {"crypto": "cryptocurrency", "forex": "currency"}
_TYPE_LABELS = {
    "equity": "Equity",
    "index": "Index",
    "crypto": "Crypto",
    "forex": "Forex",
    "future": "Future",
    "etf": "ETF",
}
_VALUES = ("open", "high", "low", "close", "adj_close", "volume")
_WRITE_BATCH = 5000
#: Source rows read at first when deriving a series, and the most read at once: the chunk
#: doubles until the page is full.
_FIRST_CHUNK = 5000
_MAX_CHUNK = 100_000
#: More than the length of one derived bar, per target: how far past `from` and `to`
#: source bars are read so that every bar inside the range is complete.
_REACH = {"1d": 2 * DAY, "5d": 8 * DAY, "1wk": 8 * DAY, "1mo": 32 * DAY, "3mo": 94 * DAY}
_INTRADAY_REACH = 2 * DAY
_CALENDAR: dict[str, tuple[Rule, int]] = {
    "5d": ("week", 1),
    "1wk": ("week", 1),
    "1mo": ("quarter", 1),
    "3mo": ("quarter", 3),
}
#: Newest bars looked at to tell how many decimals prices have.
_PRICE_SAMPLE = 500

Row = dict[str, Any]
Step = tuple[Rule, int]


@dataclass(frozen=True)
class ImportRequest:
    spec: IntervalSpec
    #: None: the stored zone, else UTC.
    timezone: str | None = None
    mode: ImportMode = "replace"
    dry_run: bool = False
    #: None keeps what is stored (defaults for a new symbol).
    name: str | None = None
    type: SymbolType | None = None
    currency: str | None = None
    date_order: DateOrder = "auto"
    decimal: DecimalMark = "auto"
    columns: Mapping[str, str] = field(default_factory=dict)


class LocalStore:
    """Reads are stateless; writes of one instance are serialized, so the instance row
    limit holds across concurrent imports."""

    def __init__(self, engine: Engine) -> None:
        self._engine = engine
        self._write = threading.Lock()

    # -- metadata ------------------------------------------------------------

    def list_symbols(self) -> list[Row]:
        """Every imported symbol with its stored series, by symbol."""
        stats = select(
            LocalBar.symbol,
            LocalBar.interval,
            func.count(),
            func.min(LocalBar.ts),
            func.max(LocalBar.ts),
        ).group_by(LocalBar.symbol, LocalBar.interval)
        order = list(INTERVALS)
        with Session(self._engine) as s:
            rows = s.scalars(select(LocalSymbol).order_by(LocalSymbol.symbol)).all()
            series: dict[str, list[Row]] = {}
            for symbol, interval, count, first, last in s.execute(stats):
                series.setdefault(symbol, []).append(
                    {"interval": interval, "bars": count, "from": first, "to": last}
                )
        return [
            {
                "symbol": r.symbol,
                "name": r.name,
                "type": r.type,
                "currency": r.currency,
                "timezone": r.timezone,
                "updatedAt": int(_aware(r.updated_at).timestamp()),
                "series": sorted(
                    series.get(r.symbol, []), key=lambda x: order.index(x["interval"])
                ),
            }
            for r in rows
        ]

    def info(self, symbol: str) -> Row:
        """Symbol metadata in the shape providers answer; `SymbolNotFound` when not imported."""
        found = self.cached_info(symbol)
        if found is None:
            raise SymbolNotFound(symbol.upper())
        return dict(found)

    def cached_info(self, symbol: str) -> StoredInfo | None:
        symbol = symbol.upper()
        with Session(self._engine) as s:
            row = s.get(LocalSymbol, symbol)
            if row is None:
                return None
            stored = [name for name in INTERVALS if _has(s, symbol, name)]
            prices: list[float] = []
            if stored:
                sample = (
                    select(LocalBar.open, LocalBar.high, LocalBar.low, LocalBar.close)
                    .where(LocalBar.symbol == symbol, LocalBar.interval == stored[0])
                    .order_by(LocalBar.ts.desc())
                    .limit(_PRICE_SAMPLE)
                )
                prices = [value for bar in s.execute(sample) for value in bar]
            hint = _price_hint(prices)
            data = {
                "symbol": symbol,
                "name": row.name,
                "exchange": LOCAL_EXCHANGE,
                "exchangeName": "Imported data",
                "type": _APP_TYPES.get(row.type, row.type),
                "currency": row.currency,
                "timezone": row.timezone,
                # Trading hours are not known: market-hours logic treats it as always open.
                "session": None,
                "priceHint": hint,
                "minTick": float(f"1e-{hint}"),
                "hasIntraday": any(INTERVALS[name].intraday for name in stored),
            }
            return StoredInfo(data, fetched_at=_aware(row.updated_at))

    def search(self, query: str) -> tuple[list[Row], list[Row]]:
        """Matches of `query` as search results: those whose name starts with it, then those
        only containing it. A `LOCAL:` query matches what follows the prefix."""
        term = query.strip().upper()
        if not term:
            return [], []
        everything = term == LOCAL_EXCHANGE
        term = term.removeprefix(f"{LOCAL_EXCHANGE}:")
        with Session(self._engine) as s:
            rows = s.scalars(select(LocalSymbol).order_by(LocalSymbol.symbol)).all()
        first: list[Row] = []
        rest: list[Row] = []
        for r in rows:
            names = (r.symbol.partition(":")[2], r.name.upper())
            if everything or any(n.startswith(term) for n in names):
                bucket = first
            elif any(term in n for n in names):
                bucket = rest
            else:
                continue
            bucket.append(
                {
                    "symbol": r.symbol,
                    "name": r.name,
                    "exchange": LOCAL_EXCHANGE,
                    "type": _APP_TYPES.get(r.type, r.type),
                    "typeDisplay": _TYPE_LABELS.get(r.type, r.type),
                }
            )
        return first, rest

    # -- bars ----------------------------------------------------------------

    def bars(
        self,
        symbol: str,
        spec: IntervalSpec,
        *,
        start: int | None = None,
        end: int | None = None,
        limit: int,
    ) -> tuple[pd.DataFrame, bool]:
        """Up to `limit` most recent bars with start <= ts < end (BAR_COLUMNS, ascending) and
        whether older ones exist in that range. Empty when no stored series can serve
        `spec`; `SymbolNotFound` for a symbol that is not imported."""
        symbol = symbol.upper()
        with Session(self._engine) as s:
            row = s.get(LocalSymbol, symbol)
            if row is None:
                raise SymbolNotFound(symbol)
            return self._bars(s, row, spec, start=start, end=end, limit=limit)

    def quotes(self, symbols: list[str]) -> list[Row]:
        """A quote per imported symbol from its last two daily bars, in request order;
        symbols that are unknown or have no daily bars are omitted."""
        out: list[Row] = []
        with Session(self._engine) as s:
            for raw in symbols:
                row = s.get(LocalSymbol, raw.upper())
                if row is None:
                    continue
                df, _ = self._bars(s, row, INTERVALS["1d"], start=None, end=None, limit=2)
                if df.empty:
                    continue
                last = float(df["close"].iloc[-1])
                prev = float(df["close"].iloc[-2]) if len(df) > 1 else None
                change = last - prev if prev is not None else None
                out.append(
                    {
                        "symbol": row.symbol,
                        "last": last,
                        "prevClose": prev,
                        "change": change,
                        "changePercent": change / prev * 100
                        if change is not None and prev
                        else None,
                        "volume": int(df["volume"].iloc[-1]),
                        "currency": row.currency,
                        "marketState": "CLOSED",
                        "time": int(df["ts"].iloc[-1]),
                    }
                )
        return out

    def _bars(
        self,
        s: Session,
        row: LocalSymbol,
        spec: IntervalSpec,
        *,
        start: int | None,
        end: int | None,
        limit: int,
    ) -> tuple[pd.DataFrame, bool]:
        symbol = row.symbol
        if _has(s, symbol, spec.name):
            rows = _select(s, symbol, spec.name, start=start, end=end, limit=limit + 1)
            return _frame(rows[:limit]), len(rows) > limit
        plan = _plan(spec, lambda name: _has(s, symbol, name))
        if plan is None:
            return _frame([]), False
        source, steps = plan
        reach = _INTRADAY_REACH if spec.intraday else _REACH[spec.name]
        low = None if start is None else start - reach
        cursor = None if end is None else end + reach
        chunk = max(_FIRST_CHUNK, min(limit, _MAX_CHUNK))
        resampler = _Resampler(steps, row.timezone)
        derived: list[pd.DataFrame] = []  # pieces of the page, newest first
        found = 0
        while True:
            batch = _select(s, symbol, source, start=low, end=cursor, limit=chunk)
            complete = len(batch) < chunk
            out = resampler.feed(_frame(batch), final=complete)
            if start is not None:
                out = out[out["ts"] >= start]
            if end is not None:
                out = out[out["ts"] < end]
            if not out.empty:
                derived.append(out)
                found += len(out)
            if complete or found > limit:
                break
            cursor = int(batch[-1][0])
            chunk = min(chunk * 2, _MAX_CHUNK)
        if not derived:
            return _frame([]), False
        page = pd.concat(derived[::-1], ignore_index=True)
        return page.tail(limit).reset_index(drop=True), found > limit

    # -- writes --------------------------------------------------------------

    def import_csv(self, symbol: str, data: bytes, request: ImportRequest, *, max_rows: int) -> Row:
        """Parse `data` into `symbol`'s series of the requested interval (the response of
        `POST /api/local/symbols/{symbol}/bars`). A dry run writes nothing. `max_rows` caps
        the imported bars of the instance. Raises `ImportRefused`."""
        interval = request.spec.name
        with Session(self._engine) as s:
            stored = s.get(LocalSymbol, symbol)
            zone_name = request.timezone or (stored.timezone if stored else "UTC")
            zone = _zone(zone_name)
            _check_zone(s, symbol, zone_name, request)
        parsed = parse_csv(
            data,
            intraday=request.spec.intraday,
            zone=zone,
            date_order=request.date_order,
            decimal=request.decimal,
            columns=request.columns,
        )
        if request.dry_run:
            with Session(self._engine) as s:
                _check_room(s, symbol, request, parsed, max_rows)
        else:
            if parsed.bars.empty:
                raise ImportRefused("the file has no usable rows", parsed.headers)
            with self._write, Session(self._engine) as s, s.begin():
                # Again: another import may have changed the symbol since the file was read.
                _check_zone(s, symbol, zone_name, request)
                _check_room(s, symbol, request, parsed, max_rows)
                _save_symbol(s, symbol, zone_name, request)
                if request.mode == "replace":
                    s.execute(
                        delete(LocalBar).where(
                            LocalBar.symbol == symbol, LocalBar.interval == interval
                        )
                    )
                _upsert(s, symbol, interval, parsed.bars)
            log.info(
                "imported %d %s bars into %s (%s)",
                len(parsed.bars),
                interval,
                symbol,
                request.mode,
            )
        return _summary(symbol, interval, request.dry_run, parsed)

    def delete(self, symbol: str, interval: str | None = None) -> bool:
        """Delete a symbol with its bars, or one of its series. False when there is nothing
        of that name."""
        symbol = symbol.upper()
        with self._write, Session(self._engine) as s, s.begin():
            row = s.get(LocalSymbol, symbol)
            if row is None:
                return False
            if interval is None:
                s.delete(row)  # the bars go with it (foreign key cascade)
            else:
                if not _has(s, symbol, interval):
                    return False
                s.execute(
                    delete(LocalBar).where(LocalBar.symbol == symbol, LocalBar.interval == interval)
                )
                row.updated_at = datetime.now(UTC)
        log.info("deleted imported %s %s", symbol, interval or "(all series)")
        return True


def _aware(dt: datetime) -> datetime:
    # SQLite drops tzinfo on round-trip.
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def _zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        raise ImportRefused(f"unknown timezone {name!r}") from None


def _has(s: Session, symbol: str, interval: str) -> bool:
    clause = exists().where(LocalBar.symbol == symbol, LocalBar.interval == interval)
    return bool(s.scalar(select(clause)))


def _select(
    s: Session, symbol: str, interval: str, *, start: int | None, end: int | None, limit: int
) -> list[Any]:
    """Up to `limit` stored rows (BAR_COLUMNS order) in [start, end), newest first."""
    q = select(LocalBar.ts, *(getattr(LocalBar, c) for c in _VALUES)).where(
        LocalBar.symbol == symbol, LocalBar.interval == interval
    )
    if start is not None:
        q = q.where(LocalBar.ts >= start)
    if end is not None:
        q = q.where(LocalBar.ts < end)
    return list(s.execute(q.order_by(LocalBar.ts.desc()).limit(limit)).all())


def _frame(newest_first: list[Any]) -> pd.DataFrame:
    return pd.DataFrame([tuple(r) for r in reversed(newest_first)], columns=BAR_COLUMNS)


def _plan(spec: IntervalSpec, has: Callable[[str], bool]) -> tuple[str, list[Step]] | None:
    """Stored source series and resampling steps for a `spec` that is not stored: intraday
    from the coarsest intraday series dividing it, `1d` from the coarsest intraday one, the
    longer intervals from `1d` (stored or derived)."""
    intraday = sorted(
        (i for i in INTERVALS.values() if i.intraday), key=lambda i: i.seconds, reverse=True
    )
    if spec.intraday:
        for source in intraday:
            divides = source.seconds < spec.seconds and spec.seconds % source.seconds == 0
            if divides and has(source.name):
                return source.name, [("session", spec.seconds // 60)]
        return None
    steps: list[Step] = []
    if spec.name != "1d" and has("1d"):
        daily = "1d"
    else:
        found = next((i.name for i in intraday if has(i.name)), None)
        if found is None:
            return None
        daily = found
        steps.append(("day", 1))
    if spec.name != "1d":
        steps.append(_CALENDAR[spec.name])
    return daily, steps


class _Resampler:
    """The resampling steps applied to a series read newest chunk first. Each step holds
    back the source bars of its oldest bucket, which older ones may still change (and the
    first of which anchors `session` buckets), until the next chunk: beside a chunk, at
    most a day of intraday bars and a quarter of daily ones are kept."""

    def __init__(self, steps: list[Step], tz: str) -> None:
        self._steps = steps
        self._tz = tz
        self._held = [_frame([]) for _ in steps]

    def feed(self, older: pd.DataFrame, *, final: bool) -> pd.DataFrame:
        """The bars completed by `older`, the source bars before all those fed so far.
        `final`: there are none before them, so every bar is complete."""
        bars = older
        for i, (rule, factor) in enumerate(self._steps):
            bars = _join(bars, self._held[i])
            if final or bars.empty:
                bars = resample_bars(bars, rule, factor, self._tz)
            else:
                bars, self._held[i] = _split_oldest(bars, rule, factor, self._tz)
        return bars


def _join(older: pd.DataFrame, newer: pd.DataFrame) -> pd.DataFrame:
    # Empty frames are left out: their untyped columns would spread.
    if newer.empty:
        return older
    if older.empty:
        return newer
    return pd.concat([older, newer], ignore_index=True)


def _split_oldest(
    bars: pd.DataFrame, rule: Rule, factor: int, tz: str
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """`bars` (ascending, not empty) resampled without their oldest bucket, and the bars of
    that bucket. For `session` buckets, which are anchored at a day's first bar, and for
    days: without the oldest local day."""
    if rule in ("session", "day"):
        zone = ZoneInfo(tz)
        day = datetime.fromtimestamp(int(bars["ts"].iloc[0]), zone).date()
        local = pd.to_datetime(bars["ts"].astype("int64"), unit="s", utc=True).dt.tz_convert(zone)
        later = (local.dt.date > day).to_numpy(dtype=bool)
        return resample_bars(bars[later], rule, factor, tz), bars[~later]
    out = resample_bars(bars, rule, factor, tz)
    if len(out) < 2:
        return out.iloc[:0], bars
    return out.iloc[1:], bars[bars["ts"] < out["ts"].iloc[1]]


def _price_hint(prices: list[float]) -> int:
    """Decimals the prices need, at least 2; fewer are allowed for larger prices."""
    largest = max((abs(p) for p in prices), default=0.0)
    if largest >= 10 or not largest:
        most = 4
    elif largest >= 1:
        most = 6
    else:
        most = 8 if largest >= 0.01 else 12
    hint = 2
    for price in prices:
        while hint < most and abs(price - round(price, hint)) > 1e-9 * abs(price):
            hint += 1
    return hint


def _check_zone(s: Session, symbol: str, zone_name: str, request: ImportRequest) -> None:
    """Refuse to change the symbol's time zone while it has bars the import keeps: they are
    stamped for the stored one."""
    row = s.get(LocalSymbol, symbol)
    if row is None or row.timezone == zone_name:
        return
    kept = [LocalBar.symbol == symbol]
    if request.mode == "replace":
        kept.append(LocalBar.interval != request.spec.name)
    if s.scalar(select(exists().where(*kept))):
        raise ImportRefused(
            f"{symbol} has bars stored for the time zone {row.timezone}, which this import "
            f"would keep: use {row.timezone}, or delete the symbol to change its time zone"
        )


def _check_room(
    s: Session, symbol: str, request: ImportRequest, parsed: ParsedCsv, max_rows: int
) -> None:
    """Refuse an import that would grow the imported bars past `max_rows`."""
    new = parsed.bars["ts"].to_numpy(dtype="int64")  # ascending, unique
    if not len(new):
        return
    series = (LocalBar.symbol == symbol, LocalBar.interval == request.spec.name)
    total = s.scalar(select(func.count()).select_from(LocalBar)) or 0
    if request.mode == "replace":
        gone = s.scalar(select(func.count()).select_from(LocalBar).where(*series)) or 0
    else:
        between = select(LocalBar.ts).where(
            *series, LocalBar.ts >= int(new[0]), LocalBar.ts <= int(new[-1])
        )
        gone = 0
        for part in s.scalars(between.execution_options(yield_per=_WRITE_BATCH)).partitions():
            stored = np.asarray(part, dtype="int64")
            at = np.minimum(np.searchsorted(new, stored), len(new) - 1)
            gone += int(np.count_nonzero(new[at] == stored))
    after = total - gone + len(new)
    if after > max_rows and after > total:
        raise ImportRefused(
            f"imported data is limited to {max_rows} bars (LOCAL_BARS_MAX_ROWS); "
            f"this import would make it {after}",
            parsed.headers,
            status=413,
        )


def _save_symbol(s: Session, symbol: str, zone_name: str, request: ImportRequest) -> None:
    now = datetime.now(UTC)
    row = s.get(LocalSymbol, symbol)
    if row is None:
        row = LocalSymbol(
            symbol=symbol,
            name=symbol.partition(":")[2],
            type="equity",
            currency="USD",
            created_at=now,
        )
        s.add(row)
    row.timezone = zone_name
    row.updated_at = now
    if request.name is not None:
        row.name = request.name
    if request.type is not None:
        row.type = request.type
    if request.currency is not None:
        row.currency = request.currency
    s.flush()  # before the bars that reference it


def _upsert(s: Session, symbol: str, interval: str, df: pd.DataFrame) -> None:
    insert = pg_insert if s.get_bind().dialect.name == "postgresql" else sqlite_insert
    stmt = insert(LocalBar.__table__)  # type: ignore[arg-type]
    stmt = stmt.on_conflict_do_update(
        index_elements=["symbol", "interval", "ts"],
        set_={c: stmt.excluded[c] for c in _VALUES},
    )
    # One batch of records at a time: a dict per bar of a large file is hundreds of MB.
    for i in range(0, len(df), _WRITE_BATCH):
        batch = df.iloc[i : i + _WRITE_BATCH]
        columns = [
            batch["ts"].astype("int64").tolist(),
            *(batch[c].astype(float).tolist() for c in _VALUES),
        ]
        records = [
            {"symbol": symbol, "interval": interval, **dict(zip(BAR_COLUMNS, row, strict=True))}
            for row in zip(*columns, strict=True)
        ]
        s.connection().execute(stmt, records)


def _summary(symbol: str, interval: str, dry_run: bool, parsed: ParsedCsv) -> Row:
    df = parsed.bars
    head = df.head(5)
    times = head["ts"].astype("int64").tolist()
    keys = ("t", "o", "h", "l", "c", "v")
    columns = ("open", "high", "low", "close", "volume")
    sample = [
        dict(zip(keys, row, strict=True))
        for row in zip(times, *(head[c].tolist() for c in columns), strict=True)
    ]
    return {
        "symbol": symbol,
        "interval": interval,
        "dryRun": dry_run,
        "headers": parsed.headers,
        "columns": parsed.columns,
        "rows": parsed.rows,
        "bars": len(df),
        "duplicates": parsed.duplicates,
        "rejected": parsed.rejected,
        "errors": [{"line": e.line, "message": e.message} for e in parsed.errors],
        "from": times[0] if times else None,
        "to": int(df["ts"].iloc[-1]) if times else None,
        "sample": sample,
    }
