"""Order flow settings (Settings in the app), stored in `app_meta` (never exported)."""

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Engine
from sqlalchemy.orm import Session

from ...models import AppMeta
from .venues import VENUE_IDS

CONFIG_KEY = "orderflow_config"
DEFAULT_MAX_BYTES = 500 * 1024 * 1024
MAX_RECORD = 5


@dataclass(frozen=True)
class FlowConfig:
    #: Venue ids switched off.
    off: frozenset[str] = frozenset()
    #: Storage limit; 0 saves nothing.
    max_bytes: int = DEFAULT_MAX_BYTES
    keep_days: int | None = None
    #: Crypto pairs recorded around the clock.
    record: tuple[str, ...] = ()

    def enabled(self, venue: str) -> bool:
        return venue not in self.off


def _int(value: Any, minimum: int) -> int | None:
    ok = isinstance(value, int) and not isinstance(value, bool) and value >= minimum
    return value if ok else None


def parse_config(value: Any) -> FlowConfig:
    """Malformed stored values are ignored."""
    stored = value if isinstance(value, dict) else {}
    venues = stored.get("venues")
    off = frozenset(v for v in VENUE_IDS if isinstance(venues, dict) and venues.get(v) is False)
    max_bytes = _int(stored.get("maxBytes"), 0)
    record = stored.get("record")
    return FlowConfig(
        off=off,
        max_bytes=DEFAULT_MAX_BYTES if max_bytes is None else max_bytes,
        keep_days=_int(stored.get("keepDays"), 1),
        record=tuple(s for s in record if isinstance(s, str))[:MAX_RECORD]
        if isinstance(record, list)
        else (),
    )


def load_config(engine: Engine) -> FlowConfig:
    with Session(engine) as session:
        row = session.get(AppMeta, CONFIG_KEY)
        return parse_config(None if row is None else row.value)


def save_config(engine: Engine, changes: dict[str, Any]) -> FlowConfig:
    """Merge `changes` (stored keys: venues, maxBytes, keepDays, record) and return the result."""
    with Session(engine) as session, session.begin():
        row = session.get(AppMeta, CONFIG_KEY)
        old = row.value if row is not None and isinstance(row.value, dict) else {}
        value = {**old, **changes}
        if "venues" in changes:
            value["venues"] = {**(old.get("venues") or {}), **changes["venues"]}
        now = datetime.now(UTC)
        if row is None:
            session.add(AppMeta(key=CONFIG_KEY, value=value, updated_at=now))
        else:
            row.value = value
            row.updated_at = now
    return parse_config(value)
