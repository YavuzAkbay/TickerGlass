"""The Office for National Statistics' time series: one JSON document per series.

https://developer.ons.gov.uk
"""

import json
import math
import re
from collections.abc import Sequence
from datetime import UTC, date, datetime

from .agency import Plan, Request, UnexpectedAnswer, Values
from .catalogue import ONS, Series
from .periods import finish, month_ts

_MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
_MONTH = re.compile(r"(\d{4}) ([A-Z]{3})")
_QUARTER = re.compile(r"(\d{4}) Q([1-4])")


def plan(batch: Sequence[Series], today: date, first: bool) -> Plan:
    return Plan(tuple(Request(f"https://{ONS.host}/{x.kind.ident}/data") for x in batch))


def _ts(label: str, quarterly: bool) -> int:
    m = (_QUARTER if quarterly else _MONTH).fullmatch(label.strip().upper())
    if m is None:
        raise ValueError(label)
    month = int(m[2]) * 3 - 2 if quarterly else _MONTHS.index(m[2]) + 1
    return month_ts(int(m[1]), month)


def read(body: bytes, batch: Sequence[Series]) -> Values:
    try:
        doc = json.loads(body)
        ident = str(doc["description"]["cdid"]).lower()
        found: Values = {}
        for x in batch:
            if x.kind.ident.split("/")[-2] != ident:
                continue
            quarterly = x.kind.every == "quarter"
            rows = [
                (_ts(p["date"], quarterly), float(p["value"]))
                for p in doc["quarters" if quarterly else "months"]
                if str(p["value"]).strip()
            ]
            found[x.symbol] = finish([r for r in rows if math.isfinite(r[1])], x.kind)
    except (KeyError, TypeError, ValueError, AttributeError) as exc:
        raise UnexpectedAnswer(f"not a time series ({type(exc).__name__})") from None
    return found


def next_release(body: bytes) -> datetime | None:
    """When the series is published next ("20 January 2027"), as a time by which it is out."""
    try:
        day = datetime.strptime(json.loads(body)["description"]["nextRelease"], "%d %B %Y")
    except (KeyError, TypeError, ValueError):
        return None  # "To be announced", or missing
    # Releases are at 7:00 or 9:30 in London.
    return day.replace(hour=10, tzinfo=UTC)
