"""Bar row operations shared by the bar cache (`services.bars`) and the history archive
(`services.archive`): how refetched bars compare with stored ones, rescaling and upserting."""

import math
import statistics
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import pandas as pd
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..models import ArchiveBar, Bar

#: Value columns of a bar row, in `BAR_COLUMNS` order after `ts`.
VALUE_COLUMNS = ("open", "high", "low", "close", "adj_close", "volume")
#: Two prices closer than this (relative) are the same price.
REL_TOLERANCE = 1e-6
#: Per-bar price ratios closer than this (relative) are one ratio (prices are rounded).
RATIO_TOLERANCE = 1e-4
#: Closed overlapping bars that must agree on a ratio before history is rescaled.
MIN_UNIFORM_BARS = 2
#: Prices differing by more than this (relative) are no ordinary revision of a bar.
MATERIAL_TOLERANCE = 0.01
UPSERT_BATCH = 2000


@dataclass(frozen=True)
class Same:
    """The refetched closed bars match the stored ones."""


@dataclass(frozen=True)
class Uniform:
    """Every refetched closed bar is the stored one scaled: `close` (and open, high, low)
    by `rc`, `adj_close` by `ra`, at least one of them clearly not 1. A split or a
    re-adjustment of the whole history."""

    rc: float
    ra: float


@dataclass(frozen=True)
class Mixed:
    """The refetched closed bars changed in no common way: revised bars."""


Overlap = Same | Uniform | Mixed


def classify_closed(stored: Sequence[Bar | ArchiveBar], fresh: pd.DataFrame) -> Overlap:
    """How the `stored` closed bars changed in the refetched `fresh` frame (bars missing
    from it are ignored). Only `close` and `adj_close` are compared. A single changed bar
    is `Mixed`: one bar cannot tell a split from a revision. So is a change where some bar
    did not move, or whose common ratios are within `RATIO_TOLERANCE` of 1: rescaling by
    those would let revisions accumulate over the whole history."""
    pairs = _pairs(stored, fresh)
    unchanged = [_close_pair(olds, news, REL_TOLERANCE) for olds, news in pairs]
    if all(unchanged):
        return Same()
    if len(pairs) < MIN_UNIFORM_BARS or any(unchanged):
        return Mixed()
    ratios: list[tuple[float, float]] = []
    for (old_c, old_a), (new_c, new_a) in pairs:
        if old_c == 0 or old_a == 0:
            return Mixed()
        rc, ra = new_c / old_c, new_a / old_a
        if not (math.isfinite(rc) and math.isfinite(ra) and rc > 0 and ra > 0):
            return Mixed()
        ratios.append((rc, ra))
    rc = statistics.fmean(r[0] for r in ratios)
    ra = statistics.fmean(r[1] for r in ratios)
    if abs(rc - 1) <= RATIO_TOLERANCE and abs(ra - 1) <= RATIO_TOLERANCE:
        return Mixed()
    if all(
        math.isclose(c, rc, rel_tol=RATIO_TOLERANCE)
        and math.isclose(a, ra, rel_tol=RATIO_TOLERANCE)
        for c, a in ratios
    ):
        return Uniform(rc, ra)
    return Mixed()


def differs_materially(stored: Sequence[Bar | ArchiveBar], fresh: pd.DataFrame) -> bool:
    """Whether a `stored` bar's `close` or `adj_close` is further from the refetched one
    than `MATERIAL_TOLERANCE` (bars missing from `fresh` are ignored)."""
    return not all(
        _close_pair(olds, news, MATERIAL_TOLERANCE) for olds, news in _pairs(stored, fresh)
    )


def _pairs(
    stored: Sequence[Bar | ArchiveBar], fresh: pd.DataFrame
) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """(stored, fresh) `(close, adj_close)` of every `stored` bar that `fresh` has."""
    if fresh.empty:
        return []
    by_ts: dict[int, tuple[float, float]] = dict(
        zip(
            fresh["ts"].astype("int64").tolist(),
            zip(fresh["close"].tolist(), fresh["adj_close"].tolist(), strict=True),
            strict=True,
        )
    )
    return [((bar.close, bar.adj_close), by_ts[bar.ts]) for bar in stored if bar.ts in by_ts]


def _close_pair(old: tuple[float, float], new: tuple[float, float], rel_tol: float) -> bool:
    return all(math.isclose(o, n, rel_tol=rel_tol) for o, n in zip(old, new, strict=True))


def scaled_values(model: type[Bar] | type[ArchiveBar], by: Uniform) -> dict[str, Any]:
    """`UPDATE ... SET` values scaling stored bars as `by` describes. Prices scale by the
    close ratio and `adj_close` by its own (adjusted OHLC is derived from adj_close / close
    at read time); volume scales inversely, as a split multiplies the share count."""
    return {
        "open": model.open * by.rc,
        "high": model.high * by.rc,
        "low": model.low * by.rc,
        "close": model.close * by.rc,
        "adj_close": model.adj_close * by.ra,
        "volume": model.volume / by.rc,
    }


def bar_records(df: pd.DataFrame, key: dict[str, Any]) -> list[dict[str, Any]]:
    """One row per bar of `df`, each with the series columns of `key`."""
    values = zip(
        df["ts"].astype("int64").tolist(),
        *(df[c].astype(float).tolist() for c in VALUE_COLUMNS),
        strict=True,
    )
    return [
        {**key, "ts": row[0], **dict(zip(VALUE_COLUMNS, row[1:], strict=True))} for row in values
    ]


def dialect_insert(s: Session) -> Any:
    """The `insert` construct with `ON CONFLICT` support of the session's database."""
    return pg_insert if s.get_bind().dialect.name == "postgresql" else sqlite_insert


def upsert_records(
    s: Session,
    model: type[Bar] | type[ArchiveBar],
    key_columns: Sequence[str],
    records: list[dict[str, Any]],
) -> None:
    """Insert `records`, overwriting the values of rows whose key exists."""
    insert = dialect_insert(s)
    for i in range(0, len(records), UPSERT_BATCH):
        stmt = insert(model).values(records[i : i + UPSERT_BATCH])
        stmt = stmt.on_conflict_do_update(
            index_elements=list(key_columns),
            set_={c: stmt.excluded[c] for c in VALUE_COLUMNS},
        )
        s.execute(stmt)
