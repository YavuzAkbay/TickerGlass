"""Market breadth, `/api/breadth` (docs/breadth.md): which universes and metrics are stored.
The series themselves are read through the market routes as `BREADTH:<UNIVERSE>.<METRIC>`."""

from typing import Any

from fastapi import APIRouter, Response
from starlette.concurrency import run_in_threadpool

from ..breadthns import METRICS, breadth_symbol
from ..deps import BreadthStoreDep, UserDep
from ..services.breadth.store import METRIC_LABELS
from ._cache_headers import set_no_cache

router = APIRouter(prefix="/breadth", tags=["breadth"])


@router.get("/universes")
async def universes(_: UserDep, store: BreadthStoreDep, response: Response) -> dict[str, Any]:
    """Universes with stored breadth (first and latest session day, days stored, members counted
    on the latest day, their latest value per metric and the chart symbol of each) and the
    metrics, in display order. Empty until a screener snapshot run has finished."""

    def load() -> list[dict[str, Any]]:
        out = store.universes()
        for row in out:
            code = row["universe"]
            row["latest"] = store.latest_values(code)
            row["symbols"] = {m: breadth_symbol(code, m) for m in METRICS}
        return out

    found = await run_in_threadpool(load)
    set_no_cache(response)
    return {
        "universes": found,
        "metrics": [{"metric": m, "name": METRIC_LABELS[m]} for m in METRICS],
    }
