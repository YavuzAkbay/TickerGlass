"""What the module of an agency provides: which requests to send, and how to read the answers."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from typing import Protocol

from .catalogue import Series

#: Symbol -> (unix seconds of the period's first day, value), ascending.
Values = dict[str, list[tuple[int, float]]]


class UnexpectedAnswer(ValueError):
    """The answer is not the documented shape, or not the series asked for."""


@dataclass(frozen=True)
class Request:
    url: str
    #: JSON to post; None for a plain GET.
    body: bytes | None = None


@dataclass(frozen=True)
class Plan:
    requests: tuple[Request, ...]
    #: The answers start here (unix seconds): older stored values stay. None: full history.
    since: int | None = None


@dataclass(frozen=True)
class Answer:
    #: None when the agency says that nothing changed.
    body: bytes | None
    #: What to send next time to ask only for something newer; empty when the agency sent none.
    validator: str = ""


class Agency(Protocol):
    def plan(self, batch: Sequence[Series], today: date, first: bool) -> Plan:
        """The requests for `batch`; `first` when some of it was never downloaded."""
        ...

    def read(self, body: bytes, batch: Sequence[Series]) -> Values:
        """The values in one answer. Periods without one are left out, never filled in."""
        ...
