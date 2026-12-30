"""Storage and reads of the breadth series (docs/breadth.md): the `breadth_daily` rows, the
universes they are computed for, and the market reads (`BREADTH:` bars, quotes, symbol info,
search) that `BarService`, `SymbolService` and `MarketService` delegate here. Nothing in this
module calls a provider."""

import logging
import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time
from typing import Any

import pandas as pd
from sqlalchemy import Engine, case, delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ...breadthns import BREADTH_PREFIX, METRICS, breadth_symbol, parse_breadth
from ...intervals import IntervalSpec
from ...models import BreadthDaily, ScreenerList, ScreenerListMember, ScreenerSymbol
from ...ownership import engine_system_session
from ...providers.base import BAR_COLUMNS, SymbolNotFound
from ...providers.resample import Rule, resample_bars
from ..sessions import StoredInfo
from .compute import DayCounts, derive

log = logging.getLogger(__name__)

#: The universe of every stock-class tracked symbol.
STOCKS_UNIVERSE = "STOCKS"
BREADTH_EXCHANGE = "BREADTH"
_CODE = re.compile(r"[A-Z0-9]{1,24}")
#: Rows per statement (15 columns each: stays under old SQLite variable limits).
_WRITE_CHUNK = 50

#: Metric names for lists and search.
METRIC_LABELS = {
    "ABOVE20": "% above 20-day MA",
    "ABOVE50": "% above 50-day MA",
    "ABOVE200": "% above 200-day MA",
    "HIGHS": "New 52-week highs",
    "LOWS": "New 52-week lows",
    "NHNL": "New highs - new lows",
    "ADV": "Advancers",
    "DEC": "Decliners",
    "NETADV": "Net advances",
    "ADLINE": "Advance/decline line",
    "MCO": "McClellan oscillator",
}
#: Metrics that are whole numbers.
_COUNT_METRICS = frozenset({"HIGHS", "LOWS", "NHNL", "ADV", "DEC", "NETADV", "ADLINE"})
#: Resampling of a daily series into longer bars (UTC calendar).
_CALENDAR: dict[str, tuple[Rule, int]] = {
    "5d": ("week", 1),
    "1wk": ("week", 1),
    "1mo": ("quarter", 1),
    "3mo": ("quarter", 3),
}
_COUNT_COLUMNS = (
    "members",
    "adv",
    "dec",
    "unch",
    "above20",
    "above50",
    "above200",
    "n20",
    "n50",
    "n200",
    "highs",
    "lows",
    "n52",
)
#: The column that decides whether a recomputed value replaces the stored one: the metric's
#: own denominator; `members` for every other column.
_GUARDS = {
    **{f"{c}{n}": f"n{n}" for n in (20, 50, 200) for c in ("above", "n")},
    **dict.fromkeys(("highs", "lows", "n52"), "n52"),
}

Row = dict[str, Any]
Symbol = tuple[str, str]


def _aware(dt: datetime) -> datetime:
    # SQLite drops tzinfo on round-trip.
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


@dataclass(frozen=True)
class Universe:
    code: str
    name: str
    members: frozenset[str]


def load_universes(session: Session, tracked: Sequence[str]) -> list[Universe]:
    """The universes breadth is computed for: every shared index list (`sp500` is `SP500`) and
    `STOCKS`. Members are only the stock-class symbols among `tracked` (the screener's tracked
    set, within its cap): the others never have bars, so they are not part of any coverage
    denominator. Empty universes are left out."""
    stocks = frozenset(
        session.scalars(select(ScreenerSymbol.symbol).where(ScreenerSymbol.cls == "stocks"))
    ) & frozenset(tracked)
    lists = session.execute(
        select(ScreenerList.id, ScreenerList.name)
        .where(ScreenerList.kind == "index", ScreenerList.owner_id.is_(None))
        .order_by(ScreenerList.id)
    ).all()
    out: list[Universe] = []
    for list_id, name in lists:
        code = list_id.upper()
        if not _CODE.fullmatch(code) or code == STOCKS_UNIVERSE:
            continue
        members = stocks & frozenset(
            session.scalars(
                select(ScreenerListMember.symbol).where(ScreenerListMember.list_id == list_id)
            )
        )
        if members:
            out.append(Universe(code, name, members))
    if stocks:
        out.append(Universe(STOCKS_UNIVERSE, "All tracked stocks", stocks))
    return out


