"""The 13F ingest job (docs/sec.md): a peer of `FilingAlertJob`, started and stopped with the app.

Idle until the admin turns the holders feature on and SEC is configured. Then, every few hours
(and right after the switch is turned on), it reads SEC's data-sets page and ingests the newest
window when it is not the stored one. The ingest is long and blocking, so it runs in a thread;
the `job_leases` row `sec-13f` keeps several workers from ingesting at once and is renewed from
the ingest's progress callback. A failure is logged and stored in the state, the previous data
stays. "Run now" (`run_now`) ingests the newest window even when it is already stored.
"""

import asyncio
import contextlib
import logging
import math
import threading
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from sqlalchemy import Engine

from ...settings import Settings
from ..screener.lease import RENEW_EVERY, Lease
from .config import holders_enabled, resolve_identity
from .f13 import F13Aborted, F13Error, download_wait, load_state, update_state
from .holders import HoldersService

log = logging.getLogger(__name__)

LEASE_NAME = "sec-13f"
TICK_S = 6 * 3600.0
#: After a start the first check waits this long: a restart does not call SEC at once.
FIRST_DELAY_S = 300.0
STOP_WAIT_S = 10.0
#: An ingest has long SQL-only phases, so its lease lives longer than the default 120 s; a
#: heartbeat thread renews it all the while.
LEASE_TTL = timedelta(minutes=10)


class HoldersJob:
    def __init__(
        self,
        engine: Engine,
        settings: Settings,
        *,
        holders: Callable[[], HoldersService],
        now: Callable[[], datetime] | None = None,
        lease: Lease | None = None,
        tick_s: float = TICK_S,
        first_delay_s: float = FIRST_DELAY_S,
        renew_every_s: float = RENEW_EVERY.total_seconds(),
    ) -> None:
        self._engine = engine
        self._settings = settings
        self._holders = holders
        self._now = now or (lambda: datetime.now(UTC))
        self.lease = lease or Lease(engine, LEASE_NAME, ttl=LEASE_TTL)
        self._tick_s = tick_s
        self._first_delay_s = first_delay_s
        self._renew_every_s = renew_every_s
        self._task: asyncio.Task[None] | None = None
        self._manual: threading.Thread | None = None
        self._wake: asyncio.Event | None = None
        self._busy = threading.Lock()
        self._stopping = threading.Event()
        self._lost = threading.Event()
        #: Set while no ingest runs in this process (`stop` waits for it).
        self._idle = threading.Event()
        self._idle.set()

    # -- state ---------------------------------------------------------------

    @property
    def running(self) -> bool:
        """Whether this process is ingesting right now."""
        return self._busy.locked()

    def active(self) -> bool:
        """Whether an ingest runs anywhere: here, or in another worker holding the lease."""
        return self.running or self.lease.holder(self._now()) is not None

    def unavailable(self) -> str | None:
        """Why no ingest can run (not configured, switched off), else None."""
        if resolve_identity(self._engine, self._settings).user_agent is None:
            return "the SEC User-Agent is not configured"
        if not holders_enabled(self._engine):
            return "institutional holders are not enabled"
        return None

    def cooldown(self) -> str | None:
        """Why the data sets may not be downloaded again yet, else None."""
        wait = download_wait(load_state(self._engine), self._now())
        if wait is None:
            return None
        minutes = max(1, math.ceil(wait.total_seconds() / 60))
        return f"the 13F data was downloaded less than an hour ago; try again in {minutes} min"

    # -- lifecycle -----------------------------------------------------------

    def start(self) -> None:
        self._stopping.clear()
        self._wake = asyncio.Event()
        self._task = asyncio.create_task(self._loop(), name="sec-13f")

    def wake(self) -> None:
        """Check for a new window soon (the admin just switched holders on)."""
        if self._wake is not None:
            self._wake.set()

    async def stop(self) -> None:
        self._stopping.set()
        task, self._task = self._task, None
        manual, self._manual = self._manual, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        # A running ingest (scheduled or manual) notices `_stopping` at its next progress call.
        if manual is not None or not self._idle.is_set():
            await asyncio.to_thread(self._idle.wait, STOP_WAIT_S)

    async def _loop(self) -> None:
        delay = self._first_delay_s
        while True:
            assert self._wake is not None
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), timeout=delay)
            self._wake.clear()
            delay = self._tick_s
            try:
                await asyncio.to_thread(self.tick)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("13F pass failed")

    # -- passes --------------------------------------------------------------

    def _begin(self) -> bool:
        """Claim the ingest (this process, then the cross-process lease)."""
        if not self._busy.acquire(blocking=False):
            return False
        try:
            claimed = self.lease.acquire(self._now())
        except Exception:
            self._busy.release()
            raise
        if not claimed:
            log.info("13F ingest skipped: another worker holds the lease")
            self._busy.release()
            return False
        self._lost.clear()
        self._idle.clear()
        return True

    def tick(self) -> bool:
        """One scheduled pass; True when a new window was ingested. Idle while holders are off
        or SEC is not configured."""
        if self.unavailable() is not None or not self._begin():
            return False
        return self._run(force=False)

    async def run_now(self) -> bool:
        """Start an ingest of the newest window in the background; False when one is already
        running (here or in another worker)."""
        if not await asyncio.to_thread(self._begin):
            return False
        # A plain thread, not a task: it belongs to no event loop and never blocks one.
        self._manual = threading.Thread(
            target=self._run, args=(True,), name="sec-13f-now", daemon=True
        )
        self._manual.start()
        return True

    def _progress(self) -> None:
        if self._stopping.is_set():
            raise F13Aborted("13F ingest stopped: the server is shutting down")
        if self._lost.is_set():
            raise F13Aborted("13F ingest stopped: lost the job lease")

    def _heartbeat(self, done: threading.Event) -> None:
        """Renew the lease until `done`, whatever the ingest is doing (a long SQL statement
        calls no progress hook). A failed renewal marks the lease lost for `_progress`."""
        while not done.wait(self._renew_every_s):
            try:
                if not self.lease.acquire(self._now()):
                    self._lost.set()
                    return
            except Exception:
                log.exception("could not renew the 13F lease")
                self._lost.set()
                return

    def _run(self, force: bool) -> bool:
        """The claimed ingest (always releases the claim)."""
        done = threading.Event()
        beat = threading.Thread(target=self._heartbeat, args=(done,), name="sec-13f-lease")
        beat.start()
        try:
            outcome = self._holders().ingest(force=force, progress=self._progress)
            if outcome is not None:
                log.info(
                    "13F ingest: period %s, %d filers, %d securities",
                    outcome.period,
                    outcome.filers,
                    outcome.securities,
                )
            return outcome is not None
        except Exception as exc:
            log.warning("13F ingest failed: %s", exc, exc_info=not isinstance(exc, F13Error))
            try:
                update_state(self._engine, self._now(), error=str(exc)[:300] or "ingest failed")
            except Exception:
                log.exception("could not store the 13F error")
            return False
        finally:
            done.set()
            beat.join()
            try:
                self.lease.release()
            except Exception:
                log.exception("could not release the 13F lease")
            self._busy.release()
            self._idle.set()
