"""Digest preferences: one JSON value under the per-user settings key `digest`.

The generic settings routes can write that key too, so reading is lenient (`load_prefs` falls
back to the defaults for anything that does not validate); `PUT /digest/prefs` is strict.
"""

import logging
import re
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, ValidationError
from sqlalchemy.orm import Session

from ... import models as m
from ...notifications import CHANNELS
from ...ownership import owned_get
from ...userdata.schemas import ApiModel, now

log = logging.getLogger(__name__)
SETTING_KEY = "digest"
Edition = Literal["close", "preopen"]
EDITIONS: tuple[Edition, ...] = ("close", "preopen")
DEFAULT_PREOPEN_TIME = "08:30"
MAX_LISTS = 100
_TIME = re.compile(r"([01]\d|2[0-3]):[0-5]\d")


def _time(value: str) -> str:
    if not _TIME.fullmatch(value):
        raise ValueError("time must be HH:MM (24 hours)")
    return value


def _preopen_time(value: str) -> str:
    _time(value)
    if int(value[:2]) >= 12:
        raise ValueError("the pre-open time must be before 12:00")
    return value


def _channels(value: list[str]) -> list[str]:
    bad = [c for c in value if c not in CHANNELS]
    if bad:
        raise ValueError(f"unknown channel: {bad[0]}")
    return list(dict.fromkeys(value))


class Sections(ApiModel):
    market: bool = True
    movers: bool = True
    highs: bool = True
    earnings: bool = True
    alerts: bool = True
    #: Economic releases of medium and high impact (public data).
    macro: bool = True
    #: Off by default: instance channels are shared, and holdings are private.
    holdings: bool = False


class DigestPrefs(ApiModel):
    close: bool = False
    preopen: bool = False
    #: Local time (`screener_tz`) of the pre-open edition.
    preopen_time: Annotated[str, AfterValidator(_preopen_time)] = DEFAULT_PREOPEN_TIME
    #: Instance channels (`notifications.CHANNELS`); only configured ones deliver.
    channels: Annotated[list[str], AfterValidator(_channels)] = Field(default_factory=list)
    #: The user's own webhook; checked against the SSRF guard on save and again on send.
    webhook_url: Annotated[str | None, Field(max_length=500)] = None
    #: Watchlist ids that feed the digest; empty = every list.
    lists: list[Annotated[str, Field(max_length=36)]] = Field(
        default_factory=list, max_length=MAX_LISTS
    )
    sections: Sections = Field(default_factory=Sections)
    ai: bool = False

    def wants(self, edition: Edition) -> bool:
        return self.close if edition == "close" else self.preopen


def lenient_prefs(value: dict[str, object]) -> DigestPrefs:
    """Prefs from a stored value. Each invalid field (a late pre-open time, an unknown channel,
    a stray key) falls back to its default on its own, with a warning; the rest is kept."""
    data = dict(value)
    for _ in range(len(data) + 1):
        try:
            return DigestPrefs.model_validate(data)
        except ValidationError as exc:
            bad = {str(e["loc"][0]) for e in exc.errors() if e["loc"]}
            if not bad & data.keys():
                break
            log.warning("digest prefs: ignoring invalid %s", ", ".join(sorted(bad & data.keys())))
            for key in bad:
                data.pop(key, None)
    return DigestPrefs()


def load_prefs(session: Session) -> DigestPrefs:
    """The (owner-scoped) session's prefs; defaults when unset, invalid fields defaulted."""
    row = owned_get(session, m.Setting, SETTING_KEY)
    if row is None or not isinstance(row.value, dict):
        return DigestPrefs()
    return lenient_prefs(row.value)


def save_prefs(session: Session, prefs: DigestPrefs) -> None:
    value = prefs.model_dump(by_alias=True)
    row = owned_get(session, m.Setting, SETTING_KEY)
    if row is None:
        session.add(m.Setting(key=SETTING_KEY, value=value, updated_at=now()))
    else:
        row.value, row.updated_at = value, now()
