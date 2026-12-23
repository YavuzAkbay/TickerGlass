"""The digest job (docs/digest.md): a peer of `ScreenerJob`, started and stopped with the app.

Two editions. `close` is built right after a `done` / `partial` screener run (the screener job
calls `on_snapshot`); `preopen` by a schedule loop at each user's time on trading days. Both loop
the users that enabled them, each in a session scoped to that user; one user's failure is logged
and does not stop the others. A unique (owner, edition, day) row makes every pass idempotent, and
the `job_leases` row `digest` keeps several workers from building at once. The loop also catches
up: a close pass cut short (the server stopped while it was building) is finished by `close_tick`.
"""

import asyncio
import contextlib
import logging
import threading
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from ... import models as m
from ...ai.config import AiRuntime
from ...notifications.dispatcher import Dispatcher
from ...ownership import engine_system_session, scope_to_owner
from ...settings import Settings
from ...userdata.schemas import aware
from ..holidays import is_trading_day, previous_trading_day
from ..screener.lease import Lease
from .build import BuiltDigest, build_digest
from .deliver import settled, store_digest
from .gather import gather, session_of
from .prefs import SETTING_KEY, DigestPrefs, Edition, lenient_prefs
from .render import render_facts
from .schedule import close_day, next_preopen, preopen_day, preopen_due
from .summary import CloudAllowed, summarize

log = logging.getLogger(__name__)

LEASE_NAME = "digest"
TICK_S = 30.0
#: A close digest is only sent for a session this recent (a manual run for an old date is not news).
MAX_CLOSE_AGE_DAYS = 3
#: The loop leaves a finished snapshot run alone this long: the screener job first evaluates its
#: alerts and stores breadth, then starts the close pass itself.
CATCH_UP_AFTER = timedelta(minutes=5)
#: Catch-up attempts per user and day, so a digest that keeps failing is not rebuilt for days.
MAX_CATCH_UPS = 3


@dataclass
class ManualSend:
    """A "send now" that waits for the AI summary in the background."""

    edition: Edition
    day: date
    started_at: datetime
    #: writing (the model is at work) | sent | failed
    state: str = "writing"
    #: Whether the summary made it into the sent digest.
    summary: bool = False


