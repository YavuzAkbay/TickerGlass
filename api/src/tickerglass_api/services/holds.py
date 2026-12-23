"""Upstream back-offs that outlive the process.

When a service refuses this address (429, 403, a ban), the time until which nothing may be sent is
kept in `app_meta` as `hold:<name>`. A restart (the desktop app restarts often) or another worker
then keeps waiting instead of calling a service that is already refusing us, which is what turns
a short block into a long one. Reading or writing never fails the caller.
"""

import logging
import time
from collections.abc import Callable
from datetime import UTC, datetime

from sqlalchemy import Engine
from sqlalchemy.orm import Session

from ..models import AppMeta

log = logging.getLogger(__name__)

#: No hold is longer, whatever the upstream (or a damaged row) says.
MAX_HOLD_S = 24 * 3600.0


class UpstreamHold:
    def __init__(self, engine: Engine, name: str, clock: Callable[[], float] = time.time) -> None:
        self._engine = engine
        self._key = f"hold:{name}"[:64]
        self._clock = clock

    def left(self) -> float:
        """Seconds the stored hold still lasts; 0 without one."""
        try:
            with Session(self._engine) as session:
                row = session.get(AppMeta, self._key)
                until = row.value if row is not None else None
        except Exception:
            log.warning("could not read the back-off %s", self._key, exc_info=True)
            return 0.0
        if isinstance(until, bool) or not isinstance(until, int | float):
            return 0.0
        return min(MAX_HOLD_S, max(0.0, until - self._clock()))

    def extend(self, seconds: float) -> None:
        """Hold for `seconds` from now; a longer stored hold stays."""
        now = self._clock()
        until = now + min(MAX_HOLD_S, seconds)
        at = datetime.fromtimestamp(now, UTC)
        try:
            with Session(self._engine) as session, session.begin():
                row = session.get(AppMeta, self._key)
                if row is None:
                    session.add(AppMeta(key=self._key, value=until, updated_at=at))
                elif not isinstance(row.value, int | float) or row.value < until:
                    row.value = until
                    row.updated_at = at
        except Exception:
            log.warning("could not store the back-off %s", self._key, exc_info=True)
