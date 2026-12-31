"""What an exchange adapter is. A `Venue` is stateless (names, markets, REST); a `Feed` is the
parser state of one WebSocket connection for one pair, and dies with it."""

import json
from abc import ABC, abstractmethod
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, ClassVar

from ....providers.http import JsonHttp, Send
from ..book import Book
from ..types import Level, Trade


class Resync(Exception):
    """The connection's data can no longer be trusted (gap, bad checksum, venue error): drop
    the book and connect again."""


class Unavailable(Exception):
    """The venue refuses this pair; the message is a plain sentence."""


@dataclass(frozen=True)
class Pair:
    base: str
    quote: str
    #: The id the venue's endpoints take.
    id: str

    @property
    def symbol(self) -> str:
        return f"{self.base}-{self.quote}"

    @property
    def label(self) -> str:
        return f"{self.base}/{self.quote}"


@dataclass(frozen=True)
class Recent:
    """Trades from REST: all of them between `lo_ms` and `hi_ms` (inclusive), oldest first."""

    trades: list[Trade] = field(default_factory=list)
    lo_ms: int = 0
    hi_ms: int = 0


def recent_from(trades: list[Trade], now_ms: int) -> Recent:
    """A newest-first paging result: complete from the oldest trade's time on."""
    if not trades:
        return Recent()
    unique = {(t.id or str(i)): t for i, t in enumerate(trades)}
    out = sorted(unique.values(), key=lambda t: t.time_ms)
    # More trades may share the oldest millisecond than the page held.
    return Recent(out, out[0].time_ms + 1, now_ms)


class Feed(ABC):
    def __init__(self, pair: Pair) -> None:
        self.pair = pair
        self.book = Book()
        #: The book holds a complete snapshot plus every change since.
        self.ready = False

    @abstractmethod
    def subscribe_frames(self) -> list[Any]: ...

    @abstractmethod
    def handle(self, message: Any) -> list[Trade]:
        """Apply a decoded frame; returns its trades (oldest first). Raises `Resync` or
        `Unavailable`."""

    def wants_snapshot(self) -> bool:
        """A REST snapshot is needed now (Binance)."""
        return False

    def apply_snapshot(self, snapshot: Any) -> bool:
        """False when it is too old and another one is needed."""
        return True


class Venue(ABC):
    id: ClassVar[str]
    name: ClassVar[str]
    url: ClassVar[str]
    rest_url: ClassVar[str]
    #: App-level keep-alive, sent every `ping_s` so a quiet pair still answers within 10 s.
    ping_frame: ClassVar[Any] = None
    ping_s: ClassVar[float] = 5.0
    max_frame_bytes: ClassVar[int | None] = None

    def __init__(self, send: Send | None = None) -> None:
        self.http = JsonHttp(self.rest_url, send=send, timeout_s=10, provider=self.id)

    def decode(self, raw: str | bytes) -> Any:
        return json.loads(raw)

    @abstractmethod
    def load_markets(self) -> dict[tuple[str, str], str]:
        """(base, quote) -> id of every spot pair. Blocking."""

    @abstractmethod
    def feed(self, pair: Pair) -> Feed: ...

    @abstractmethod
    def recent_trades(self, pair: Pair, since_ms: int, now_ms: int) -> Recent:
        """The latest trades back to `since_ms`, as far as the page limit reaches. Blocking."""

    def depth_snapshot(self, pair: Pair) -> Any:
        """Blocking; only venues whose feed `wants_snapshot`."""
        raise NotImplementedError


def levels(rows: Any) -> list[Level]:
    """`[[price, size, ...], ...]` of numbers or numeric strings."""
    return [(float(r[0]), float(r[1])) for r in rows]


def rows_of(body: Any, what: str) -> list[Any]:
    if not isinstance(body, list):
        raise ValueError(f"unexpected {what} payload")
    return body


def mapping(value: Any) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}
