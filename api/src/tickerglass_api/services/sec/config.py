"""The User-Agent sent to SEC EDGAR (docs/sec.md).

SEC asks automated clients to identify themselves with contact details, so the admin enters one
(Settings -> Server) or sets `SEC_USER_AGENT`; the environment wins. Stored in `app_meta` under
`sec_config` as `{"user_agent": ..., "holders": true, "screenerInsiders": true}` (server config,
never exported); `holders` is the opt-in of the 13F download, `screenerInsiders` of the insider
sweep. Nothing is hard-coded: without a User-Agent the feature makes no SEC request.
"""

import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

from sqlalchemy import Engine
from sqlalchemy.orm import Session

from ...models import AppMeta
from ...settings import Settings

log = logging.getLogger(__name__)

SEC_CONFIG_KEY = "sec_config"
MIN_UA_LEN = 8
MAX_UA_LEN = 200

Source = Literal["env", "app", "none"]


def validate_user_agent(value: str) -> str:
    """The trimmed User-Agent, or `ValueError` (printable ASCII, 8-200 characters, an `@`)."""
    text = value.strip()
    if not MIN_UA_LEN <= len(text) <= MAX_UA_LEN:
        raise ValueError(f"must be {MIN_UA_LEN}-{MAX_UA_LEN} characters")
    if not all(32 <= ord(c) < 127 for c in text):
        raise ValueError("may only contain printable ASCII characters")
    if "@" not in text:
        raise ValueError(
            "must contain a contact email address, e.g. 'Example Co admin@example.com'"
        )
    return text


@dataclass(frozen=True)
class SecIdentity:
    user_agent: str | None
    source: Source


def stored_user_agent(engine: Engine) -> str | None:
    """The in-app value; a malformed or invalid stored row counts as unset."""
    with Session(engine) as session:
        row = session.get(AppMeta, SEC_CONFIG_KEY)
        value = (
            row.value.get("user_agent") if row is not None and isinstance(row.value, dict) else None
        )
    if not isinstance(value, str):
        return None
    try:
        return validate_user_agent(value)
    except ValueError:
        log.warning("ignoring the stored SEC User-Agent: invalid")
        return None


def _save(engine: Engine, **changes: Any) -> None:
    """Merge `changes` into the stored config; the row goes away when nothing is left."""
    with Session(engine) as session, session.begin():
        row = session.get(AppMeta, SEC_CONFIG_KEY)
        current: dict[str, Any] = (
            dict(row.value) if row is not None and isinstance(row.value, dict) else {}
        )
        for key, value in changes.items():
            if value:
                current[key] = value
            else:
                current.pop(key, None)
        if not current:
            if row is not None:
                session.delete(row)
        elif row is None:
            session.add(AppMeta(key=SEC_CONFIG_KEY, value=current, updated_at=datetime.now(UTC)))
        else:
            row.value = current
            row.updated_at = datetime.now(UTC)


def save_user_agent(engine: Engine, value: str | None) -> None:
    """Store `value` (already validated); None or "" deletes the setting."""
    _save(engine, user_agent=value)


def holders_enabled(engine: Engine) -> bool:
    """Whether the admin switched the 13F holders download on (default off)."""
    with Session(engine) as session:
        row = session.get(AppMeta, SEC_CONFIG_KEY)
        return bool(
            row is not None and isinstance(row.value, dict) and row.value.get("holders") is True
        )


def save_holders(engine: Engine, enabled: bool) -> None:
    _save(engine, holders=enabled)


def screener_insiders_enabled(engine: Engine) -> bool:
    """Whether the admin switched the insider sweep for the screener fields on (default off)."""
    with Session(engine) as session:
        row = session.get(AppMeta, SEC_CONFIG_KEY)
        return bool(
            row is not None
            and isinstance(row.value, dict)
            and row.value.get("screenerInsiders") is True
        )


def save_screener_insiders(engine: Engine, enabled: bool) -> None:
    _save(engine, screenerInsiders=enabled)


def resolve_identity(engine: Engine, settings: Settings) -> SecIdentity:
    """The User-Agent in force: `SEC_USER_AGENT` when valid, else the stored one."""
    if settings.sec_user_agent and settings.sec_user_agent.strip():
        try:
            return SecIdentity(validate_user_agent(settings.sec_user_agent), "env")
        except ValueError:
            log.warning("SEC_USER_AGENT is invalid (needs a contact email): ignored")
    stored = stored_user_agent(engine)
    return SecIdentity(stored, "app") if stored else SecIdentity(None, "none")
