"""The European Central Bank's data portal: one CSV document per series. Its key rate is published
for every day; kept is the last one of each month, so a long pause is as long on the chart.

https://data.ecb.europa.eu/help/api/data
"""

import csv
import io
import math
from collections.abc import Sequence
from datetime import date

from .agency import Plan, Request, UnexpectedAnswer, Values
from .catalogue import ECB, Series
from .periods import finish, month_ts


def plan(batch: Sequence[Series], today: date, first: bool) -> Plan:
    base = f"https://{ECB.host}/service/data"
    query = "format=csvdata&detail=dataonly"
    return Plan(tuple(Request(f"{base}/{x.kind.ident}?{query}") for x in batch))


def read(body: bytes, batch: Sequence[Series]) -> Values:
    try:
        rows: dict[str, dict[int, float]] = {}
        latest: dict[tuple[str, int], date] = {}
        for row in csv.DictReader(io.StringIO(body.decode("utf-8-sig"))):
            text = row["OBS_VALUE"].strip()
            if text and math.isfinite(value := float(text)):
                day = date.fromisoformat(row["TIME_PERIOD"])
                month = month_ts(day.year, day.month)
                if day >= latest.get((row["KEY"], month), day):
                    latest[row["KEY"], month] = day
                    rows.setdefault(row["KEY"], {})[month] = value
    except (KeyError, TypeError, ValueError, AttributeError, csv.Error) as exc:
        raise UnexpectedAnswer(f"not a data table ({type(exc).__name__})") from None
    return {
        x.symbol: finish(list(rows[x.kind.dataset].items()), x.kind)
        for x in batch
        if x.kind.dataset in rows
    }
