"""Local history archive (docs/design/history-archive.md): fetched bars kept permanently.

`HistoryArchive` is the instance's `archive_bars` table: row budget, status and deletion.
`SeriesArchive` is its view of one cache source, as `BarService` uses it. The `bars` cache
stays what the app reads; the archive mirrors what is written to it, in the caller's
transaction (and so under the same cache gate), and copies older bars back when a series is
backfilled again. Nothing here loads a whole archived series: copies and rescales are
set-based SQL, the rest works in batches of the fetched bars.

The row count is cached (counting a large table on every write would be too slow): inserted
rows are added once their transaction commits, and `resync` (maintenance, the status route,
startup) counts again.

Nothing is deleted except through `HistoryArchive.delete`.
"""

import logging
import threading
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, TypeVar, cast

import pandas as pd
from sqlalchemy import (
    ColumnElement,
    CursorResult,
    Engine,
    delete,
    exists,
    func,
    literal,
    select,
    update,
)
from sqlalchemy.orm import Session

from ..intervals import INTERVALS, IntervalSpec
from ..models import ArchiveBar, Bar, SeriesMeta
from .barops import (
    MIN_UNIFORM_BARS,
    UPSERT_BATCH,
    VALUE_COLUMNS,
    Uniform,
    bar_records,
    classify_closed,
    dialect_insert,
    differs_materially,
    scaled_values,
    upsert_records,
)

log = logging.getLogger(__name__)

#: Oldest overlapping closed bars compared with a backfill, to detect a missed adjustment.
OVERLAP_BARS = 3
#: `SeriesMeta.tail_fetched_at` of a series restored from the archive because its first
#: backfill failed: nothing was fetched yet, so the next refresh is a backfill.
NEVER_FETCHED = datetime(1970, 1, 1, tzinfo=UTC)
#: `Session.info` key: (transaction, rows it inserted into the archive).
_PENDING = "archive_rows"

T = TypeVar("T")

SERIES_KEY = ("symbol", "interval", "prepost")
ARCHIVE_KEY = ("source", *SERIES_KEY, "ts")


@dataclass(frozen=True)
class Rescale:
    """The archived bars missed the adjustment `by`: those up to `until` (None: all)."""

    by: Uniform
    until: int | None


@dataclass(frozen=True)
class Incompatible:
    """The oldest overlapping bars differ materially in no consistent ratio, so how the
    older archived bars relate to the fetched ones is unknown."""


def closed_bars(df: pd.DataFrame, spec: IntervalSpec, now: datetime) -> pd.DataFrame:
    """The bars of a provider response (ascending) that can no longer change: all but the
    newest, which may still be forming (on a delayed feed even long after its interval),
    and of intraday ones only those whose interval has passed."""
    older = df.iloc[:-1]
    if not spec.intraday or older.empty:
        return older
    return older[older["ts"].astype("int64") <= int(now.timestamp()) - spec.seconds]


class HistoryArchive:
    """The `archive_bars` table of the instance. With `enabled` false the app neither reads
    nor writes it (`for_source` answers None); status and deletion still work."""

    def __init__(self, engine: Engine, *, enabled: bool, max_rows: int) -> None:
        self._engine = engine
        self.enabled = enabled
        self.max_rows = max_rows
        #: Cached row count; None until first counted.
        self._rows: int | None = None
        self._guard = threading.Lock()

    def for_source(self, source: str | None) -> "SeriesArchive | None":
        """The archive of the cache source `source`; None when disabled or without one."""
        if not self.enabled or source is None:
            return None
        return SeriesArchive(self, self._engine, source)

    def rows(self) -> int:
        """Archived rows (cached; counted on first use)."""
        with self._guard:
            cached = self._rows
        return self.resync() if cached is None else cached

    def resync(self) -> int:
        """Count the rows again."""
        with Session(self._engine) as s:
            n = s.scalar(select(func.count()).select_from(ArchiveBar)) or 0
        self._set(n)
        return n

    def add(self, n: int) -> None:
        """Account for `n` rows committed (negative: deleted)."""
        with self._guard:
            if self._rows is not None:
                self._rows = max(0, self._rows + n)

    def _set(self, n: int) -> None:
        with self._guard:
            self._rows = n

    def status(self) -> dict[str, Any]:
        """The archive's state and series, for `GET /server/archive`; recounts the rows."""
        columns = (ArchiveBar.source, ArchiveBar.symbol, ArchiveBar.interval, ArchiveBar.prepost)
        query = (
            select(*columns, func.count(), func.min(ArchiveBar.ts), func.max(ArchiveBar.ts))
            .group_by(*columns)
            .order_by(*columns)
        )
        with Session(self._engine) as s:
            series = [
                {
                    "source": source,
                    "symbol": symbol,
                    "interval": interval,
                    "prepost": prepost,
                    "bars": bars,
                    "from": first,
                    "to": last,
                }
                for source, symbol, interval, prepost, bars, first, last in s.execute(query)
            ]
        total = sum(cast(int, row["bars"]) for row in series)
        self._set(total)
        return {
            "enabled": self.enabled,
            "rows": total,
            "maxRows": self.max_rows,
            "full": total >= self.max_rows,
            "series": series,
        }

    def delete(
        self, source: str | None = None, symbol: str | None = None, interval: str | None = None
    ) -> int:
        """Delete the archived rows matching every given filter (none: everything);
        returns how many."""
        statement = delete(ArchiveBar)
        if source is not None:
            statement = statement.where(ArchiveBar.source == source)
        if symbol is not None:
            statement = statement.where(ArchiveBar.symbol == symbol)
        if interval is not None:
            statement = statement.where(ArchiveBar.interval == interval)
        with Session(self._engine) as s, s.begin():
            n = _rowcount(s.execute(statement))
        self.add(-n)
        log.warning(
            "history archive: deleted %d bars (source=%s symbol=%s interval=%s)",
            n,
            source,
            symbol,
            interval,
        )
        return n


