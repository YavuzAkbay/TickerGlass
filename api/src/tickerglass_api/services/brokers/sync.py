"""Broker sync: decrypt the credentials, fetch, map, hand the rows to the shared import core
(`userdata.portfolio.import_transaction_rows`), store the outcome on the connection.

A connection syncs one run at a time (`SyncBusy` otherwise). The caller's session decides who
can see what: the owner's for a request, a system one for the job. Secrets live only in local
variables of `sync_connection`; errors and `lastError` never contain them.
"""

import logging
import math
import threading
import time
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, ValidationError
from pydantic.alias_generators import to_camel
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from ... import models as m
from ...providers.http import Send
from ...settings import Settings
from ...userdata import portfolio as pf
from .alpaca import AlpacaClient, activity_date, map_activity
from .base import BrokerError, BrokerRateLimited, Skip, clean_text
from .ibkr_flex import FlexClient, map_statement, raw_rows
from .secretbox import SecretBox, SecretUnavailable, make_box

log = logging.getLogger(__name__)

BROKERS = ("alpaca", "ibkr")
MAX_ERROR = 500
UNEXPECTED = "Sync failed unexpectedly"


class SyncBusy(Exception):
    """A sync of this connection is already running."""


class NeedsCredentials(Exception):
    """The stored credentials cannot be decrypted: the user must enter them again."""


