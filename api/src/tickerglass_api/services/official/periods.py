"""Dates of published periods, and growth between them."""

from collections.abc import Sequence
from datetime import UTC, date, datetime

from .catalogue import SeriesDef


def month_ts(year: int, month: int) -> int:
    """The first second of a month. `ValueError` for a month that does not exist."""
    return int(datetime(year, month, 1, tzinfo=UTC).timestamp())


def day_ts(iso: str) -> int:
    day = date.fromisoformat(iso)
    return int(datetime(day.year, day.month, day.day, tzinfo=UTC).timestamp())


def finish(rows: Sequence[tuple[int, float]], kind: SeriesDef) -> list[tuple[int, float]]:
    """Published values as they are stored: ascending, in the unit of the catalogue, and as
    growth where the agency gives only levels. A period whose base is missing is left out."""
    out = sorted((t, v * kind.scale if kind.scale != 1.0 else v) for t, v in rows)
    if not kind.growth:
        return out
    # Growth is only ever taken of quarters.
    return changes(out, 12 if kind.growth == "year" else 3, digits=2)


def changes(
    rows: Sequence[tuple[int, float]], months: int, *, digits: int, percent: bool = True
) -> list[tuple[int, float]]:
    """The change of each value on the one exactly `months` earlier, in percent or as a plain
    difference. A period without that earlier value is left out, never compared with another."""
    level = dict(rows)
    out = []
    for t, v in rows:
        day = datetime.fromtimestamp(t, UTC)
        at = day.year * 12 + day.month - 1 - months
        base = level.get(month_ts(at // 12, at % 12 + 1))
        if base is None or (percent and base <= 0):
            continue
        # `+ 0.0`: a fall too small to show is 0, not -0.
        out.append((t, round((v / base - 1) * 100 if percent else v - base, digits) + 0.0))
    return out
