from typing import Annotated, Any

from fastapi import APIRouter, Query, Response

from ..breadthns import is_breadth
from ..deps import SymbolServiceDep, UpstreamGuardDep
from ..localns import is_local
from ._cache_headers import set_max_age, set_no_cache
from ._priority import PriorityDep
from ._symbol import SymbolParam

router = APIRouter(prefix="/symbols", tags=["symbols"])

SYMBOL_MAX_AGE_S = 3600


@router.get("/search")
def search(
    response: Response,
    symbols: SymbolServiceDep,
    q: Annotated[str, Query(min_length=1, max_length=64)],
    limit: Annotated[int, Query(ge=1, le=50)] = 10,
) -> list[dict[str, Any]]:
    found = symbols.search(q, limit)
    # Not kept by the browser: an import or delete (the first one too) must show at once.
    # The service caches the provider's matches.
    set_no_cache(response)
    return found


@router.get("/{symbol}")
def info(
    response: Response,
    symbols: SymbolServiceDep,
    guard: UpstreamGuardDep,
    priority: PriorityDep,
    symbol: SymbolParam,
) -> dict[str, Any]:
    with guard.priority(priority):
        found = symbols.info(symbol)
    if is_local(symbol) or is_breadth(symbol):
        set_no_cache(response)
    else:
        set_max_age(response, SYMBOL_MAX_AGE_S)
    return found
