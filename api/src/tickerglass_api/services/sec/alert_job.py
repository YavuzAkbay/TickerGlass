"""The new-filing alert job (docs/sec.md): a peer of `DigestJob`, started and stopped with the app.

Every 10 minutes, and only while SEC is configured: the distinct CIKs of the active filing
alerts get their submissions refreshed (when older than 10 minutes), then each user's alerts
(an owner-scoped session per user) log one `filing` entry per new filing of their groups, oldest
first, at most 10 per alert per pass. A filing is new when it was accepted after the alert's
cursor (the filing date when SEC gave no time); the cursor moves to the newest one fired.
The alert remembers what it announced inside the look-back window, so clearing the log repeats
nothing; `fire_id` covers a crash in between. The `job_leases` row `sec-filings` keeps several
workers from running at once, and one user's failure is logged without stopping the others.
"""

import asyncio
import contextlib
import hashlib
import logging
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta

from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from ... import models as m
from ...live import LiveHub
from ...notifications.dispatcher import Dispatcher
from ...notifications.outbox import record_log_entry
from ...ownership import engine_system_session, owned_get, scope_to_owner
from ...settings import Settings
from ...userdata import alerts as al
from ..screener.lease import Lease
from .base import filing_index_url, utc
from .client import backing_off
from .config import resolve_identity
from .filings import FilingsService, items_list
from .submissions import filing_group

log = logging.getLogger(__name__)

LEASE_NAME = "sec-filings"
TICK_S = 600.0
#: Failures in a row that end the refresh of a pass.
MAX_CONSECUTIVE_FAILURES = 5
#: A CIK's submissions are fetched again when older than this.
REFRESH_AFTER = timedelta(minutes=10)
MAX_PER_ALERT = 10
#: Distinct issuers refreshed per pass (the least recently checked first); the rest wait.
MAX_CIKS_PER_PASS = 500
#: How far behind the cursor a filing may still be accepted (late arrivals, equal stamps).
LOOKBACK = timedelta(days=1)
#: `alert_log.fire_id` is `String(36)`.
_FIRE_PREFIX = "filing:"
FIRE_ID_MAX = 36


def fire_id(alert_id: str, accession: str) -> str:
    """`filing:` + 29 hex digits of a hash of the alert and the accession."""
    digest = hashlib.sha1(f"{alert_id}:{accession}".encode(), usedforsecurity=False).hexdigest()
    return _FIRE_PREFIX + digest[: FIRE_ID_MAX - len(_FIRE_PREFIX)]


def _stamp(row: m.SecFiling) -> datetime:
    """When a filing counts as arrived: its acceptance time, else the end of its filing day."""
    if row.accepted_at is not None:
        return utc(row.accepted_at)
    return datetime.combine(row.filed, time(23, 59, 59), tzinfo=UTC)


def _message(symbol: str, row: m.SecFiling) -> str:
    items = items_list(row.items)
    if items:
        detail = "Items " + ", ".join(items)
    else:
        detail = row.description or ""
        if detail.strip().upper() == row.form.upper():
            detail = ""
    return f"{symbol} filed {row.form}" + (f" · {detail}" if detail else "")


def _day_ts(day: date) -> int:
    return int(datetime.combine(day, time.min, tzinfo=UTC).timestamp())


