"""Statistics Canada's Web Data Service: full history of any number of vectors in one request.

https://www.statcan.gc.ca/en/developers/wds/user-guide
"""

import json
import math
import urllib.parse
from collections.abc import Sequence
from datetime import date

from .agency import Plan, Request, UnexpectedAnswer, Values
from .catalogue import STATCAN, Series
from .periods import day_ts, finish

_BASE = f"https://{STATCAN.host}/t1/wds/rest/getDataFromVectorByReferencePeriodRange"
#: Periods before this are not asked for.
_START = "1950-01-01"


def plan(batch: Sequence[Series], today: date, first: bool) -> Plan:
    # Two series can be made from the same vector (growth on a quarter and on a year).
    vectors = dict.fromkeys(x.kind.ident for x in batch)
    query = urllib.parse.urlencode(
        {
            "vectorIds": ",".join(f'"{v}"' for v in vectors),
            "startRefPeriod": _START,
            "endReferencePeriod": f"{today.year}-12-31",
        }
    )
    return Plan((Request(f"{_BASE}?{query}"),))


def read(body: bytes, batch: Sequence[Series]) -> Values:
    try:
        by_vector: dict[str, list[tuple[int, float]]] = {}
        for item in json.loads(body):
            if item["status"] != "SUCCESS":
                continue  # that series is then reported as having no values
            rows = by_vector.setdefault(str(item["object"]["vectorId"]), [])
            for point in item["object"]["vectorDataPoint"]:
                if point["value"] is not None and math.isfinite(value := float(point["value"])):
                    rows.append((day_ts(point["refPer"]), value))
    except (KeyError, TypeError, ValueError, AttributeError) as exc:
        raise UnexpectedAnswer(f"not a list of vectors ({type(exc).__name__})") from None
    return {
        x.symbol: finish(by_vector[x.kind.ident], x.kind)
        for x in batch
        if x.kind.ident in by_vector
    }
