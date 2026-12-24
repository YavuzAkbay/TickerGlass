"""Request limits of one agency (docs/statistics.md). A token bucket paces the process; the
day's count and any pause live in `official_sources`, so a restart neither resets the allowance
nor forgets a refusal, and several workers share them."""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from sqlalchemy import Engine, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ...models import OfficialSource
from ...providers.base import RateLimited
from ...providers.guard import UpstreamGuard
from .catalogue import Source

#: First pause after a 429 without `Retry-After`; doubles on each further one.
BACKOFF_FIRST = timedelta(minutes=15)
BACKOFF_MAX = timedelta(hours=24)
#: Pause after a 403: the agency does not want these requests, so do not press.
REFUSED_PAUSE = timedelta(hours=24)
#: Pause after a failed connection or a 5xx.
DOWN_PAUSE = timedelta(seconds=60)


def aware(dt: datetime) -> datetime:
    # SQLite drops tzinfo on round-trip.
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


class SourceGate:
    def __init__(
        self,
        engine: Callable[[], Engine],
        source: Source,
        now: Callable[[], datetime],
        guard: UpstreamGuard,
    ) -> None:
        self._engine = engine
        self._source = source
        self._now = now
        self._guard = guard

    def acquire(self) -> None:
        """Count one request, or raise `RateLimited` without sending anything. The count is
        committed before the request goes out: one lost to a crash still counts."""
        now = self._now()
        today = now.date()
        row = OfficialSource
        with Session(self._engine()) as s, s.begin():
            insert = pg_insert if s.get_bind().dialect.name == "postgresql" else sqlite_insert
            s.execute(
                insert(row)
                .values(source=self._source.id, day=today, used=0, refusals=0)
                .on_conflict_do_nothing()
            )
            state = s.get_one(row, self._source.id)
            if state.blocked_until is not None and aware(state.blocked_until) > now:
                left = (aware(state.blocked_until) - now).total_seconds()
                raise RateLimited(f"{self._source.name} is paused after a refusal", int(left) + 1)
        # Pacing first: a request refused here must not use up the day's allowance.
        self._guard.acquire()
        with Session(self._engine()) as s, s.begin():
            mine = row.source == self._source.id
            s.execute(update(row).where(mine, row.day != today).values(day=today, used=0))
            taken = s.execute(
                update(row)
                .where(mine, row.used < self._source.daily_cap)
                .values(used=row.used + 1)
                .returning(row.used)
            ).first()
        if taken is None:
            midnight = datetime.combine(today + timedelta(days=1), datetime.min.time(), UTC)
            raise RateLimited(
                f"today's request limit for {self._source.name} is used up",
                int((midnight - now).total_seconds()) + 1,
                daily=True,
            )

    def succeeded(self) -> None:
        self._save(blocked_until=None, refusals=0, last_success_at=self._now(), last_error=None)

    def failed(self, error: str) -> None:
        """An answer that could not be used; no pause for the other series."""
        self._save(last_error=error[:200])

    def rate_limited(self, retry_after: int | None) -> int:
        """After a 429: pause as long as the agency asks, else back off. Returns the seconds."""
        with Session(self._engine()) as s:
            state = s.get(OfficialSource, self._source.id)
            refusals = state.refusals if state is not None else 0
        pause = (
            timedelta(seconds=retry_after)
            if retry_after is not None
            else min(BACKOFF_MAX, BACKOFF_FIRST * 2 ** min(refusals, 10))
        )
        return self._pause(pause, "asked us to slow down", refusals + 1)

    def refused(self) -> int:
        return self._pause(REFUSED_PAUSE, "refused the request", None)

    def unavailable(self) -> int:
        return self._pause(DOWN_PAUSE, "could not be reached", None)

    def _pause(self, pause: timedelta, what: str, refusals: int | None) -> int:
        values: dict[str, object] = {
            "blocked_until": self._now() + pause,
            "last_error": f"{self._source.name} {what}",
        }
        if refusals is not None:
            values["refusals"] = refusals
        self._save(**values)
        return max(1, int(pause.total_seconds()))

    def _save(self, **values: object) -> None:
        with Session(self._engine()) as s, s.begin():
            s.execute(
                update(OfficialSource)
                .where(OfficialSource.source == self._source.id)
                .values(**values)
            )
