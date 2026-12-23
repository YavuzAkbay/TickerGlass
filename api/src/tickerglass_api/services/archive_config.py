"""The history archive's switch and row limit as set in the app (Settings -> Server).

Stored in `app_meta` (never exported) as `{"enabled", "maxRows"}`; either may be missing.
What was set in the app wins; `ARCHIVE_ENABLED` / `ARCHIVE_MAX_ROWS` are the defaults until
then (docker-compose.yml always passes them, so they cannot count as a decision).
"""

import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Engine
from sqlalchemy.orm import Session

from ..models import AppMeta
from ..settings import Settings

log = logging.getLogger(__name__)

ARCHIVE_CONFIG_KEY = "archive_config"


@dataclass(frozen=True)
class ArchiveConfig:
    enabled: bool
    max_rows: int


def load_archive_config(engine: Engine, settings: Settings) -> ArchiveConfig:
    """The settings in force; malformed stored values are ignored."""
    with Session(engine) as session:
        row = session.get(AppMeta, ARCHIVE_CONFIG_KEY)
        value: Any = None if row is None else row.value
    stored = value if isinstance(value, dict) else {}
    enabled = stored.get("enabled")
    max_rows = stored.get("maxRows")
    return ArchiveConfig(
        enabled=enabled if isinstance(enabled, bool) else settings.archive_enabled,
        max_rows=max_rows
        if isinstance(max_rows, int) and not isinstance(max_rows, bool) and max_rows >= 0
        else settings.archive_max_rows,
    )


def save_archive_config(
    engine: Engine, *, enabled: bool | None = None, max_rows: int | None = None
) -> None:
    """Store the given values (None: unchanged)."""
    changes: dict[str, Any] = {}
    if enabled is not None:
        changes["enabled"] = enabled
    if max_rows is not None:
        changes["maxRows"] = max_rows
    if not changes:
        return
    with Session(engine) as session, session.begin():
        row = session.get(AppMeta, ARCHIVE_CONFIG_KEY)
        now = datetime.now(UTC)
        if row is None:
            session.add(AppMeta(key=ARCHIVE_CONFIG_KEY, value=changes, updated_at=now))
        else:
            row.value = {**(row.value if isinstance(row.value, dict) else {}), **changes}
            row.updated_at = now
