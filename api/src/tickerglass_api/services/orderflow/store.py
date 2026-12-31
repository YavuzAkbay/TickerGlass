"""`flow_minutes`: saved minutes within the storage limit, oldest deleted first. Blocking: call
from a worker thread."""

import threading
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import Engine, and_, case, delete, func, select, tuple_
from sqlalchemy.orm import Session

from ...models import FlowMinute
from ..barops import dialect_insert
from .recorder import Key, Minute, better, pack_levels, unpack_levels


def row_size(dialect: str, levels_bytes: int) -> int:
    """What a row really takes on disk, indexes and part-filled pages included, so the limit is
    not passed. Fitted to measured tables (SQLite `dbstat`, PostgreSQL 14
    `pg_total_relation_size`), with a margin for churn."""
    if dialect == "postgresql":
        return levels_bytes * 6 // 5 + 250  # dead rows until autovacuum
    return (levels_bytes + 95) * 5 // 4


BATCH = 100
#: Quiet minutes in a row share one row (`trades` 0, its number of minutes in `step`), so that
#: a thin market's coverage costs next to nothing.
MAX_RUN = 1440
#: Room freed beyond what a write needs, so not every write has to delete.
SLACK = 0.02


def _of(key: Key) -> tuple[Any, ...]:
    m = FlowMinute
    return (m.source == key[0], m.symbol == key[1], m.venue == key[2])


