"""A small in-memory sliding-window request limiter, shared by the Ask AI cloud limit
(`routes/ai.py`) and the MCP endpoint (`mcp/gate.py`). Per process, thread-safe, no
dependencies; a restart clears it."""

import threading
import time
from collections import deque
from collections.abc import Hashable

WINDOW_S = 60.0


class SlidingWindowLimiter:
    """At most `limit` hits per key within the last `WINDOW_S` seconds (`limit <= 0`: no limit).

    Keys that go quiet are dropped when the table has doubled since the last sweep, so a
    stream of one-off keys cannot grow it without bound."""

    PRUNE_ABOVE = 10_000

    def __init__(self) -> None:
        self._calls: dict[Hashable, deque[float]] = {}
        self._lock = threading.Lock()
        self._prune_above = self.PRUNE_ABOVE

    def retry_after(self, key: Hashable, limit: int) -> float:
        """Count one hit for `key`. 0.0: allowed (and counted); else the seconds until the
        oldest hit leaves the window (a refused hit is not counted)."""
        if limit <= 0:
            return 0.0
        now = time.monotonic()
        with self._lock:
            q = self._calls.setdefault(key, deque())
            while q and now - q[0] > WINDOW_S:
                q.popleft()
            if len(q) >= limit:
                return max(WINDOW_S - (now - q[0]), 0.001)
            q.append(now)
            self._prune(now)
            return 0.0

    def allowed(self, key: Hashable, limit: int) -> bool:
        return self.retry_after(key, limit) == 0.0

    def _prune(self, now: float) -> None:
        """Called with the lock held."""
        if len(self._calls) <= self._prune_above:
            return
        self._calls = {k: q for k, q in self._calls.items() if q and now - q[-1] <= WINDOW_S}
        self._prune_above = max(self.PRUNE_ABOVE, 2 * len(self._calls))
