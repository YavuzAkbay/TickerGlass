"""Which provider filled the market data cache.

Bars and symbol metadata of one provider are not interchangeable with another's (adjusted
closes, session hours, symbol forms), so switching `MARKET_PROVIDER` starts from an empty
cache. The provider id is kept in `app_meta`, extended by the provider's cache identity when
it has one (`crypto:kraken`, `alpaca:iex`; see `providers.registry.cache_source`): the same
provider on another exchange or feed serves other data. User data is never touched, except
the derived screen-alert states (`screen_states`), whose baselines refer to the wiped snapshots.
"""

import logging
from datetime import UTC, datetime

from sqlalchemy import Engine, delete, exists, func, select, update
from sqlalchemy.orm import Session

from ..models import (
    AppMeta,
    Bar,
    BreadthDaily,
    ScreenerFundamental,
    ScreenerRun,
    ScreenerScriptColumn,
    ScreenerScriptValue,
    ScreenerSnapshot,
    ScreenState,
    SeriesMeta,
    SymbolMeta,
)
from .official.service import clear_downloads

log = logging.getLogger(__name__)

#: `app_meta` key holding the provider id that filled the cache.
CACHE_SOURCE_KEY = "cache_source"
#: The only provider there was before the marker existed: a cache without one is its.
LEGACY_SOURCE = "yahoo"
#: `app_meta` key: the newest screener run id at the last wipe. Script columns are computed
#: from the cached bars, so only a later run makes them due again.
SCRIPT_RUN_FLOOR_KEY = "script_columns_run_floor"


def _reset_script_columns(session: Session) -> None:
    """Drop every script column's computed values (all owners), in the caller's transaction.
    On the connection, below the owner guard: a wipe is instance-wide."""
    conn = session.connection()
    conn.execute(delete(ScreenerScriptValue))
    conn.execute(
        update(ScreenerScriptColumn).values(
            done_key=None,
            computed_at=None,
            failed=0,
            claim_key=None,
            status=None,
            claimed_at=None,
            attempts=0,
            error=None,
        )
    )
    last = session.scalar(select(func.max(ScreenerRun.id))) or 0
    now = datetime.now(UTC)
    row = session.get(AppMeta, SCRIPT_RUN_FLOOR_KEY)
    if row is None:
        session.add(AppMeta(key=SCRIPT_RUN_FLOOR_KEY, value=last, updated_at=now))
    else:
        row.value, row.updated_at = last, now


def ensure_cache_source(engine: Engine, source: str) -> bool:
    """Record `source` as the cache's provider. With no marker yet and an empty cache there
    is nothing to clear; a cache without a marker predates the marker and was filled by
    Yahoo, the only provider then. When the recorded provider differs from `source`, bars,
    series bookkeeping, symbol metadata, screener snapshots/fundamentals, breadth counts and
    screen-alert states (the next evaluation is a fresh baseline) are deleted in one
    transaction together with the
    marker update. Returns True when the cache was wiped."""
    now = datetime.now(UTC)
    with Session(engine) as session, session.begin():
        row = session.get(AppMeta, CACHE_SOURCE_KEY)
        if row is None:
            filled = session.scalar(
                select(exists().where(Bar.symbol.is_not(None)))
            ) or session.scalar(select(exists().where(SymbolMeta.symbol.is_not(None))))
            previous = LEGACY_SOURCE if filled else source
            row = AppMeta(key=CACHE_SOURCE_KEY, value=previous, updated_at=now)
            session.add(row)
        else:
            previous = row.value
        if previous == source:
            return False
        tables = (
            Bar,
            SeriesMeta,
            SymbolMeta,
            ScreenerSnapshot,
            ScreenerFundamental,
            ScreenState,
            BreadthDaily,
        )
        for table in tables:
            session.execute(delete(table))
        _reset_script_columns(session)
        row.value = source
        row.updated_at = now
    log.warning(
        "market data provider changed from %s to %s: cached bars and symbol metadata cleared",
        previous,
        source,
    )
    return True


def clear_market_tables(session: Session) -> dict[str, int]:
    """Delete the cached bars, series bookkeeping and symbol metadata (rows per table), in
    the caller's transaction, plus the computed values of script columns and the downloaded
    official statistics. User data and the
    `cache_source` marker stay. Shared by
    `POST /server/cache/clear` and the backup snapshot (on its copy)."""
    deleted: dict[str, int] = {}
    for table in (Bar, SeriesMeta, SymbolMeta):
        result = session.execute(delete(table))
        deleted[table.__tablename__] = int(getattr(result, "rowcount", 0) or 0)
    _reset_script_columns(session)
    clear_downloads(session)
    return deleted