def _run_minutes(at: int, length: float, start: int, end: int) -> range:
    """The minutes of a quiet run that fall in [start, end)."""
    first = max(at, -(-start // 60) * 60)
    return range(first, min(at + max(1, int(length)) * 60, end), 60)


@dataclass(frozen=True)
class SymbolUsage:
    source: str
    symbol: str
    venue: str
    bytes: int
    first: int
    last: int
    minutes: int


class FlowStore:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine
        self._lock = threading.Lock()
        self._used: int | None = None

    def used(self) -> int:
        with self._lock:
            return self._count()

    def _count(self) -> int:
        if self._used is None:
            with Session(self._engine) as s:
                self._used = int(s.scalar(select(func.sum(FlowMinute.size))) or 0)
        return self._used

    def write(self, items: Sequence[tuple[Key, Minute]], max_bytes: int) -> None:
        """Save minutes, deleting the oldest first when they would pass `max_bytes` (0: save
        nothing)."""
        if max_bytes <= 0 or not items:
            return
        latest: dict[tuple[str, str, str, int], Minute] = {}
        for key, minute in items:
            ident = (*key, minute.minute)
            if ident not in latest or better(minute, latest[ident]):
                latest[ident] = minute
        with self._lock:
            used = self._count()
            quiet: dict[Key, list[tuple[int, float | None]]] = {}
            for ident, minute in list(latest.items()):
                if not minute.trades and not minute.buy and not minute.sell:
                    del latest[ident]
                    if minute.complete:  # a partial minute without a trade says nothing
                        quiet.setdefault(ident[:3], []).append((minute.minute, minute.rate))
            old = self._existing(list(latest))
            rows, delta = self._runs(quiet)
            for ident, minute in latest.items():
                before = old.get(ident)
                if before is not None and not better(minute, before[0]):
                    continue
                blob = pack_levels(minute.levels)
                size = row_size(self._engine.dialect.name, len(blob))
                delta += size - (before[1] if before else 0)
                if before is not None and before[2] > 1:  # it was the start of a quiet run
                    rows.append(self._run_row(ident[:3], ident[3] + 60, before[2] - 1, None))
                    delta += rows[-1]["size"]
                rows.append(
                    {
                        "source": ident[0],
                        "symbol": ident[1],
                        "venue": ident[2],
                        "minute": ident[3],
                        "buy": minute.buy,
                        "sell": minute.sell,
                        "trades": minute.trades,
                        "step": minute.step,
                        "levels": blob,
                        "rate": minute.rate,
                        "complete": minute.complete,
                        "size": size,
                    }
                )
            if used + delta > max_bytes:
                used -= self._delete_oldest(used + delta - int(max_bytes * (1 - SLACK)))
                # More than everything older: the newest of this write are what fits.
                rows.sort(key=lambda r: r["minute"], reverse=True)
                room, kept = max_bytes - used, []
                for row in rows:
                    if row["size"] > room:
                        break
                    room -= row["size"]
                    kept.append(row)
                rows = kept
                self._used = None
            self._upsert(rows)
            self._used = None if self._used is None else used + delta

    def _run_row(self, key: Key, start: int, length: int, rate: float | None) -> dict[str, Any]:
        return {
            "source": key[0],
            "symbol": key[1],
            "venue": key[2],
            "minute": start,
            "buy": 0.0,
            "sell": 0.0,
            "trades": 0,
            "step": float(length),
            "levels": b"",
            "rate": rate,
            "complete": True,
            "size": row_size(self._engine.dialect.name, 0),
        }

    def _runs(
        self, quiet: dict[Key, list[tuple[int, float | None]]]
    ) -> tuple[list[dict[str, Any]], int]:
        """The rows that record these quiet minutes, and the bytes they add."""
        m = FlowMinute
        rows: list[dict[str, Any]] = []
        delta = 0
        for key, minutes in quiet.items():
            minutes.sort()
            query = select(m.minute, m.trades, m.step, m.rate).where(
                *_of(key),
                m.minute >= minutes[0][0] - MAX_RUN * 60,
                m.minute <= minutes[-1][0],
            )
            with Session(self._engine) as s:
                held = s.execute(query).all()
            traded = {r.minute for r in held if r.trades}
            #: start -> [minutes, rate]
            runs = {r.minute: [max(1, int(r.step)), r.rate] for r in held if not r.trades}
            ends = {start + run[0] * 60: start for start, run in runs.items()}
            covered = {start + i * 60 for start, run in runs.items() for i in range(int(run[0]))}
            changed: set[int] = set()
            for second, rate in minutes:
                if second in covered or second in traded:
                    continue
                start = ends.pop(second, None)
                if start is None or runs[start][0] >= MAX_RUN:
                    start = second
                    runs[start] = [0, rate]
                    delta += row_size(self._engine.dialect.name, 0)
                runs[start][0] += 1
                ends[second + 60] = start
                covered.add(second)
                changed.add(start)
            rows += [self._run_row(key, at, int(runs[at][0]), runs[at][1]) for at in changed]
        return rows, delta

    def _existing(
        self, idents: list[tuple[str, str, str, int]]
    ) -> dict[tuple[str, str, str, int], tuple[Minute, int, int]]:
        """Saved minute, its size and, for a quiet run, its length."""
        m = FlowMinute
        out = {}
        with Session(self._engine) as s:
            for i in range(0, len(idents), BATCH):
                query = select(
                    m.source,
                    m.symbol,
                    m.venue,
                    m.minute,
                    m.buy,
                    m.sell,
                    m.trades,
                    m.step,
                    m.complete,
                    m.size,
                ).where(tuple_(m.source, m.symbol, m.venue, m.minute).in_(idents[i : i + BATCH]))
                for r in s.execute(query):
                    ident = (r.source, r.symbol, r.venue, r.minute)
                    held = Minute(r.minute, buy=r.buy, sell=r.sell, complete=r.complete)
                    out[ident] = (held, r.size, 0 if r.trades else int(r.step))
        return out

    def _upsert(self, rows: list[dict[str, Any]]) -> None:
        if not rows:
            return
        columns = ("buy", "sell", "trades", "step", "levels", "rate", "complete", "size")
        with Session(self._engine) as s, s.begin():
            insert = dialect_insert(s)
            for i in range(0, len(rows), BATCH):
                stmt = insert(FlowMinute).values(rows[i : i + BATCH])
                s.execute(
                    stmt.on_conflict_do_update(
                        index_elements=["source", "symbol", "venue", "minute"],
                        set_={c: stmt.excluded[c] for c in columns},
                    )
                )

    def _delete_oldest(self, need: int) -> int:
        """Delete whole minutes, oldest first, until `need` bytes are freed; returns how many
        were. The caller holds the lock."""
        m = FlowMinute
        freed = 0
        while freed < need:
            with Session(self._engine) as s, s.begin():
                query = select(m.minute, func.sum(m.size)).group_by(m.minute)
                groups = s.execute(query.order_by(m.minute).limit(2000)).all()
                if not groups:
                    break
                cutoff = groups[0][0]
                for minute, size in groups:
                    cutoff = minute
                    freed += int(size)
                    if freed >= need:
                        break
                s.execute(delete(m).where(m.minute <= cutoff))
        return freed

    def prune(self, max_bytes: int, keep_days: int | None, now: int) -> None:
        """Apply the age and size limits. A limit of 0 stops saving but deletes nothing."""
        with self._lock:
            if keep_days is not None:
                with Session(self._engine) as s, s.begin():
                    old = FlowMinute.minute < now - keep_days * 86400
                    s.execute(delete(FlowMinute).where(old))
            self._used = None
            used = self._count()
            if 0 < max_bytes < used:
                self._delete_oldest(used - max_bytes)
                self._used = None

    def read(self, key: Key, start: int, end: int, levels: bool = True) -> dict[int, Minute]:
        """The saved minutes in [start, end); price levels only when asked."""
        m = FlowMinute
        columns: list[Any] = [m.minute, m.buy, m.sell, m.trades, m.step, m.rate, m.complete]
        if levels:
            columns.append(m.levels)
        query = select(*columns).where(*_of(key), m.minute >= start - MAX_RUN * 60, m.minute < end)
        out: dict[int, Minute] = {}
        quiet = []
        with Session(self._engine) as s:
            for r in s.execute(query.execution_options(yield_per=2000)):
                if not r.trades and not r.buy and not r.sell:
                    quiet.append(r)
                elif r.minute >= start:
                    out[r.minute] = Minute(
                        r.minute,
                        r.buy,
                        r.sell,
                        r.trades,
                        r.step,
                        unpack_levels(r.levels) if levels else {},
                        r.rate,
                        r.complete,
                    )
        for r in quiet:
            for second in _run_minutes(r.minute, r.step, start, end):
                if second not in out:
                    out[second] = Minute(second, rate=r.rate, complete=r.complete)
        return out

    def totals(
        self, key: Key, start: int, end: int, group: int
    ) -> dict[int, tuple[float, float, int]]:
        """(buy, sell, complete minutes) of [start, end) by spans of `group` seconds, summed in
        the database."""
        m = FlowMinute
        at = (m.minute - m.minute % group).label("at")
        query = (
            select(at, func.sum(m.buy), func.sum(m.sell), func.sum(case((m.complete, 1), else_=0)))
            .where(*_of(key), m.minute >= start, m.minute < end, m.trades > 0)
            .group_by(at)
        )
        quiet = select(m.minute, m.step).where(
            *_of(key), m.minute >= start - MAX_RUN * 60, m.minute < end, m.trades == 0, m.complete
        )
        with Session(self._engine) as s:
            out = {r[0]: (float(r[1]), float(r[2]), int(r[3])) for r in s.execute(query)}
            for r in s.execute(quiet.execution_options(yield_per=2000)):
                for second in _run_minutes(r.minute, r.step, start, end):
                    span = second - second % group
                    buy, sell, whole = out.get(span, (0.0, 0.0, 0))
                    out[span] = (buy, sell, whole + 1)
        return out

    def level_rows(self, key: Key, start: int, end: int) -> Iterator[Minute]:
        """The minutes with trades in [start, end), a few at a time."""
        m = FlowMinute
        query = select(m.minute, m.step, m.levels, m.rate).where(
            *_of(key), m.minute >= start, m.minute < end, m.trades > 0
        )
        with Session(self._engine) as s:
            for r in s.execute(query.execution_options(yield_per=500)):
                levels = unpack_levels(r.levels)
                yield Minute(r.minute, step=r.step, levels=levels, rate=r.rate)

    def max_step(self, key: Key, start: int, end: int) -> float:
        m = FlowMinute
        query = select(func.max(m.step)).where(
            *_of(key), m.minute >= start, m.minute < end, m.trades > 0
        )
        with Session(self._engine) as s:
            return float(s.scalar(query) or 0.0)

    def has(self, key: Key, start: int, end: int) -> bool:
        m = FlowMinute
        query = select(m.minute).where(*_of(key), m.minute >= start - MAX_RUN * 60, m.minute < end)
        with Session(self._engine) as s:
            return s.scalar(query.limit(1)) is not None

    def delete_source(self, source: str) -> None:
        with self._lock, Session(self._engine) as s, s.begin():
            s.execute(delete(FlowMinute).where(FlowMinute.source == source))
            self._used = None

    def oldest(self, key: Key) -> int | None:
        """The oldest saved minute of `key` with price levels."""
        m = FlowMinute
        query = select(func.min(m.minute)).where(
            m.source == key[0], m.symbol == key[1], m.venue == key[2], m.trades > 0
        )
        with Session(self._engine) as s:
            value = s.scalar(query)
        return None if value is None else int(value)

    def usage(self) -> list[SymbolUsage]:
        m = FlowMinute
        length = case((and_(m.trades == 0, m.step > 1), m.step), else_=1)
        query = select(
            m.source,
            m.symbol,
            m.venue,
            func.sum(m.size),
            func.min(m.minute),
            func.max(m.minute + (length - 1) * 60),
            func.sum(length),
        ).group_by(m.source, m.symbol, m.venue)
        with Session(self._engine) as s:
            return [
                SymbolUsage(r[0], r[1], r[2], int(r[3]), int(r[4]), int(r[5]), int(r[6]))
                for r in s.execute(query)
            ]

    def delete_all(self) -> None:
        with self._lock, Session(self._engine) as s, s.begin():
            s.execute(delete(FlowMinute))
            self._used = 0
