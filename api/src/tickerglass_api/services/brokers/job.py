"""The scheduled broker sync (docs/design/roadmap-v4.md, D5c): a peer of `FilingAlertJob`.

Every `tick_s`, connections with auto-sync on that have not synced for
`BROKER_SYNC_INTERVAL_HOURS` (errors count: they retry after the interval) are synced, one at a
time, under the `job_leases` row `broker-sync`. A failing connection is recorded on itself and
does not stop the others. Interval 0 turns the job off.
"""

import asyncio
import contextlib
import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from sqlalchemy import Engine, select

from ... import models as m
from ...ownership import engine_system_session
from ...settings import Settings
from ..screener.lease import Lease
from .base import BrokerError
from .sync import BrokerService, NeedsCredentials, SyncBusy

log = logging.getLogger(__name__)

LEASE_NAME = "broker-sync"
TICK_S = 900.0


def _utc(dt: datetime) -> datetime:
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


class BrokerSyncJob:
    def __init__(
        self,
        engine: Engine,
        settings: Settings,
        service: Callable[[], BrokerService],
        *,
        now: Callable[[], datetime] | None = None,
        lease: Lease | None = None,
        tick_s: float = TICK_S,
    ) -> None:
        self._engine = engine
        self._settings = settings
        self._service = service
        self._now = now or (lambda: datetime.now(UTC))
        self.lease = lease or Lease(engine, LEASE_NAME)
        self._tick_s = tick_s
        self._task: asyncio.Task[None] | None = None

    def start(self) -> None:
        if self._settings.broker_sync_interval_hours <= 0:
            return
        self._task = asyncio.create_task(self._loop(), name="broker-sync")

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is None:
            return
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task

    async def _loop(self) -> None:
        # The first pass waits a tick: a restart does not call the brokers at once.
        while True:
            await asyncio.sleep(self._tick_s)
            try:
                await asyncio.to_thread(self.tick)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("broker sync pass failed")

    def due(self) -> list[str]:
        """Ids of the auto-sync connections that are due."""
        hours = self._settings.broker_sync_interval_hours
        if hours <= 0:
            return []
        cutoff = self._now() - timedelta(hours=hours)
        with engine_system_session(self._engine) as system:
            rows = system.execute(
                select(m.BrokerConnection.id, m.BrokerConnection.last_sync_at)
                .join(m.User, m.User.id == m.BrokerConnection.owner_id)
                .where(m.BrokerConnection.auto_sync.is_(True), m.User.disabled.is_(False))
                .order_by(m.BrokerConnection.created_at, m.BrokerConnection.id)
            ).all()
        return [cid for cid, last in rows if last is None or _utc(last) <= cutoff]

    def tick(self) -> int:
        """One pass; returns the number of connections synced successfully."""
        ids = self.due()
        if not ids:
            return 0
        if not self.lease.acquire(self._now()):
            log.info("broker sync skipped: another worker holds the lease")
            return 0
        synced = 0
        service = self._service()
        try:
            for cid in ids:
                if not self.lease.acquire(self._now()):
                    log.warning("broker sync stopped: lost the lease")
                    break
                with engine_system_session(self._engine) as session:
                    conn = session.get(m.BrokerConnection, cid)
                    if conn is None or not conn.auto_sync:
                        continue

                    def beat() -> None:
                        if not self.lease.acquire(self._now()):
                            raise BrokerError("Sync stopped: the job lease was lost")

                    try:
                        service.sync_connection(session, conn, heartbeat=beat)
                        synced += 1
                    except (BrokerError, NeedsCredentials, SyncBusy) as exc:
                        # Recorded on the connection already (except a busy one).
                        log.info("broker sync of %s failed: %s", cid, type(exc).__name__)
                    except Exception:
                        log.exception("broker sync of %s failed", cid)
        finally:
            try:
                self.lease.release()
            except Exception:
                log.exception("could not release the broker sync lease")
        return synced