class SyncResult(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    batch: str | None
    created: int
    skipped: int
    unsupported: dict[str, int]
    fetched: int
    dry_run: bool
    #: The feed was cut at the page cap: the next sync continues from where this one ended.
    truncated: bool = False


def secret_hint(secret: str) -> str | None:
    return secret[-4:] if len(secret) >= 8 else None


def clean_error(message: str) -> str:
    return clean_text(message, MAX_ERROR)


@dataclass
class Fetched:
    rows: list[dict[str, Any]]
    skips: Counter[str]
    fetched: int
    #: Newest activity day (Alpaca; the sync cursor).
    newest: date | None
    truncated: bool


#: A connection whose broker answered "too many requests" is left alone for this long.
RATE_LIMIT_PAUSE_S = 600.0


class BrokerService:
    """Holds what the routes and the job share: the secret box, the per-connection locks and
    the (test-replaceable) HTTP send / sleep functions."""

    def __init__(
        self,
        engine: Engine,
        settings: Settings,
        *,
        send: Send | None = None,
        sleep: Callable[[float], None] = time.sleep,
        box: SecretBox | None = None,
    ) -> None:
        self.engine = engine
        self.settings = settings
        self.send = send
        self.sleep = sleep
        self.box = box or make_box(settings)
        self._locks: dict[str, threading.Lock] = {}
        self._guard = threading.Lock()
        #: Connection id -> monotonic time before which its broker is not called.
        self._paused: dict[str, float] = {}

    def __repr__(self) -> str:
        return "BrokerService()"

    def _lock(self, cid: str) -> threading.Lock:
        with self._guard:
            return self._locks.setdefault(cid, threading.Lock())

    def forget(self, cid: str) -> None:
        with self._guard:
            self._locks.pop(cid, None)
            self._paused.pop(cid, None)

    def _check_pause(self, cid: str) -> None:
        with self._guard:
            left = self._paused.get(cid, 0.0) - time.monotonic()
        if left > 0:
            raise BrokerError(
                f"The broker asked for fewer requests; try again in {math.ceil(left / 60)} min"
            )

    # -- credentials ----------------------------------------------------------------

    def alpaca(self, key_id: str, secret_key: str, *, paper: bool) -> AlpacaClient:
        return AlpacaClient(key_id, secret_key, paper=paper, send=self.send, sleep=self.sleep)

    # -- sync -----------------------------------------------------------------------

    def sync_connection(
        self,
        session: Session,
        conn: m.BrokerConnection,
        *,
        dry_run: bool = False,
        heartbeat: Callable[[], None] | None = None,
    ) -> SyncResult:
        """`heartbeat` runs between the broker's pages and retry waits (a job renews its lease
        there; it may raise `BrokerError` to abort)."""
        lock = self._lock(conn.id)
        if not lock.acquire(blocking=False):
            raise SyncBusy
        try:
            try:
                self._check_pause(conn.id)
                return self._sync(session, conn, dry_run, heartbeat)
            except BrokerError as exc:
                if isinstance(exc, BrokerRateLimited):
                    with self._guard:
                        self._paused[conn.id] = time.monotonic() + RATE_LIMIT_PAUSE_S
                if not dry_run:
                    self._record_error(session, conn, str(exc))
                raise
            except NeedsCredentials:
                if not dry_run:
                    self._record_error(session, conn, "Re-enter credentials")
                raise
            except Exception as exc:
                # Not `log.exception`: the traceback text could carry request details.
                log.error("broker sync %s failed unexpectedly: %s", conn.id, type(exc).__name__)
                if not dry_run:
                    self._record_error(session, conn, UNEXPECTED)
                raise BrokerError(UNEXPECTED) from None
        finally:
            lock.release()

    def _record_error(self, session: Session, conn: m.BrokerConnection, message: str) -> None:
        session.rollback()
        conn.last_status = "error"
        conn.last_error = clean_error(message)
        conn.last_sync_at = datetime.now(UTC)
        conn.updated_at = conn.last_sync_at
        session.commit()

    def _fetch(
        self,
        conn: m.BrokerConnection,
        secret: dict[str, Any],
        heartbeat: Callable[[], None] | None,
    ) -> Fetched:
        beat = heartbeat or (lambda: None)
        truncated = False
        if conn.broker == "alpaca":
            key_id, secret_key = secret.get("keyId"), secret.get("secretKey")
            if not isinstance(key_id, str) or not isinstance(secret_key, str):
                raise NeedsCredentials
            client = self.alpaca(key_id, secret_key, paper=bool(conn.config.get("paper")))
            currency = client.check()
            after = date.fromisoformat(conn.cursor) if conn.cursor else None
            activities = client.fetch(after, beat)
            truncated = client.truncated
            mapped = [map_activity(a, currency) for a in activities]
            days = [d for a in activities if (d := activity_date(a)) is not None]
            newest = max(days) if days else None
            fetched = len(activities)
        elif conn.broker == "ibkr":
            token, query = secret.get("token"), conn.config.get("queryId")
            if not isinstance(token, str) or not isinstance(query, str) or not query:
                raise NeedsCredentials

            def wait(seconds: float) -> None:
                self.sleep(seconds)
                beat()

            flex = FlexClient(token, query, send=self.send, sleep=wait)
            mapped = map_statement(flex.fetch())
            newest = None
            fetched = len(mapped)
        else:
            raise BrokerError(f"unsupported broker: {conn.broker}")
        skips = Counter(r.reason for r in mapped if isinstance(r, Skip))
        rows: list[dict[str, Any]] = []
        for row in raw_rows(mapped):
            # The importer's own per-row validation: one bad row must not block the rest.
            try:
                pf.TxIn.model_validate(row)
            except ValidationError:
                skips["invalid row"] += 1
            else:
                rows.append(row)
        return Fetched(rows, skips, fetched, newest, truncated)

    def _sync(
        self,
        session: Session,
        conn: m.BrokerConnection,
        dry_run: bool,
        heartbeat: Callable[[], None] | None,
    ) -> SyncResult:
        try:
            secret = self.box.open(conn.secret_enc, conn.id)
        except SecretUnavailable:
            raise NeedsCredentials from None
        got = self._fetch(conn, secret, heartbeat)
        del secret
        source = f"sync:{conn.broker}"
        try:
            imported = pf.import_transaction_rows(
                session, conn.portfolio_id, got.rows, source=source, dry_run=dry_run
            )
        except pf.ImportRowsInvalid as exc:
            log.warning("broker sync %s: %d rows rejected", conn.id, len(exc.errors))
            raise BrokerError(
                f"{len(exc.errors)} rows from {conn.broker} could not be imported; nothing written"
            ) from None
        except pf.ImportConflict:
            raise BrokerError("The import conflicts with stored data; try again") from None
        result = SyncResult(
            batch=imported.batch,
            created=imported.created,
            skipped=imported.skipped,
            unsupported=dict(got.skips),
            fetched=got.fetched,
            dry_run=dry_run,
            truncated=got.truncated,
        )
        if not dry_run:
            now = datetime.now(UTC)
            conn.last_sync_at = now
            conn.updated_at = now
            conn.last_status = "ok"
            conn.last_error = None
            conn.last_batch = imported.batch or conn.last_batch
            conn.last_result = result.model_dump(by_alias=True)
            newest = got.newest
            if newest is not None and (conn.cursor is None or newest.isoformat() > conn.cursor):
                conn.cursor = newest.isoformat()
            session.commit()
        return result