class FilingAlertJob:
    def __init__(
        self,
        engine: Engine,
        settings: Settings,
        *,
        filings: Callable[[], FilingsService],
        hub: Callable[[], LiveHub],
        dispatcher: Callable[[], Dispatcher],
        now: Callable[[], datetime] | None = None,
        lease: Lease | None = None,
        tick_s: float = TICK_S,
    ) -> None:
        self._engine = engine
        self._settings = settings
        self._filings = filings
        self._hub = hub
        self._dispatcher = dispatcher
        self._now = now or (lambda: datetime.now(UTC))
        self.lease = lease or Lease(engine, LEASE_NAME)
        self._tick_s = tick_s
        self._task: asyncio.Task[None] | None = None

    # -- lifecycle -----------------------------------------------------------

    def start(self) -> None:
        self._task = asyncio.create_task(self._loop(), name="sec-filings")

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is None:
            return
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task

    async def _loop(self) -> None:
        # The first pass waits a tick: a restart does not call SEC at once.
        while True:
            await asyncio.sleep(self._tick_s)
            try:
                await asyncio.to_thread(self.tick)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("filing alert pass failed")

    # -- one pass ------------------------------------------------------------

    def tick(self) -> int:
        """One pass; returns the number of alerts fired. Idle (no lease, no SEC calls) while
        SEC is not configured or no alert is active."""
        if resolve_identity(self._engine, self._settings).user_agent is None:
            return 0
        with engine_system_session(self._engine) as system:
            rows = system.execute(
                select(m.FilingAlert.owner_id, m.FilingAlert.id, m.FilingAlert.cik)
                .join(m.User, m.User.id == m.FilingAlert.owner_id)
                .where(m.FilingAlert.active.is_(True), m.User.disabled.is_(False))
                .order_by(m.FilingAlert.owner_id, m.FilingAlert.created_at, m.FilingAlert.id)
            ).all()
        if not rows:
            return 0
        if not self.lease.acquire(self._now()):
            log.info("filing alerts skipped: another worker holds the lease")
            return 0
        fired = 0
        try:
            self._refresh(self._due_ciks({cik for _, _, cik in rows}))
            by_owner: dict[str, list[str]] = {}
            for owner_id, alert_id, _ in rows:
                by_owner.setdefault(owner_id, []).append(alert_id)
            for owner_id, alert_ids in by_owner.items():
                if not self.lease.acquire(self._now()):
                    log.warning("filing alerts stopped: lost the lease")
                    break
                try:
                    fired += self._fire_owner(owner_id, alert_ids)
                except Exception:
                    log.exception("filing alerts failed for user %s", owner_id)
        finally:
            try:
                self.lease.release()
            except Exception:
                log.exception("could not release the filing alert lease")
        return fired

    def _due_ciks(self, ciks: set[int]) -> list[int]:
        """At most `MAX_CIKS_PER_PASS` issuers, the least recently checked first."""
        with Session(self._engine) as session:
            checked = dict(
                session.execute(
                    select(m.SecFetchState.cik, m.SecFetchState.filings_checked_at).where(
                        m.SecFetchState.cik.in_(ciks)
                    )
                ).all()
            )
        never = datetime.min.replace(tzinfo=UTC)
        known = {c: (utc(v) if (v := checked.get(c)) is not None else never) for c in ciks}
        return sorted(ciks, key=lambda c: (known[c], c))[:MAX_CIKS_PER_PASS]

    def _refresh(self, ciks: list[int]) -> None:
        service = self._filings()
        streak = 0
        for cik in ciks:
            if not self.lease.acquire(self._now()):
                return
            try:
                service.refresh(cik, max_age=REFRESH_AFTER)
                streak = 0
            except Exception as exc:
                # The stored rows are still evaluated; SEC being down is not an error here.
                log.info("filing refresh of CIK %s failed: %s", cik, exc)
                streak += 1
                if backing_off() or streak >= MAX_CONSECUTIVE_FAILURES:
                    # SEC pushes back or is down: the rest waits for the next pass.
                    return

    def _fire_owner(self, owner_id: str, alert_ids: list[str]) -> int:
        fired = 0
        with Session(self._engine) as session:
            scope_to_owner(session, owner_id)
            for alert_id in alert_ids:
                try:
                    fired += self._fire_alert(session, alert_id)
                except Exception:
                    session.rollback()
                    log.exception("filing alert %s failed", alert_id)
        return fired

    def _fire_alert(self, session: Session, alert_id: str) -> int:
        alert = owned_get(session, m.FilingAlert, alert_id, populate_existing=True)
        if alert is None or not alert.active:
            return 0
        since, cursor = utc(alert.since), utc(alert.cursor)
        groups = set(alert.groups)
        first_day = max(since.date(), (cursor - 2 * LOOKBACK).date())
        candidates = [
            (_stamp(f), f)
            for f in session.scalars(
                select(m.SecFiling).where(
                    m.SecFiling.cik == alert.cik, m.SecFiling.filed >= first_day
                )
            )
            if filing_group(f.form) in groups
        ]
        recent = [(t, f) for t, f in candidates if t > since and t >= cursor - LOOKBACK]
        announced = alert.announced
        if announced is None:
            # First pass after the upgrade: everything up to the cursor counts as announced.
            announced = {f.accession: t.isoformat() for t, f in recent if t <= cursor}
            alert.announced = announced
            session.commit()
        new = sorted(
            ((t, f) for t, f in recent if f.accession not in announced),
            key=lambda c: (c[0], c[1].accession),
        )
        if not new:
            return 0
        try:
            notify = al.AlertNotify.model_validate(alert.notify)
        except ValueError:
            notify = al.AlertNotify()
        owner_id, symbol, cik, name = (
            alert.owner_id,
            alert.symbol,
            alert.cik,
            f"{alert.symbol} filings",
        )
        fired = 0
        for stamp, f in new:
            if fired >= MAX_PER_ALERT:
                break
            recorded = record_log_entry(
                session,
                self._settings,
                self._hub(),
                self._dispatcher(),
                owner_id=owner_id,
                fire_id=fire_id(alert_id, f.accession),
                name=name,
                symbol=symbol,
                interval="1d",
                kind="filing",
                bar_time=_day_ts(f.filed),
                message=_message(symbol, f),
                values={
                    "form": f.form,
                    "group": filing_group(f.form),
                    "accession": f.accession,
                    "url": filing_index_url(cik, f.accession),
                    "items": items_list(f.items),
                },
                notify=notify,
                fired_at=self._now(),
            )
            fired += 1 if recorded.created else 0
            # Moves on per filing: a crash in the middle repeats nothing (fire ids as well).
            alert = owned_get(session, m.FilingAlert, alert_id, populate_existing=True)
            if alert is None:
                return fired
            newest = max(stamp, utc(alert.cursor))
            alert.cursor = newest
            kept = {**(alert.announced or {}), f.accession: stamp.isoformat()}
            alert.announced = {
                a: t for a, t in kept.items() if datetime.fromisoformat(t) >= newest - LOOKBACK
            }
            session.commit()
        return fired