def write_rows(session: Session, universe: str, rows: Sequence[DayCounts], now: datetime) -> int:
    """Insert the count rows of `universe`, or update a stored day column group by column group,
    each only when its denominator is at least the stored one (`_GUARDS`); in the caller's
    transaction. So neither a degraded run nor the oldest days of a shorter bar window (no
    warm-up for the averages and highs/lows) lowers coverage. SQLite and Postgres:
    `ON CONFLICT DO UPDATE`; other dialects: read and merge. Returns how many rows were offered."""
    records = [
        {
            "universe": universe,
            "day": r.day,
            "computed_at": now,
            **{c: getattr(r, c) for c in _COUNT_COLUMNS},
        }
        for r in rows
    ]
    dialect = session.get_bind().dialect.name
    for i in range(0, len(records), _WRITE_CHUNK):
        chunk = records[i : i + _WRITE_CHUNK]
        if dialect in ("sqlite", "postgresql"):
            insert = pg_insert if dialect == "postgresql" else sqlite_insert
            stmt = insert(BreadthDaily).values(chunk)
            table = BreadthDaily.__table__.c
            stmt = stmt.on_conflict_do_update(
                index_elements=["universe", "day"],
                # Every expression reads the row as it was before the update.
                set_={
                    c: case(
                        (stmt.excluded[g] >= table[g], stmt.excluded[c]),
                        else_=table[c],
                    )
                    for c in (*_COUNT_COLUMNS, "computed_at")
                    for g in (_GUARDS.get(c, "members"),)
                },
            )
            session.execute(stmt)
        else:
            for record in chunk:
                old = session.get(BreadthDaily, (universe, record["day"]))
                if old is None:
                    session.merge(BreadthDaily(**record))
                    continue
                accepted = [
                    c
                    for c in (*_COUNT_COLUMNS, "computed_at")
                    if record[g := _GUARDS.get(c, "members")] >= getattr(old, g)
                ]
                for c in accepted:
                    setattr(old, c, record[c])
    return len(records)


