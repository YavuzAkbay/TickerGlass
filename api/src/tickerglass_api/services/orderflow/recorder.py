"""Trades summed into minutes: buy and sell volume, and both by price. Raw trades are not kept.

Minutes live in memory (the last day) and are queued for the store; a minute is `complete`
only when its feed ran without a break from its start to its end."""

import struct
import zlib
from collections import deque
from collections.abc import Iterable
from dataclasses import dataclass, field, replace

from .session import Session
from .types import Trade, bucket, nice_step

MINUTE_MS = 60_000
#: A minute stays open this long after its end for late trades.
CLOSE_GRACE_MS = 2_000
#: Minutes kept in memory: a day per feed, and a ceiling over all.
MEMORY_MINUTES = 1440
MEMORY_TOTAL = 30_000
MAX_PENDING = 20_000
_LEVEL = struct.Struct("<qdd")

Key = tuple[str, str, str]  # source, symbol (the venue's pair, or the ticker), venue


@dataclass
class Minute:
    minute: int  # unix seconds of its start
    buy: float = 0.0
    sell: float = 0.0
    trades: int = 0
    step: float = 0.0
    #: group index -> [buy, sell]
    levels: dict[int, list[float]] = field(default_factory=dict)
    #: USD value of the venue's quote when it was recorded.
    rate: float | None = None
    complete: bool = False

    def add(self, trade: Trade) -> None:
        if not self.step:
            self.step = nice_step(trade.price * 2e-5)
        row = self.levels.setdefault(bucket(trade.price, self.step), [0.0, 0.0])
        if trade.side > 0:
            self.buy += trade.size
            row[0] += trade.size
        else:
            self.sell += trade.size
            row[1] += trade.size
        self.trades += 1

    def copy(self) -> "Minute":
        return replace(self, levels={k: list(v) for k, v in self.levels.items()})


def better(new: Minute, old: Minute) -> bool:
    """Whether `new` should replace `old`: a complete minute beats a partial one, else the one
    that saw more."""
    if new.complete != old.complete:
        return new.complete
    return new.buy + new.sell >= old.buy + old.sell


def pack_levels(levels: dict[int, list[float]]) -> bytes:
    if not levels:
        return b""
    raw = b"".join(_LEVEL.pack(i, buy, sell) for i, (buy, sell) in sorted(levels.items()))
    return zlib.compress(raw, 6)


def unpack_levels(blob: bytes) -> dict[int, list[float]]:
    if not blob:
        return {}
    return {i: [buy, sell] for i, buy, sell in _LEVEL.iter_unpack(zlib.decompress(blob))}


@dataclass
class _Open:
    data: Minute
    session: Session
    generation: int
    from_start: bool


