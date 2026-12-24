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
    level = dict(out)
    grown = []
    for t, v in out:
        day = datetime.fromtimestamp(t, UTC)
        # Growth is only ever taken of quarters.
        back = 12 if kind.growth == "year" else 3
        months = day.year * 12 + day.month - 1 - back
        base = level.get(month_ts(months // 12, months % 12 + 1))
        if base:
            grown.append((t, round((v / base - 1) * 100, 2)))
    return grown
