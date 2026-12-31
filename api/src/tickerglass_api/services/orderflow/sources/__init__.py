"""Stock Level 2 sources: the seam (connectors: `databento`, `ibkr`, `schwab`, `tradestation`).

A source is one object that streams full book snapshots, and optionally trades, for a symbol it
supports. It is registered in the app's `SourceRegistry` (`app.state.orderflow.sources`); after
changing the active source or who may see it, call `FlowHub.refresh_sources()`.

Who sees it: `shared` false means only `owner_id` (the admin who connected it), on the socket and
over REST alike."""

from abc import ABC, abstractmethod
from collections.abc import Sequence
from typing import Protocol

from ....accounts import CurrentUser
from ..types import BookSnapshot, FlowCapabilities, Trade


class SourceSink(Protocol):
    """What a running source writes to. Every call also counts as a sign of life: after 10 s
    without one the book is taken off screen."""

    def book(self, snapshot: BookSnapshot) -> None: ...

    def trades(self, trades: Sequence[Trade]) -> None:
        """Oldest first."""

    def heartbeat(self) -> None: ...


class FlowSource(ABC):
    id: str
    name: str
    capabilities: FlowCapabilities
    shared: bool = False
    owner_id: str | None = None

    @abstractmethod
    def supports(self, symbol: str) -> bool:
        """Whether the source serves this (upper-case, non-crypto) symbol."""

    @abstractmethod
    async def stream(self, symbol: str, sink: SourceSink) -> None:
        """Stream `symbol` until cancelled. Returning or raising counts as a lost connection:
        the hub drops the book and calls again after a backoff. Error texts are only logged by
        type, never shown."""

    def admit(self, user_id: str, symbol: str) -> str | None:
        """Whether `user_id` may start watching `symbol`: None, or a sentence saying why not.
        Keeps one user from spending the upstream's limits for everyone."""
        return None

    def problem(self, symbol: str) -> tuple[bool, str] | None:
        """Why `symbol` has no book, as (fatal, sentence), or None. The sentence is shown to
        the user: it is our own wording, never text the upstream sent. While there is a problem
        the book is off screen; a source removes it only when it is about to deliver a fresh
        book (or a fresh stream starts)."""
        return None

    def visible_to(self, who: CurrentUser) -> bool:
        if who.is_system:
            return False
        return self.shared or (self.owner_id is not None and who.id == self.owner_id)


class SourceRegistry:
    """The source in force (at most one)."""

    def __init__(self) -> None:
        self.active: FlowSource | None = None

    def for_symbol(self, symbol: str) -> FlowSource | None:
        source = self.active
        return source if source is not None and source.supports(symbol) else None
