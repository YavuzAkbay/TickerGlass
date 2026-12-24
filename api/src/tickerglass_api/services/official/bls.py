"""The US Bureau of Labor Statistics' public API, without a key: 25 requests a day, 25 series and
10 years each. All series therefore share their requests: a few for the history, one a day after.

https://www.bls.gov/developers/api_signature_v2.htm
"""

import json
import math
from collections.abc import Sequence
from datetime import date

from .agency import Plan, Request, UnexpectedAnswer, Values
from .catalogue import BLS, Series
from .periods import finish, month_ts

_URL = f"https://{BLS.host}/publicAPI/v2/timeseries/data/"
_YEARS = 10
#: Requests spent on the history of a first download.
_WINDOWS = 4


def plan(batch: Sequence[Series], today: date, first: bool) -> Plan:
    ids = [x.kind.ident for x in batch]
    requests = []
    for i in range(_WINDOWS if first else 1):
        end = today.year - i * _YEARS
        body = {"seriesid": ids, "startyear": str(end - _YEARS + 1), "endyear": str(end)}
        requests.append(Request(_URL, json.dumps(body).encode()))
    since = None if first else month_ts(today.year - _YEARS + 1, 1)
    return Plan(tuple(requests), since)


def read(body: bytes, batch: Sequence[Series]) -> Values:
    try:
        doc = json.loads(body)
        if doc["status"] != "REQUEST_SUCCEEDED":
            # Also how the agency says that the day's requests are used up, with HTTP 200.
            raise UnexpectedAnswer("; ".join(map(str, doc.get("message", [])))[:150] or "refused")
        rows: dict[str, list[tuple[int, float]]] = {}
        for series in doc["Results"]["series"]:
            mine = rows.setdefault(series["seriesID"], [])
            for p in series["data"]:
                month = int(p["period"][1:])
                # M13 is the average of the year; "-" is a month that was not surveyed.
                if p["period"][0] != "M" or month > 12 or p["value"].strip() == "-":
                    continue
                value = float(p["value"].replace(",", ""))
                if math.isfinite(value):
                    mine.append((month_ts(int(p["year"]), month), value))
    except UnexpectedAnswer:
        raise
    except (KeyError, IndexError, TypeError, ValueError, AttributeError) as exc:
        raise UnexpectedAnswer(f"not a list of series ({type(exc).__name__})") from None
    return {x.symbol: finish(rows[x.kind.ident], x.kind) for x in batch if x.kind.ident in rows}
