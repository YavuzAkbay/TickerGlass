"""Eurostat's statistics API (JSON-stat 2.0): the URL of a request and the parser of its answer.

https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access
"""

import json
import math
import re
import urllib.parse
from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime
from typing import Any

from .agency import Plan, Request, UnexpectedAnswer, Values
from .catalogue import Series, SeriesDef

HOST = "ec.europa.eu"
_BASE = f"https://{HOST}/eurostat/api/dissemination/statistics/1.0/data"
_MONTH = re.compile(r"(\d{4})-(\d{2})")
_QUARTER = re.compile(r"(\d{4})-Q([1-4])")

#: Agency area code -> (unix seconds of the period's first day, value), ascending.
Observations = dict[str, list[tuple[int, float]]]


def data_url(kind: SeriesDef, geos: Sequence[str]) -> str:
    """The full history of one series for several areas, in one request."""
    query = [("format", "JSON"), ("lang", "EN"), *kind.params, *(("geo", g) for g in geos)]
    return f"{_BASE}/{kind.dataset}?{urllib.parse.urlencode(query)}"


def dataset_url(kind: SeriesDef) -> str:
    """The page of the dataset, for people."""
    return f"https://{HOST}/eurostat/databrowser/view/{kind.dataset}/default/table"


def _positions(dimension: Mapping[str, Any]) -> dict[int, str]:
    """Position -> category code (JSON-stat allows a list or a mapping)."""
    index = dimension["category"]["index"]
    if isinstance(index, list):
        return dict(enumerate(index))
    return {int(pos): code for code, pos in index.items()}


def _period_ts(code: str, quarterly: bool) -> int | None:
    """The first day of a month (`2026-11`), or of a quarter (`2026-Q3`)."""
    m = (_QUARTER if quarterly else _MONTH).fullmatch(code)
    if m is None:
        return None
    month = int(m.group(2)) * 3 - 2 if quarterly else int(m.group(2))
    if not 1 <= month <= 12:
        return None
    return int(datetime(int(m.group(1)), month, 1, tzinfo=UTC).timestamp())


def parse(body: bytes, *, quarterly: bool = False) -> Observations:
    """Observations by area, one per month or quarter. Periods without a value are left out,
    never filled in."""
    try:
        doc = json.loads(body)
        ids: list[str] = doc["id"]
        sizes: list[int] = doc["size"]
        values = doc["value"]
        dims = doc["dimension"]
        geo_at, time_at = ids.index("geo"), ids.index("time")
        others = [n for i, n in enumerate(sizes) if i not in (geo_at, time_at)]
        geos, times = _positions(dims["geo"]), _positions(dims["time"])
        cells = enumerate(values) if isinstance(values, list) else values.items()
        if any(n > 1 for n in others):
            raise UnexpectedAnswer("more than one series per area")
        # Row-major order: the stride of a dimension is the product of the sizes after it.
        geo_stride, time_stride = math.prod(sizes[geo_at + 1 :]), math.prod(sizes[time_at + 1 :])
        out: Observations = {}
        for key, value in cells:
            if value is None:
                continue
            cell, number = int(key), float(value)
            ts = _period_ts(times[cell // time_stride % sizes[time_at]], quarterly)
            if ts is None:
                raise UnexpectedAnswer("a period of another length")
            if math.isfinite(number):
                out.setdefault(geos[cell // geo_stride % sizes[geo_at]], []).append((ts, number))
    except UnexpectedAnswer:
        raise
    except (KeyError, IndexError, TypeError, ValueError, AttributeError, ZeroDivisionError) as exc:
        raise UnexpectedAnswer(f"not a JSON-stat dataset ({type(exc).__name__})") from None
    return {geo: sorted(rows) for geo, rows in out.items()}


def plan(batch: Sequence[Series], today: date, first: bool) -> Plan:
    return Plan((Request(data_url(batch[0].kind, [x.geo for x in batch])),))


def read(body: bytes, batch: Sequence[Series]) -> Values:
    found = parse(body, quarterly=batch[0].kind.every == "quarter")
    return {x.symbol: found[x.geo] for x in batch if x.geo in found}
