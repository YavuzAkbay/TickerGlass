"""Provider settings (API keys) entered in the app, kept across restarts.

Stored in `app_meta` (never exported) as `provider_config:<id>` -> `{field name: value}`,
in plain text in the local database. `providers.registry` holds an in-process copy, loaded
at start-up and refreshed on every save, which `load_config` merges under the environment
(the environment always wins).
"""

import logging
from datetime import UTC, datetime

from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from ..models import AppMeta
from ..providers.registry import PROVIDERS, replace_stored_configs, set_stored_config

log = logging.getLogger(__name__)

PREFIX = "provider_config:"


def _clean(value: object) -> dict[str, str]:
    if not isinstance(value, dict):
        return {}
    return {k: v for k, v in value.items() if isinstance(k, str) and isinstance(v, str) and v}


def load_provider_configs(engine: Engine) -> dict[str, dict[str, str]]:
    """Every stored provider config; malformed rows are ignored."""
    out: dict[str, dict[str, str]] = {}
    with Session(engine) as session:
        rows = session.scalars(select(AppMeta).where(AppMeta.key.like(f"{PREFIX}%"))).all()
        for row in rows:
            provider_id = row.key[len(PREFIX) :]
            values = _clean(row.value)
            if provider_id in PROVIDERS and values:
                out[provider_id] = values
            elif row.value:
                log.warning("ignoring the stored settings of %r: unknown or malformed", provider_id)
    return out


def load_into_registry(engine: Engine) -> None:
    """Fill the registry's in-process copy from the database (start-up)."""
    replace_stored_configs(load_provider_configs(engine))


def save_provider_config(engine: Engine, provider_id: str, values: dict[str, str]) -> None:
    """Store `values` as the provider's whole app-entered config (empty: delete the row)
    and refresh the registry's copy."""
    key = f"{PREFIX}{provider_id}"
    with Session(engine) as session, session.begin():
        row = session.get(AppMeta, key)
        if not values:
            if row is not None:
                session.delete(row)
        elif row is None:
            session.add(AppMeta(key=key, value=values, updated_at=datetime.now(UTC)))
        else:
            row.value = values
            row.updated_at = datetime.now(UTC)
    set_stored_config(provider_id, values)