class SeriesArchive:
    """The archive of one cache source. Methods taking a session work in its transaction;
    commit it with `commit`, so the rows it inserted are counted."""

    def __init__(self, store: HistoryArchive, engine: Engine, source: str) -> None:
        self._store = store
        self._engine = engine
        self.source = source

    def commit(self, s: Session) -> None:
        added = _pending(s)
        s.commit()
        s.info.pop(_PENDING, None)
        if added:
            self._store.add(added)

    def mirror(
        self,
        s: Session,
        symbol: str,
        spec: IntervalSpec,
        prepost: bool,
        now: datetime,
        df: pd.DataFrame,
        *,
        insert_only: bool = False,
    ) -> None:
        """Upsert the closed bars of the provider response `df`; with `insert_only`, leave
        the archived ones as they are. At the row budget no new rows are added; existing
        ones are still updated."""
        closed = closed_bars(df, spec, now)
        if closed.empty:
            return
        key = {"source": self.source, "symbol": symbol, "interval": spec.name, "prepost": prepost}
        for batch in _batches(bar_records(closed, key)):
            stored = set(
                s.scalars(
                    select(ArchiveBar.ts).where(
                        *self._series(symbol, spec.name, prepost),
                        ArchiveBar.ts.in_([r["ts"] for r in batch]),
                    )
                )
            )
            room = self._room(s)
            keep: list[dict[str, Any]] = []
            added = 0
            for record in batch:
                if record["ts"] in stored:
                    if not insert_only:
                        keep.append(record)
                elif added < room:
                    keep.append(record)
                    added += 1
            upsert_records(s, ArchiveBar, ARCHIVE_KEY, keep)
            _add_pending(s, added)

    def adjustment(
        self,
        s: Session,
        symbol: str,
        spec: IntervalSpec,
        prepost: bool,
        now: datetime,
        df: pd.DataFrame,
    ) -> Rescale | Incompatible | None:
        """How the archived series relates to the backfill `df`, judged by the oldest closed
        bars both have. `Rescale` when the oldest of them (at least `MIN_UNIFORM_BARS`) share
        a ratio; `Incompatible` when the oldest differ materially otherwise and the archive
        has older bars than `df`. None when they match, were merely revised or do not
        overlap: the archived rows are then good as they are."""
        closed = closed_bars(df, spec, now)
        if closed.empty:
            return None
        series = self._series(symbol, spec.name, prepost)
        newest = s.scalar(select(func.max(ArchiveBar.ts)).where(*series))
        if newest is None:
            return None
        found: list[ArchiveBar] = []
        for batch in _batches(closed["ts"].astype("int64").tolist()):
            if batch[0] > newest:
                break
            found += s.scalars(
                select(ArchiveBar)
                .where(*series, ArchiveBar.ts.in_(batch))
                .order_by(ArchiveBar.ts)
                .limit(OVERLAP_BARS - len(found))
            ).all()
            if len(found) >= OVERLAP_BARS:
                break
        for bar in found:  # read for comparing only: `rescale` may change the rows
            s.expunge(bar)
        # The longest run of the oldest bars sharing a ratio: an ex-date or split may lie
        # between them and the newer ones, which then match.
        for n in range(len(found), MIN_UNIFORM_BARS - 1, -1):
            run = classify_closed(found[:n], closed)
            if isinstance(run, Uniform):
                return Rescale(run, None if n == len(found) else found[n - 1].ts)
        if not differs_materially(found[:MIN_UNIFORM_BARS], closed):
            return None
        first = int(cast(int, df["ts"].iat[0]))
        older = s.scalar(select(exists().where(*series, ArchiveBar.ts < first)))
        return Incompatible() if older else None

    def rescale(
        self,
        s: Session,
        symbol: str,
        interval: str,
        prepost: bool,
        by: Uniform,
        until: int | None = None,
    ) -> None:
        """Scale the archived bars of the series (up to `until`, when given) as `by`
        describes."""
        where = list(self._series(symbol, interval, prepost))
        if until is not None:
            where.append(ArchiveBar.ts <= until)
        s.execute(
            update(ArchiveBar)
            .where(*where)
            .values(scaled_values(ArchiveBar, by))
            .execution_options(synchronize_session=False)
        )

    def restore(
        self, s: Session, symbol: str, interval: str, prepost: bool, before: int | None = None
    ) -> int:
        """Copy archived bars (older than `before`, when given) into the cache, keeping the
        cached ones; returns how many were copied."""
        columns = [*SERIES_KEY, "ts", *VALUE_COLUMNS]
        query = select(*(getattr(ArchiveBar, c) for c in columns)).where(
            *self._series(symbol, interval, prepost)
        )
        if before is not None:
            query = query.where(ArchiveBar.ts < before)
        statement = (
            dialect_insert(s)(Bar)
            .from_select(columns, query)
            .on_conflict_do_nothing(index_elements=[*SERIES_KEY, "ts"])
        )
        return _rowcount(s.execute(statement.execution_options(preserve_rowcount=True)))

    def seed(self, stop: threading.Event | None = None) -> int:
        """Copy the cached series into the archive (archived rows win), as far as the row
        budget allows; one transaction per series. Only closed bars: all but the newest, and
        of intraday ones only those whose interval had passed when the series was last
        fetched. Returns the rows added.

        The cache must hold this source's bars throughout: run it at startup, or (when the
        archive is switched on in the app) while no provider switch can start. Fetches may
        write meanwhile. `stop` ends it after the current series."""
        self._store.resync()
        with Session(self._engine) as s:
            series = s.execute(
                select(
                    SeriesMeta.symbol,
                    SeriesMeta.interval,
                    SeriesMeta.prepost,
                    SeriesMeta.tail_fetched_at,
                )
            ).all()
        total = 0
        for symbol, interval, prepost, fetched in series:
            if stop is not None and stop.is_set():
                break
            spec = INTERVALS.get(interval)
            if spec is None:
                continue
            room = self._store.max_rows - self._store.rows()
            if room <= 0:
                log.warning("history archive is full; cached series were not all copied into it")
                break
            with Session(self._engine) as s:
                total += self._seed_series(s, symbol, spec, prepost, _aware(fetched), room)
        if total:
            log.info("history archive: copied %d cached bars of %s", total, self.source)
        return total

    def _seed_series(
        self,
        s: Session,
        symbol: str,
        spec: IntervalSpec,
        prepost: bool,
        fetched: datetime,
        room: int,
    ) -> int:
        cached = (Bar.symbol == symbol, Bar.interval == spec.name, Bar.prepost == prepost)
        newest = s.scalar(select(func.max(Bar.ts)).where(*cached))
        if newest is None:
            return 0
        closed: list[ColumnElement[bool]] = [Bar.ts < newest]
        if spec.intraday:
            closed.append(Bar.ts <= int(fetched.timestamp()) - spec.seconds)
        archived = exists().where(
            *self._series(symbol, spec.name, prepost), ArchiveBar.ts == Bar.ts
        )
        columns = [*SERIES_KEY, "ts", *VALUE_COLUMNS]
        query = (
            select(literal(self.source), *(getattr(Bar, c) for c in columns))
            .where(*cached, *closed, ~archived)
            .order_by(Bar.ts)
            .limit(room)
        )
        statement = (
            dialect_insert(s)(ArchiveBar)
            .from_select(["source", *columns], query)
            .on_conflict_do_nothing(index_elements=list(ARCHIVE_KEY))
        )
        added = _rowcount(s.execute(statement.execution_options(preserve_rowcount=True)))
        _add_pending(s, added)
        self.commit(s)
        return added

    def _series(self, symbol: str, interval: str, prepost: bool) -> Sequence[ColumnElement[bool]]:
        return (
            ArchiveBar.source == self.source,
            ArchiveBar.symbol == symbol,
            ArchiveBar.interval == interval,
            ArchiveBar.prepost == prepost,
        )

    def _room(self, s: Session) -> int:
        """Rows the session may still insert."""
        return max(0, self._store.max_rows - self._store.rows() - _pending(s))


def _pending(s: Session) -> int:
    """Rows the session's current transaction inserted into the archive. A count left by a
    transaction that was rolled back is ignored."""
    transaction, added = s.info.get(_PENDING, (None, 0))
    return int(added) if transaction is not None and transaction is s.get_transaction() else 0


def _add_pending(s: Session, added: int) -> None:
    s.info[_PENDING] = (s.get_transaction(), _pending(s) + added)


def _batches(items: list[T]) -> Iterator[list[T]]:
    for i in range(0, len(items), UPSERT_BATCH):
        yield items[i : i + UPSERT_BATCH]


def _rowcount(result: Any) -> int:
    return cast(CursorResult[Any], result).rowcount


def _aware(dt: datetime) -> datetime:
    # SQLite drops tzinfo on round-trip.
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)
