"""Pieces shared by the SEC services (`insiders.py`, `filings.py`): SEC's spelling of a ticker,
the ticker -> CIK map, the per-CIK lock (one refresh of an issuer at a time, whichever feature
asks), the fetch state and conflict-ignoring inserts."""

import logging
import re
import threading
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import Engine, delete, func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ...breadthns import is_breadth
from ...localns import is_local
from ...models import SecFetchState, SecTicker
from ...providers.base import ProviderError, UpstreamUnavailable
from ...providers.exchanges import split_symbol
from ...providers.http import Send, urllib_send
from ...settings import Settings
from ..holds import UpstreamHold
from .client import OpenStream, SecClient
from .config import resolve_identity

log = logging.getLogger(__name__)

TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
TICKERS_FRESH = timedelta(hours=24)
#: After SEC failed, how long a refresh is not tried again.
RETRY_AFTER_FAILURE = timedelta(minutes=5)

_US_TICKER = re.compile(r"[A-Z0-9]{1,6}(?:[.-][A-Z]{1,2})?")


class CikLocks:
    """One lock per issuer. Services that share an instance (the app builds one) never refresh
    the same issuer at the same time, whichever feature asked."""

    def __init__(self) -> None:
        self._guard = threading.Lock()
        self._locks: dict[int, threading.Lock] = {}

    def __call__(self, cik: int) -> threading.Lock:
        with self._guard:
            return self._locks.setdefault(cik, threading.Lock())


def sec_ticker(symbol: str) -> str | None:
    """SEC's spelling of a US-listed ticker (`BRK.B` and `BRK-B` -> `BRK-B`), or None for a
    symbol with an exchange suffix, crypto, FX, an index, a breadth or imported series."""
    text = symbol.strip().upper()
    if not text or is_local(text) or is_breadth(text):
        return None
    if any(c in text for c in "^=/:") or text.endswith("-USD"):
        return None
    _, exchange = split_symbol(text)
    if exchange is not None or not _US_TICKER.fullmatch(text):
        return None
    return text.replace(".", "-")


def utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def filing_index_url(cik: int, accession: str) -> str:
    folder = accession.replace("-", "")
    return f"https://www.sec.gov/Archives/edgar/data/{cik}/{folder}/{accession}-index.htm"


def insert_ignore(session: Session, model: Any, rows: Sequence[dict[str, Any]]) -> None:
    """Insert rows, skipping those another process stored first (SQLite and PostgreSQL)."""
    if not rows:
        return
    dialect = session.get_bind().dialect.name
    insert = pg_insert if dialect == "postgresql" else sqlite_insert
    session.execute(insert(model).on_conflict_do_nothing(), list(rows))


class SecSource:
    """Engine, settings, the injectable transport and clock, and the ticker map."""

    def __init__(
        self,
        engine: Engine,
        settings: Settings,
        *,
        send: Send = urllib_send,
        open_stream: OpenStream | None = None,
        clock: Any = None,
        locks: CikLocks | None = None,
    ) -> None:
        self._engine = engine
        self._settings = settings
        self._send = send
        self._open_stream = open_stream
        self._now = clock or (lambda: datetime.now(UTC))
        self._tickers_lock = threading.Lock()
        self._tickers_failed_at: datetime | None = None
        self._cik_lock = locks or CikLocks()

    def client(self) -> SecClient | None:
        """A client with the User-Agent in force, None while SEC is not configured."""
        identity = resolve_identity(self._engine, self._settings)
        agent = identity.user_agent
        if agent is None:
            return None
        return SecClient(
            lambda: agent,
            send=self._send,
            open_stream=self._open_stream,
            hold=UpstreamHold(self._engine, "sec"),
        )

    def resolve(self, symbol: str) -> tuple[str, tuple[int, str] | None]:
        """`(status, (cik, name))`: status `ok`, `unsupported`, `not_configured` or `unknown`.
        Raises `UpstreamUnavailable` / `ProviderError` when the ticker map cannot be had."""
        ticker = sec_ticker(symbol)
        if ticker is None:
            return "unsupported", None
        client = self.client()
        if client is None:
            return "not_configured", None
        hit = self._lookup(ticker, client)
        return ("ok", hit) if hit is not None else ("unknown", None)

    def sync_tickers(self) -> bool:
        """Refresh the ticker map when it is older than a day; False without a User-Agent."""
        client = self.client()
        if client is None:
            return False
        with self._tickers_lock:
            self._refresh_tickers(client)
        return True

    # ------------------------------------------------------------------ ticker map

    def _lookup(self, ticker: str, client: SecClient) -> tuple[int, str] | None:
        with self._tickers_lock:
            self._refresh_tickers(client)
        with Session(self._engine) as session:
            row = session.get(SecTicker, ticker)
            return (row.cik, row.name) if row is not None else None

    def _refresh_tickers(self, client: SecClient) -> None:
        now = self._now()
        with Session(self._engine) as session:
            newest = session.scalar(select(func.max(SecTicker.updated_at)))
        if newest is not None and now - utc(newest) < TICKERS_FRESH:
            return
        failed_at = self._tickers_failed_at
        if failed_at is not None and now - failed_at < RETRY_AFTER_FAILURE:
            if newest is not None:
                return
            raise UpstreamUnavailable("SEC EDGAR failed recently; not retrying yet")
        try:
            data = client.get_json(TICKERS_URL)
        except (UpstreamUnavailable, ProviderError):
            self._tickers_failed_at = now
            if newest is not None:
                log.info("SEC ticker map refresh failed: using the stored map")
                return
            raise
        entries = data.values() if isinstance(data, dict) else []
        rows: dict[str, dict[str, Any]] = {}
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            ticker, cik, title = entry.get("ticker"), entry.get("cik_str"), entry.get("title")
            if not isinstance(ticker, str) or not isinstance(cik, int) or isinstance(cik, bool):
                continue
            key = ticker.strip().upper().replace(".", "-")
            if key and len(key) <= 16 and key not in rows:
                rows[key] = {
                    "ticker": key,
                    "cik": cik,
                    "name": str(title or "")[:200],
                    "updated_at": now,
                }
        if not rows:
            raise ProviderError("SEC EDGAR: empty ticker map")
        with Session(self._engine) as session, session.begin():
            session.execute(delete(SecTicker))
            insert_ignore(session, SecTicker, list(rows.values()))

    # ------------------------------------------------------------------ state

    def _write_state(self, cik: int, **values: Any) -> None:
        """Upsert the fetch state (another process may create the row first)."""
        with Session(self._engine) as session, session.begin():
            insert_ignore(session, SecFetchState, [{"cik": cik}])
            session.execute(update(SecFetchState).where(SecFetchState.cik == cik).values(**values))