class Recorder:
    def __init__(self) -> None:
        self.open: dict[tuple[Key, int], _Open] = {}
        self.done: dict[Key, dict[int, Minute]] = {}
        self.pending: deque[tuple[Key, Minute]] = deque(maxlen=MAX_PENDING)
        self._total = 0

    def _open_minute(self, session: Session, start_ms: int) -> _Open:
        key = (session.key, start_ms)
        found = self.open.get(key)
        if found is None:
            since = session.since_ms
            # A feed closed and opened again within the minute carries on with its trades.
            prior = self.done.get(session.key, {}).get(start_ms // 1000)
            found = self.open[key] = _Open(
                Minute(start_ms // 1000) if prior is None else prior.copy(),
                session,
                session.generation,
                prior is None and since is not None and since <= start_ms,
            )
        return found

    def add(self, session: Session, trade: Trade, rate: float | None, now_ms: int) -> None:
        since = session.since_ms
        if since is None or trade.time_ms < since - 2000:
            return  # history replayed on connect
        start = trade.time_ms // MINUTE_MS * MINUTE_MS
        if start + MINUTE_MS + CLOSE_GRACE_MS <= now_ms or start > now_ms + MINUTE_MS:
            return
        minute = self._open_minute(session, start).data
        minute.add(trade)
        if rate is not None:
            minute.rate = rate

    def tick(self, sessions: list[Session], rates: dict[str, float | None], now_ms: int) -> None:
        """Open the running minute of every connected feed (a quiet minute is still a covered
        one) and close the finished ones."""
        start = now_ms // MINUTE_MS * MINUTE_MS
        for session in sessions:
            if session.has_trades and session.connected() and session.since_ms is not None:
                minute = self._open_minute(session, start).data
                if minute.rate is None:
                    minute.rate = rates.get(session.quote, 1.0)
        for key, item in list(self.open.items()):
            if key[1] + MINUTE_MS + CLOSE_GRACE_MS <= now_ms:
                del self.open[key]
                session = item.session
                item.data.complete = (
                    item.from_start
                    and session.generation == item.generation
                    and session.connected()
                )
                self.put(session.key, item.data)

    def detach(self, session: Session) -> None:
        """The feed is closing: what it saw of the open minutes is kept as partial."""
        for key, item in list(self.open.items()):
            if item.session is session:
                del self.open[key]
                if item.data.trades:
                    self.put(session.key, item.data)

    def put(self, key: Key, minute: Minute) -> None:
        """A finished minute."""
        self.put_many(key, (minute,))

    def put_many(self, key: Key, minutes: Iterable[Minute]) -> None:
        """Finished minutes of one feed (also rebuilt from REST trades)."""
        held = self.done.setdefault(key, {})
        for minute in minutes:
            old = held.get(minute.minute)
            if old is not None and not better(minute, old):
                continue
            if old is None:
                self._total += 1
            held[minute.minute] = minute
            self.pending.append((key, minute))
        self._drop(held, len(held) - MEMORY_MINUTES)
        while self._total > MEMORY_TOTAL:
            biggest = max(self.done.values(), key=len)
            self._drop(biggest, min(len(biggest), self._total - MEMORY_TOTAL))

    def _drop(self, held: dict[int, Minute], count: int) -> None:
        """Forget the `count` oldest of `held`."""
        if count <= 0:
            return
        for second in sorted(held)[:count]:
            del held[second]
        self._total -= count

    def forget(self, source: str) -> None:
        """Drop everything held of one source, unsaved minutes included."""
        for key in [k for k in self.done if k[0] == source]:
            self._total -= len(self.done.pop(key))
        for open_key in [k for k in self.open if k[0][0] == source]:
            del self.open[open_key]
        kept = [item for item in self.pending if item[0][0] != source]
        self.pending.clear()
        self.pending.extend(kept)

    def drain(self) -> list[tuple[Key, Minute]]:
        out = list(self.pending)
        self.pending.clear()
        return out

    def minutes(self, key: Key, start: int, end: int) -> dict[int, Minute]:
        """Copies of the minutes held for `key` with start in [start, end), open ones included
        (complete so far when their feed ran since their start)."""
        held = self.done.get(key, {})
        if end - start == 60:
            out = {start: held[start]} if start in held else {}
        else:
            out = {m: v for m, v in held.items() if start <= m < end}
        for (k, start_ms), item in self.open.items():
            second = start_ms // 1000
            if k == key and start <= second < end:
                minute = item.data.copy()
                minute.complete = (
                    item.from_start
                    and item.session.generation == item.generation
                    and item.session.connected()
                )
                if second not in out or better(minute, out[second]):
                    out[second] = minute
        return out

    def oldest_with_levels(self, key: Key) -> int | None:
        found = [m for m, v in self.done.get(key, {}).items() if v.levels]
        found += [s // 1000 for (k, s), o in self.open.items() if k == key and o.data.levels]
        return min(found, default=None)

    def clear(self) -> None:
        self.done.clear()
        self.pending.clear()
        self.open.clear()
        self._total = 0
