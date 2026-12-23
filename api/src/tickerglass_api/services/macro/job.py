"""The daily refresh of the economic calendar, a peer of `InsiderSweepJob`, started and stopped
with the app (`MACRO_CALENDAR`, on by default).

First pass shortly after start, then daily; after a pass with a failed source, again in 6 hours.
When a document may be requested next is stored, so restarting the app does not fetch it again.
The `job_leases` row `macro` keeps several workers from fetching at once. Every source is fetched
and stored on its own: one failing (403, 404, timeout, a changed page) keeps its old rows, is
logged and recorded, and leaves the others alone.
"""

import asyncio
import contextlib
import logging
import threading
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import Engine

from ...providers.base import ProviderError, RateLimited
from ...settings import Settings
from ..holidays import US_TZ
from ..screener.lease import Lease
from .bls_schedule import COVERED_UNTIL, bls_events
from .catalogue import MacroEvent
from .client import MacroClient
from .parsers import parse_bea, parse_census, parse_fed, parse_fomc
from .rules import jobless_claims
from .store import day_start, fetch_due, prune, record_state, replace_source

log = logging.getLogger(__name__)

LEASE_NAME = "macro"
TICK_S = 24 * 3600.0
RETRY_S = 6 * 3600.0
FIRST_DELAY_S = 60.0
STOP_WAIT_S = 10.0
#: A document is not requested again this soon after a success / a failure (a little under the
#: delays above, so a pass that comes slightly early still counts).
FETCH_GAP = timedelta(hours=20)
FAILED_GAP = timedelta(hours=5)
#: Longest `Retry-After` honoured.
MAX_WAIT = timedelta(days=7)
#: Warn when the checked-in BLS table reaches less than this far ahead.
BLS_WARN_AHEAD = timedelta(days=45)

_FED = "https://www.federalreserve.gov"
#: Fetched sources: id -> (URL, parser).
FETCHED: dict[str, tuple[str, Callable[[bytes], list[MacroEvent]]]] = {
    "bea": (
        "https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics",
        parse_bea,
    ),
    "census": ("https://www.census.gov/economic-indicators/calendar-listview.html", parse_census),
    "fomc": (f"{_FED}/monetarypolicy/fomccalendars.htm", parse_fomc),
    "fed": (f"{_FED}/json/calendar.json", parse_fed),
}
#: Sources computed here: id -> events for a New York date.
LOCAL: dict[str, Callable[[date], list[MacroEvent]]] = {
    "bls": lambda _today: bls_events(),
    "claims": jobless_claims,
}
SOURCES: tuple[str, ...] = (*FETCHED, *LOCAL)
#: The API reports the two Federal Reserve documents, stored on their own, as one source.
PUBLIC_IDS: dict[str, str] = {"fomc": "fed"}


class MacroJob:
    def __init__(
        self,
        engine: Engine,
        settings: Settings,
        *,
        client: MacroClient | None = None,
        now: Callable[[], datetime] | None = None,
        lease: Lease | None = None,
        tick_s: float = TICK_S,
        retry_s: float = RETRY_S,
        first_delay_s: float = FIRST_DELAY_S,
    ) -> None:
        self._engine = engine
        self._settings = settings
        self._client = client or MacroClient()
        self._now = now or (lambda: datetime.now(UTC))
        self.lease = lease or Lease(engine, LEASE_NAME)
        self._tick_s = tick_s
        self._retry_s = retry_s
        self._first_delay_s = first_delay_s
        self._task: asyncio.Task[None] | None = None
        self._stopping = threading.Event()
        self._idle = threading.Event()
        self._idle.set()

    # -- lifecycle -----------------------------------------------------------

    def start(self) -> None:
        """Nothing runs, and nothing is requested, with `MACRO_CALENDAR` off."""
        if not self._settings.macro_calendar:
            return
        self._stopping.clear()
        self._task = asyncio.create_task(self._loop(), name="macro")

    async def stop(self) -> None:
        self._stopping.set()
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        if not self._idle.is_set():
            await asyncio.to_thread(self._idle.wait, STOP_WAIT_S)

    async def _loop(self) -> None:
        delay = self._first_delay_s
        while True:
            await asyncio.sleep(delay)
            delay = self._retry_s
            try:
                if await asyncio.to_thread(self.tick):
                    delay = self._tick_s
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("economic calendar refresh failed")

    # -- passes --------------------------------------------------------------

    def tick(self) -> bool:
        """One pass over every source; True when all of them were stored. False also when
        another worker holds the lease or a document was fetched too recently."""
        if not self._settings.macro_calendar or not self.lease.acquire(self._now()):
            return False
        self._idle.clear()
        ok = True
        try:
            if COVERED_UNTIL - self._now().astimezone(US_TZ).date() < BLS_WARN_AHEAD:
                log.warning(
                    "the BLS dates end on %s; update the app or services/macro/bls_schedule.py",
                    COVERED_UNTIL,
                )
            for source in SOURCES:
                if source in FETCHED and not fetch_due(self._engine, source, self._now()):
                    ok = False  # look again after `retry_s`, not a day from now
                    continue
                # Renewed before each source; stop when shutting down or the lease is gone.
                if self._stopping.is_set() or not self.lease.acquire(self._now()):
                    return False
                ok = self._refresh(source) and ok
            prune(self._engine, self._now())
        finally:
            try:
                self.lease.release()
            except Exception:
                log.exception("could not release the economic calendar lease")
            self._idle.set()
        return ok

    def _refresh(self, source: str) -> bool:
        error: str | None = None
        wait = timedelta(0)
        vanished: list[str] = []
        try:
            if source in FETCHED:
                url, parse = FETCHED[source]
                events = parse(self._client.get_bytes(url))
                vanished = replace_source(self._engine, source, events, self._now())
            else:
                today = self._now().astimezone(US_TZ).date()
                events = LOCAL[source](today)
                # A table that has run out is not a failed refresh (`coveredUntil` says so).
                if any(e.t >= day_start(today) for e in events):
                    vanished = replace_source(self._engine, source, events, self._now())
        except Exception as exc:
            expected = isinstance(exc, ProviderError | ValueError)
            log.warning(
                "economic calendar source %s failed: %s", source, exc, exc_info=not expected
            )
            error = str(exc)[:300] or type(exc).__name__
            if isinstance(exc, RateLimited):
                wait = min(MAX_WAIT, timedelta(seconds=exc.retry_after))
        if vanished:
            error = f"no upcoming {', '.join(vanished)} in the source; kept the stored dates"[:300]
            log.warning("economic calendar source %s: %s", source, error)
        next_at: datetime | None = None
        if source in FETCHED:
            next_at = self._now() + max(wait, FETCH_GAP if error is None else FAILED_GAP)
        record_state(
            self._engine, source, self._now(), error, stored=bool(vanished), next_at=next_at
        )
        return error is None