class BreadthStore:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    # -- writes --------------------------------------------------------------

    def write(self, universe: str, rows: Sequence[DayCounts], now: datetime) -> int:
        """Insert or update the count rows of `universe` in a transaction of its own; returns
        how many were written."""
        with Session(self._engine) as s, s.begin():
            return write_rows(s, universe, rows, now)

    def clear(self) -> None:
        with Session(self._engine) as s, s.begin():
            s.execute(delete(BreadthDaily))

    # -- reads ---------------------------------------------------------------

    def counts(self, universe: str) -> list[DayCounts]:
        """Stored count rows of `universe`, ascending by day."""
        with Session(self._engine) as s:
            return self._counts(s, universe)

    @staticmethod
    def _counts(s: Session, universe: str) -> list[DayCounts]:
        rows = s.scalars(
            select(BreadthDaily).where(BreadthDaily.universe == universe).order_by(BreadthDaily.day)
        )
        return [DayCounts(day=r.day, **{c: getattr(r, c) for c in _COUNT_COLUMNS}) for r in rows]

    def universes(self) -> list[Row]:
        """Universes with stored rows: code, name, first and latest day, rows, members on the
        latest day, by code."""
        with Session(self._engine) as s:
            stats = s.execute(
                select(
                    BreadthDaily.universe,
                    func.min(BreadthDaily.day),
                    func.max(BreadthDaily.day),
                    func.count(),
                    func.max(BreadthDaily.computed_at),
                ).group_by(BreadthDaily.universe)
            ).all()
            names = _list_names(s)
            out: list[Row] = []
            for code, first, last, count, computed in sorted(stats):
                latest = s.get(BreadthDaily, (code, last))
                out.append(
                    {
                        "universe": code,
                        "name": _universe_name(code, names),
                        "from": first.isoformat(),
                        "to": last.isoformat(),
                        "days": count,
                        "members": latest.members if latest is not None else 0,
                        "computedAt": int(_aware(computed).timestamp()),
                    }
                )
        return out

    def series(self, universe: str, metric: str) -> list[tuple[date, float]]:
        return derive(self.counts(universe), metric)

    def latest_values(self, universe: str) -> dict[str, float | None]:
        """The latest value of every metric of `universe` (None: no value yet)."""
        rows = self.counts(universe)
        out: dict[str, float | None] = {}
        for metric in METRICS:
            values = derive(rows, metric)
            out[metric] = values[-1][1] if values else None
        return out

    # -- market reads --------------------------------------------------------

    def _known(self, s: Session, symbol: str) -> Symbol:
        """`(universe, metric)` of a stored series; `SymbolNotFound` for any other symbol of
        the namespace (malformed, unknown universe or metric)."""
        parsed = parse_breadth(symbol)
        if parsed is None or parsed[1] not in METRICS:
            raise SymbolNotFound(symbol.strip().upper())
        found = s.scalar(select(func.count()).where(BreadthDaily.universe == parsed[0]))
        if not found:
            raise SymbolNotFound(symbol.strip().upper())
        return parsed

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
        whether older ones exist in that range. Daily and longer intervals only: an intraday
        one answers no bars. `SymbolNotFound` for a series that is not stored."""
        with Session(self._engine) as s:
            universe, metric = self._known(s, symbol)
            rows = self._counts(s, universe)
        if spec.intraday:
            return _frame([]), False
        frame = _frame(derive(rows, metric))
        if spec.name != "1d":
            rule, factor = _CALENDAR[spec.name]
            frame = resample_bars(frame, rule, factor, "UTC")
        if start is not None:
            frame = frame[frame["ts"] >= start]
        if end is not None:
            frame = frame[frame["ts"] < end]
        more = len(frame) > limit
        return frame.tail(limit).reset_index(drop=True), more

    def quotes(self, symbols: list[str]) -> list[Row]:
        """A quote per stored series from its last two values, in request order; unknown
        symbols are omitted."""
        out: list[Row] = []
        with Session(self._engine) as s:
            cache: dict[str, list[DayCounts]] = {}
            for raw in symbols:
                try:
                    universe, metric = self._known(s, raw)
                except SymbolNotFound:
                    continue
                if universe not in cache:
                    cache[universe] = self._counts(s, universe)
                values = derive(cache[universe], metric)
                if not values:
                    continue
                last = values[-1][1]
                prev = values[-2][1] if len(values) > 1 else None
                change = last - prev if prev is not None else None
                out.append(
                    {
                        "symbol": breadth_symbol(universe, metric),
                        "last": last,
                        "prevClose": prev,
                        "change": change,
                        "changePercent": change / abs(prev) * 100
                        if change is not None and prev
                        else None,
                        "volume": 0,
                        "currency": "",
                        "marketState": "CLOSED",
                        "time": _ts(values[-1][0]),
                    }
                )
        return out

    def info(self, symbol: str) -> Row:
        """Symbol metadata in the shape providers answer; `SymbolNotFound` when not stored."""
        found = self.cached_info(symbol)
        if found is None:
            raise SymbolNotFound(symbol.strip().upper())
        return dict(found)

    def cached_info(self, symbol: str) -> StoredInfo | None:
        with Session(self._engine) as s:
            try:
                universe, metric = self._known(s, symbol)
            except SymbolNotFound:
                return None
            names = _list_names(s)
            computed = s.scalar(
                select(func.max(BreadthDaily.computed_at)).where(BreadthDaily.universe == universe)
            )
        hint = 0 if metric in _COUNT_METRICS else 2
        data = {
            "symbol": breadth_symbol(universe, metric),
            "name": _display_name(universe, metric, names),
            "exchange": BREADTH_EXCHANGE,
            "exchangeName": "Market breadth",
            "type": "index",
            "currency": "",
            "timezone": "UTC",
            "session": None,
            "priceHint": hint,
            "minTick": float(f"1e-{hint}"),
            "hasIntraday": False,
        }
        return StoredInfo(data, fetched_at=_aware(computed) if computed else datetime.now(UTC))

    def search(self, query: str) -> tuple[list[Row], list[Row]]:
        """Matches of `query` as search results: those whose name starts with it, then those
        only containing it. A `BREADTH` query lists every series; a `BREADTH:` one matches what
        follows the prefix."""
        term = query.strip().upper()
        if not term:
            return [], []
        everything = term in (BREADTH_EXCHANGE, BREADTH_PREFIX)
        term = term.removeprefix(BREADTH_PREFIX)
        with Session(self._engine) as s:
            codes = sorted(set(s.scalars(select(BreadthDaily.universe).distinct())))
            names = _list_names(s)
        first: list[Row] = []
        rest: list[Row] = []
        for code in codes:
            for metric in METRICS:
                symbol = breadth_symbol(code, metric)
                display = _display_name(code, metric, names)
                keys = (symbol.partition(":")[2], display.upper())
                if everything or any(k.startswith(term) for k in keys):
                    bucket = first
                elif any(term in k for k in keys):
                    bucket = rest
                else:
                    continue
                bucket.append(
                    {
                        "symbol": symbol,
                        "name": display,
                        "exchange": BREADTH_EXCHANGE,
                        "type": "index",
                        "typeDisplay": "Breadth",
                    }
                )
        return first, rest


def _list_names(s: Session) -> dict[str, str]:
    """Display names of the shared index lists by universe code. Lists are owned data: read in
    a system scope, shared ones only (a user's own lists never name a universe)."""
    with engine_system_session(s.get_bind()) as scoped:  # type: ignore[arg-type]
        return {
            list_id.upper(): name
            for list_id, name in scoped.execute(
                select(ScreenerList.id, ScreenerList.name).where(ScreenerList.owner_id.is_(None))
            )
        }


def _universe_name(code: str, names: dict[str, str]) -> str:
    return "All tracked stocks" if code == STOCKS_UNIVERSE else names.get(code, code)


def _display_name(universe: str, metric: str, names: dict[str, str]) -> str:
    """Readable name of a series, e.g. `S&P 500 · % above 50-day MA`."""
    return f"{_universe_name(universe, names)} · {METRIC_LABELS[metric]}"


def _ts(day: date) -> int:
    """Open time of a day's bar: UTC midnight."""
    return int(datetime.combine(day, time(0), UTC).timestamp())


def _frame(values: Sequence[tuple[date, float]]) -> pd.DataFrame:
    """Daily bars of a value series: open = high = low = close = value, no volume."""
    return pd.DataFrame(
        [(_ts(d), v, v, v, v, v, 0.0) for d, v in values],
        columns=BAR_COLUMNS,
    )