class DigestJob:
    def __init__(
        self,
        engine: Engine,
        settings: Settings,
        *,
        dispatcher: Callable[[], Dispatcher | None] = lambda: None,
        ai_runtime: Callable[[], AiRuntime | None] = lambda: None,
        cloud_allowed: CloudAllowed = lambda _owner, _limit: True,
        now: Callable[[], datetime] | None = None,
        lease: Lease | None = None,
        tick_s: float = TICK_S,
    ) -> None:
        self._engine = engine
        self._settings = settings
        self._dispatcher = dispatcher
        self._ai_runtime = ai_runtime
        self._cloud_allowed = cloud_allowed
        self._now = now or (lambda: datetime.now(UTC))
        self.lease = lease or Lease(engine, LEASE_NAME)
        self._tick_s = tick_s
        self._task: asyncio.Task[None] | None = None
        #: Newest background send per user; in memory, so a restart forgets it.
        self._manual: dict[str, ManualSend] = {}
        self._manual_lock = threading.Lock()
        #: One pass at a time in this process (the lease only tells processes apart).
        self._pass_lock = threading.Lock()
        self._catch_ups: dict[tuple[str, date], int] = {}

    # -- lifecycle -----------------------------------------------------------

    def start(self) -> None:
        self._task = asyncio.create_task(self._loop(), name="digest")

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is None:
            return
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task

    async def _loop(self) -> None:
        while True:
            for tick in (self.preopen_tick, self.close_tick):
                try:
                    await asyncio.to_thread(tick)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    log.exception("digest schedule pass failed")
            await asyncio.sleep(self._tick_s)

    # -- time ----------------------------------------------------------------

    def zone(self) -> ZoneInfo:
        try:
            return ZoneInfo(self._settings.screener_tz)
        except (ZoneInfoNotFoundError, ValueError):
            return ZoneInfo("UTC")

    def default_day(self, edition: Edition, now: datetime | None = None) -> date:
        """The day a digest sent right now belongs to. Between the close and the end of the
        nightly screener run that is still the previous session for the close edition: today has
        no data yet, and storing today's digest now would stop the scheduled one."""
        now = now or self._now()
        extra = self._settings.market_extra_holidays
        if edition == "close":
            day = close_day(now, self.zone(), extra)
            previous = previous_trading_day(day, extra=extra)
            return previous if self._last_snapshot_day() == previous else day
        return preopen_day(now, self.zone(), extra)

    def _last_snapshot_day(self) -> date | None:
        """The newest session a finished snapshot run covered."""
        with engine_system_session(self._engine) as s:
            return s.scalar(
                select(func.max(m.ScreenerRun.target_date)).where(
                    m.ScreenerRun.kind == "snapshot",
                    m.ScreenerRun.status.in_(("done", "partial")),
                )
            )

    def prices_updating(self, edition: Edition, day: date) -> tuple[int, int, int | None] | None:
        """(done, total, minutes left) while a snapshot run is replacing the prices this digest
        reads, else None. Each symbol keeps one snapshot, so in the middle of a run part of them
        are of the old session and part of the new one, and a digest of either has holes."""
        session_day = session_of(edition, day, self._settings.market_extra_holidays)
        with engine_system_session(self._engine) as s:
            run = s.scalar(
                select(m.ScreenerRun)
                .where(m.ScreenerRun.kind == "snapshot")
                .order_by(m.ScreenerRun.id.desc())
                .limit(1)
            )
            if run is None or run.status != "running":
                return None
            if run.target_date == session_day and self._last_snapshot_day() == session_day:
                return None  # a repeat of a finished run: the session is complete already
            left = None
            if run.done > 0:
                spent = (self._now() - aware(run.started_at)).total_seconds()
                left = max(1, round(spent / run.done * (run.total - run.done) / 60))
            return run.done, run.total, left

    def close_running(self) -> bool:
        """A snapshot run of the latest session is going on; the close digest follows it."""
        day = close_day(self._now(), self.zone(), self._settings.market_extra_holidays)
        return self.prices_updating("close", day) is not None

    # -- owners --------------------------------------------------------------

    def _owners(
        self, edition: Edition, *, unchanged_since: datetime | None = None
    ) -> list[tuple[str, DigestPrefs]]:
        """Enabled users (not disabled) who want `edition`, with their prefs; only those whose
        prefs were last saved before `unchanged_since` when given."""
        out: list[tuple[str, DigestPrefs]] = []
        with engine_system_session(self._engine) as s:
            rows = s.execute(
                select(m.Setting.owner_id, m.Setting.value, m.Setting.updated_at)
                .join(m.User, m.User.id == m.Setting.owner_id)
                .where(m.Setting.key == SETTING_KEY, m.User.disabled.is_(False))
                .order_by(m.Setting.owner_id)
            ).all()
        for owner_id, value, updated_at in rows:
            if not isinstance(value, dict):
                continue
            if unchanged_since is not None and aware(updated_at) > unchanged_since:
                continue
            prefs = lenient_prefs(value)
            if prefs.wants(edition):
                out.append((owner_id, prefs))
        return out

    # -- building ------------------------------------------------------------

    def compose(
        self,
        session: Session,
        prefs: DigestPrefs,
        edition: Edition,
        day: date,
        *,
        owner_id: str,
        now: datetime | None = None,
        ai: bool = True,
    ) -> tuple[BuiltDigest, int]:
        """Build one user's digest (their owner-scoped session); stores nothing. With the AI
        option on (and `ai`) and a backend available the summary is added on top."""
        now = now or self._now()
        data, cursor = gather(session, self._settings, prefs, edition, day, now, self.zone())
        built = build_digest(data, prefs.sections)
        if ai and prefs.ai and built.sections:
            runtime = self._ai_runtime()
            if runtime is not None:
                # The model may take minutes: hold no database transaction meanwhile.
                session.rollback()
                text = summarize(
                    runtime,
                    self._settings,
                    owner_id,
                    render_facts(built.content),
                    cloud_allowed=self._cloud_allowed,
                )
                if text:
                    data.summary = text
                    built = build_digest(data, prefs.sections)
        return built, cursor

    def send_one(
        self,
        owner_id: str,
        prefs: DigestPrefs,
        edition: Edition,
        day: date,
        *,
        replace: bool = False,
        partial: bool = False,
        now: datetime | None = None,
    ) -> m.Digest | None:
        """Build, store and queue one user's digest; None when it exists already."""
        now = now or self._now()
        # `expire_on_commit=False`: the caller reads the stored row after the session closes.
        with Session(self._engine, expire_on_commit=False) as session:
            scope_to_owner(session, owner_id)
            built, cursor = self.compose(session, prefs, edition, day, owner_id=owner_id, now=now)
            return store_digest(
                session,
                self._settings,
                self._dispatcher(),
                owner_id=owner_id,
                prefs=prefs,
                edition=edition,
                day=day,
                built=built,
                cursor=cursor,
                now=now,
                replace=replace,
                partial=partial,
            )

    def ai_ready(self, prefs: DigestPrefs) -> bool:
        """The user wants a summary and the server has a backend to write it."""
        runtime = self._ai_runtime() if prefs.ai else None
        return runtime is not None and runtime.backend is not None

    def manual_send(self, owner_id: str) -> ManualSend | None:
        with self._manual_lock:
            return self._manual.get(owner_id)

    def send_in_background(
        self, owner_id: str, prefs: DigestPrefs, edition: Edition, day: date
    ) -> ManualSend | None:
        """`send_one(replace=True)` on a thread of its own, since a model can outlast any web
        request; None when this user's previous one is still running."""
        entry = ManualSend(edition, day, self._now())
        with self._manual_lock:
            current = self._manual.get(owner_id)
            if current is not None and current.state == "writing":
                return None
            self._manual[owner_id] = entry

        def work() -> None:
            state = "failed"
            try:
                row = self.send_one(owner_id, prefs, edition, day, replace=True)
                if row is not None:
                    entry.summary = bool((row.content or {}).get("summary"))
                    state = "sent"
            except Exception:
                log.exception("%s digest failed for user %s", edition, owner_id)
            finally:
                entry.state = state

        threading.Thread(target=work, name="digest-send", daemon=True).start()
        return entry

    def run_edition(
        self,
        edition: Edition,
        day: date,
        *,
        only: set[str] | None = None,
        partial: bool = False,
    ) -> int:
        """Every user's `edition` digest of `day` that does not exist yet; returns how many
        were stored. One user failing is logged and skipped. The lease is renewed before each
        user (a pass over many users outlasts its TTL) and the pass ends when it is lost."""
        with self._pass_lock:
            return self._run_pass(edition, day, only=only, partial=partial)

    def _run_pass(
        self, edition: Edition, day: date, *, only: set[str] | None, partial: bool
    ) -> int:
        if not self.lease.acquire(self._now()):
            log.info("digest %s skipped: another worker holds the lease", edition)
            return 0
        sent = 0
        try:
            for owner_id, prefs in self._owners(edition):
                if only is not None and owner_id not in only:
                    continue
                if not self.lease.acquire(self._now()):
                    log.warning("digest %s stopped: lost the lease", edition)
                    break
                try:
                    if self._settled(owner_id, edition, day, partial=partial):
                        continue  # do not build (or ask the AI) for nothing
                    if self.send_one(owner_id, prefs, edition, day, partial=partial) is not None:
                        sent += 1
                except Exception:
                    log.exception("%s digest failed for user %s", edition, owner_id)
        finally:
            try:
                self.lease.release()
            except Exception:
                log.exception("could not release the digest lease")
        return sent

    def _settled(self, owner_id: str, edition: Edition, day: date, *, partial: bool) -> bool:
        with Session(self._engine) as session:
            scope_to_owner(session, owner_id)
            return settled(session, edition, day, partial=partial)

    # -- triggers ------------------------------------------------------------

    def next_preopen_at(self, at: str, owner_id: str) -> datetime:
        """When the pre-open digest set for `at` is sent next, UTC."""
        now, zone, extra = self._now(), self.zone(), self._settings.market_extra_holidays
        due = preopen_due(now, at, zone, extra)
        if due is not None and not self._settled(owner_id, "preopen", due, partial=False):
            return now
        return next_preopen(now, at, zone, extra)

    def close_tick(self, now: datetime | None = None) -> int:
        """Finish the close pass of the newest snapshot run when it never happened: `on_snapshot`
        is called once, so a server that stopped while building would lose the day's digest.
        Users who saved their preferences after the run are left out: switching the edition on
        must not send a digest of the past."""
        now = now or self._now()
        if not self._owners("close"):
            return 0
        with engine_system_session(self._engine) as s:
            snapshots = (
                select(m.ScreenerRun)
                .where(m.ScreenerRun.kind == "snapshot")
                .order_by(m.ScreenerRun.id.desc())
                .limit(1)
            )
            newest = s.scalar(snapshots)
            run = s.scalar(snapshots.where(m.ScreenerRun.status.in_(("done", "partial"))))
            if run is None or newest is None or run.finished_at is None:
                return 0
            if newest.target_date != run.target_date:
                return 0  # a later session is replacing the prices this digest reads
            target, finished = run.target_date, aware(run.finished_at)
            partial = run.status == "partial"
        age = (now.astimezone(self.zone()).date() - target).days
        if not 0 <= age <= MAX_CLOSE_AGE_DAYS or now - finished < CATCH_UP_AFTER:
            return 0
        missing: set[str] = set()
        for owner_id, _ in self._owners("close", unchanged_since=finished):
            if self._catch_ups.get((owner_id, target), 0) >= MAX_CATCH_UPS:
                continue
            if not self._settled(owner_id, "close", target, partial=partial):
                missing.add(owner_id)
        if not missing or self.lease.holder(now) not in (None, self.lease.owner):
            return 0
        self._catch_ups = {k: n for k, n in self._catch_ups.items() if k[1] == target}
        for owner_id in missing:
            key = (owner_id, target)
            self._catch_ups[key] = self._catch_ups.get(key, 0) + 1
        sent = self.run_edition("close", target, only=missing, partial=partial)
        if sent:
            log.info("digest: caught up on %d close digests for %s", sent, target)
        return sent

    def preopen_tick(self, now: datetime | None = None) -> int:
        """Send the pre-open digests that are due at `now`; cheap when none are."""
        now = now or self._now()
        extra = self._settings.market_extra_holidays
        zone = self.zone()
        if not is_trading_day(now.astimezone(zone).date(), extra=extra):
            return 0
        due: dict[date, set[str]] = {}
        for owner_id, prefs in self._owners("preopen"):
            day = preopen_due(now, prefs.preopen_time, zone, extra)
            if day is not None:
                due.setdefault(day, set()).add(owner_id)
        sent = 0
        for day, owners in due.items():
            sent += self.run_edition("preopen", day, only=owners)
        return sent

    async def on_snapshot(self, target: date, status: str) -> None:
        """Called by the screener job after a snapshot run: the close edition for `target`."""
        if status not in ("done", "partial"):
            return
        now = self._now()
        age = (now.astimezone(self.zone()).date() - target).days
        if age < 0 or age > MAX_CLOSE_AGE_DAYS:
            return
        try:
            sent = await asyncio.to_thread(
                self.run_edition, "close", target, partial=status == "partial"
            )
        except Exception:
            log.exception("close digests failed")
            return
        if sent:
            log.info("digest: %d close digests queued for %s", sent, target)
