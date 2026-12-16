"""The digest job (docs/digest.md): a peer of `ScreenerJob`, started and stopped with the app.

Two editions. `close` is built right after a `done` / `partial` screener run (the screener job
calls `on_snapshot`); `preopen` by a schedule loop at each user's time on trading days. Both loop
the users that enabled them, each in a session scoped to that user; one user's failure is logged
and does not stop the others. A unique (owner, edition, day) row makes every pass idempotent, and
the `job_leases` row `digest` keeps several workers from building at once.
"""

import asyncio
import contextlib
import logging
from collections.abc import Callable
from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from ... import models as m
from ...ai.config import AiRuntime
from ...notifications.dispatcher import Dispatcher
from ...ownership import engine_system_session, scope_to_owner
from ...settings import Settings
from ..holidays import is_trading_day
from ..screener.lease import Lease
from .build import BuiltDigest, build_digest
from .deliver import store_digest
from .gather import gather
from .prefs import SETTING_KEY, DigestPrefs, Edition, lenient_prefs
from .schedule import close_day, preopen_day, preopen_due
from .summary import CloudAllowed, summarize

log = logging.getLogger(__name__)

LEASE_NAME = "digest"
TICK_S = 30.0
#: A close digest is only sent for a session this recent (a manual run for an old date is not news).
MAX_CLOSE_AGE_DAYS = 3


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
            try:
                await asyncio.to_thread(self.preopen_tick)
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
        """The day a digest sent right now belongs to."""
        now = now or self._now()
        extra = self._settings.market_extra_holidays
        if edition == "close":
            return close_day(now, self.zone(), extra)
        return preopen_day(now, self.zone(), extra)

    # -- owners --------------------------------------------------------------

    def _owners(self, edition: Edition) -> list[tuple[str, DigestPrefs]]:
        """Enabled users (not disabled) who want `edition`, with their prefs."""
        out: list[tuple[str, DigestPrefs]] = []
        with engine_system_session(self._engine) as s:
            rows = s.execute(
                select(m.Setting.owner_id, m.Setting.value)
                .join(m.User, m.User.id == m.Setting.owner_id)
                .where(m.Setting.key == SETTING_KEY, m.User.disabled.is_(False))
                .order_by(m.Setting.owner_id)
            ).all()
        for owner_id, value in rows:
            if not isinstance(value, dict):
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
                text = summarize(
                    runtime,
                    self._settings,
                    owner_id,
                    built.body,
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

    # -- triggers ------------------------------------------------------------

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
