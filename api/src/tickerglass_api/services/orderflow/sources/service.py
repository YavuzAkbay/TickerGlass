"""The stock sources as the app manages them: settings sealed in `app_meta` (never exported),
the browser logins, the test button and which source is in force.

One row per source (`orderflow_source:<id>`): the settings, the login tokens, who connected it
and whether it is shared, all sealed with `SecretBox` under the row key. `rev` changes with the
credentials, so a connector built for older ones can never write over newer tokens."""

import asyncio
import logging
import secrets
import threading
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel, SecretStr, ValidationError
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from ....models import AppMeta
from ....providers.base import ConfigField
from ...brokers.secretbox import SecretBox, SecretUnavailable
from .common import TEST_SYMBOL, ConnectorSource, SourceError, Transports
from .databento import Databento
from .ibkr import Ibkr
from .oauth import OAuthSource, pasted_code
from .schwab import Schwab
from .tradestation import TradeStation

if TYPE_CHECKING:
    from ....accounts import Accounts
    from ..hub import FlowHub

log = logging.getLogger(__name__)

SOURCES: dict[str, type[ConnectorSource]] = {
    cls.id: cls for cls in (Databento, Ibkr, Schwab, TradeStation)
}
PREFIX = "orderflow_source:"
ACTIVE_KEY = "orderflow_source_active"
#: How long a login page stays good for pasting its address back.
STATE_TTL_S = 1800.0
#: A login page older than this is not handed out again.
STATE_REUSE_S = 600.0
MAX_VALUE_LEN = 500


class SourceInputError(ValueError):
    """A request that cannot be done. The message is shown and never contains a value."""

    def __init__(self, message: str, code: str = "invalid", status: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


@dataclass(frozen=True)
class _Pending:
    source: str
    user: str
    rev: str
    made: float


class _Tokens:
    """`oauth.TokenStore` over one source's sealed row."""

    def __init__(self, service: "SourceService", source_id: str, rev: str) -> None:
        self._service, self._id, self._rev = service, source_id, rev

    def read(self) -> dict[str, Any] | None:
        record = self._service.records.get(self._id)
        return record["tokens"] if record and record["rev"] == self._rev else None

    def write(self, tokens: dict[str, Any]) -> None:
        with self._service.write_lock:
            record = self._service.records.get(self._id)
            if record and record["rev"] == self._rev:
                self._service.save(self._id, {**record, "tokens": tokens})


class SourceService:
    def __init__(
        self,
        engine: Engine,
        box: SecretBox,
        hub: "FlowHub",
        accounts: "Accounts | None" = None,
        transports: Transports | None = None,
    ) -> None:
        self.engine = engine
        self.box = box
        self.hub = hub
        self.t = transports or Transports()
        self.records: dict[str, dict[str, Any]] = {}
        self.instances: dict[str, ConnectorSource] = {}
        self.active: str | None = None
        self.write_lock = threading.RLock()
        self._pending: dict[str, _Pending] = {}
        self._changes = asyncio.Lock()
        self.accounts = accounts
        #: source -> (admin, rev): who last entered all its keys (may open the login page).
        self._entered: dict[str, tuple[str, str]] = {}
        self._tasks: set[asyncio.Task[None]] = set()

    # -- storage -----------------------------------------------------------

    def load(self) -> None:
        """Read what is saved (start-up, before the hub runs). A row that cannot be opened or
        no longer validates leaves its source not connected."""
        with Session(self.engine) as session:
            for source_id, cls in SOURCES.items():
                row = session.get(AppMeta, PREFIX + source_id)
                if row is None or not isinstance(row.value, str):
                    continue
                try:
                    record = self.box.open(row.value, row.key)
                    cls.config_model(**record["values"])
                except (SecretUnavailable, ValidationError, KeyError, TypeError) as exc:
                    log.warning(
                        "ignoring the saved %s settings (%s)", source_id, type(exc).__name__
                    )
                    continue
                self.records[source_id] = record
                self._build(source_id)
            row = session.get(AppMeta, ACTIVE_KEY)
            if row is not None and row.value in self.instances:
                self.active = str(row.value)
        self.hub.sources.active = self.instances.get(self.active or "")

    def save(self, source_id: str, record: dict[str, Any]) -> None:
        key = PREFIX + source_id
        with self.write_lock:
            self._put(key, self.box.seal(record, key))
            self.records[source_id] = record

    def _put(self, key: str, value: str | None) -> None:
        with Session(self.engine) as session, session.begin():
            row = session.get(AppMeta, key)
            if value is None:
                if row is not None:
                    session.delete(row)
            elif row is None:
                session.add(AppMeta(key=key, value=value, updated_at=datetime.now(UTC)))
            else:
                row.value = value
                row.updated_at = datetime.now(UTC)

    def _build(self, source_id: str) -> None:
        cls = SOURCES[source_id]
        record = self.records[source_id]
        config = cls.config_model(**record["values"])
        source: ConnectorSource
        if issubclass(cls, OAuthSource):
            source = cls(config, self.t, _Tokens(self, source_id, record["rev"]))
        else:
            source = cls(config, self.t)
        source.owner_id = record["owner"]
        source.shared = record["shared"]
        self.instances[source_id] = source

    async def _apply(self, forget: str | None = None) -> None:
        """Put the current state in force. `forget`: a source whose saved and in-memory
        minutes go (it was removed, or has another owner now). The new state is in place
        first, so nobody can attach to the old data again."""
        self.hub.sources.active = self.instances.get(self.active or "")
        if forget is not None:
            await self.hub.forget_source(forget)
        await self.hub.refresh_sources()

    # -- owners ------------------------------------------------------------

    def _owner_state(self, owner: str) -> str:
        """'ok', 'disabled' or 'gone'."""
        if self.accounts is None:
            return "ok"
        user = self.accounts.get(owner)
        if user is None:
            return "gone"
        return "disabled" if user.disabled else "ok"

    def user_changed(self, user_id: str) -> None:
        """A user was disabled, deleted or otherwise cut off (event-loop thread)."""
        if any(r["owner"] == user_id for r in self.records.values()):
            task = asyncio.get_running_loop().create_task(self.reconcile())
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)

    async def reconcile(self) -> None:
        """Sources of a disabled owner stop and are no longer shared; those of a deleted
        owner are removed with everything saved from them."""
        async with self._changes:
            for source_id, record in list(self.records.items()):
                state = self._owner_state(record["owner"])
                if state == "ok":
                    continue
                active = self.active == source_id
                if active:
                    self.active = None
                    await asyncio.to_thread(self._put_active, None)
                if state == "gone":
                    await asyncio.to_thread(self._forget, source_id)
                    self.instances.pop(source_id, None)
                    await self._apply(forget=source_id)
                elif active or record["shared"]:
                    await asyncio.to_thread(self._set_shared, source_id, False)
                    if source_id in self.instances:
                        self.instances[source_id].shared = False
                    await self._apply()

    # -- what the app shows ------------------------------------------------

    def view(self, user_id: str) -> dict[str, Any]:
        return {
            "active": self.active,
            "sources": [self._one(source_id, user_id) for source_id in SOURCES],
        }

    def _one(self, source_id: str, user_id: str) -> dict[str, Any]:
        cls = SOURCES[source_id]
        record = self.records.get(source_id)
        source = self.instances.get(source_id)
        login: dict[str, Any] | None = None
        if issubclass(cls, OAuthSource):
            login = {"state": "needed", "url": None, "expiresAt": None}
            if isinstance(source, OAuthSource) and record is not None:
                state, expires = source.login_state()
                url = None
                # The page's address holds the app key: only for who knows the keys.
                entered = self._entered.get(source_id) == (user_id, record["rev"])
                if record["owner"] == user_id or entered:
                    url = source.authorize_url(self._state(source_id, user_id, record["rev"]))
                login = {"state": state, "url": url, "expiresAt": expires}
        return {
            "id": source_id,
            "name": cls.name,
            "description": cls.description,
            "capabilities": cls.capabilities.as_dict(),
            "fields": [f.to_json() for f in _fields(cls, record)],
            "login": login,
            "configured": source is not None,
            "active": source is not None and self.active == source_id,
            "shared": bool(record and record["shared"]),
            "tested": False,
            "terms": cls.terms or None,
        }

    def _state(self, source_id: str, user_id: str, rev: str) -> str:
        now = self.t.clock()
        self._pending = {k: p for k, p in self._pending.items() if now - p.made < STATE_TTL_S}
        for state, p in self._pending.items():
            same = (p.source, p.user, p.rev) == (source_id, user_id, rev)
            if same and now - p.made < STATE_REUSE_S:
                return state
        state = secrets.token_urlsafe(24)
        self._pending[state] = _Pending(source_id, user_id, rev, now)
        return state

    # -- changes (admins only; the routes check) ----------------------------

    async def configure(
        self,
        source_id: str,
        values: Mapping[str, str | None],
        shared: bool | None,
        user_id: str,
    ) -> None:
        cls = _known(source_id)
        async with self._changes:
            record = self.records.get(source_id)
            if not values:
                if record is None:
                    raise SourceInputError("Connect this source first", "not_configured")
                if shared is not None:
                    if shared and record["owner"] != user_id:
                        raise _not_owner()
                    await asyncio.to_thread(self._set_shared, source_id, shared)
                    self.instances[source_id].shared = shared
                    await self._apply()
                return
            old = dict(record["values"]) if record else {}
            merged = dict(old)
            for name, value in values.items():
                if name not in cls.config_model.model_fields:
                    raise SourceInputError("Unknown setting")
                text = value.strip() if value is not None else ""
                if len(text) > MAX_VALUE_LEN or any(ord(c) < 32 or ord(c) == 127 for c in text):
                    raise SourceInputError("That value is too long or has line breaks")
                if text:
                    merged[name] = text
                else:
                    merged.pop(name, None)
            clean = _validated(cls, merged)
            new_keys = record is None or any(
                clean.get(n) != old.get(n) for n in cls.credential_fields
            )
            previous = record["owner"] if record else None
            owner = _owner_after(cls, record, clean, user_id)
            if shared and owner != user_id:
                raise _not_owner()
            await asyncio.to_thread(self._save_values, source_id, clean, shared, owner, new_keys)
            names = _secrets(cls)
            if names and all((values.get(n) or "").strip() for n in names):
                self._entered[source_id] = (user_id, self.records[source_id]["rev"])
            self._build(source_id)
            await self._apply(forget=source_id if previous not in (None, owner) else None)

    def _set_shared(self, source_id: str, shared: bool) -> None:
        with self.write_lock:
            self.save(source_id, {**self.records[source_id], "shared": shared})

    def _save_values(
        self,
        source_id: str,
        values: dict[str, Any],
        shared: bool | None,
        owner: str,
        new_keys: bool,
    ) -> None:
        with self.write_lock:
            record = self.records.get(source_id)
            handed_over = record is not None and owner != record["owner"]
            kept = bool(record and record["shared"])
            self.save(
                source_id,
                {
                    "values": values,
                    "owner": owner,
                    # A change of owner always ends sharing: the new one decides afresh.
                    "shared": False if handed_over else (shared if shared is not None else kept),
                    "rev": secrets.token_hex(8) if new_keys or record is None else record["rev"],
                    "tokens": None if new_keys or record is None else record["tokens"],
                },
            )

    async def remove(self, source_id: str) -> None:
        _known(source_id)
        async with self._changes:
            await asyncio.to_thread(self._forget, source_id)
            self.instances.pop(source_id, None)
            if self.active == source_id:
                self.active = None
                await asyncio.to_thread(self._put, ACTIVE_KEY, None)
            await self._apply(forget=source_id)

    def _forget(self, source_id: str) -> None:
        with self.write_lock:
            self._put(PREFIX + source_id, None)
            self.records.pop(source_id, None)

    async def activate(self, source_id: str | None) -> None:
        if source_id is not None:
            _known(source_id)
        async with self._changes:
            if source_id is not None and source_id not in self.instances:
                raise SourceInputError("Connect this source first", "not_configured")
            if source_id and self._owner_state(self.records[source_id]["owner"]) != "ok":
                raise SourceInputError(
                    "The account that connected this source is disabled. Connect it again.",
                    "owner_disabled",
                )
            self.active = source_id
            await asyncio.to_thread(self._put_active, source_id)
            await self._apply()

    def _put_active(self, source_id: str | None) -> None:
        with Session(self.engine) as session, session.begin():
            row = session.get(AppMeta, ACTIVE_KEY)
            if row is None:
                session.add(AppMeta(key=ACTIVE_KEY, value=source_id, updated_at=datetime.now(UTC)))
            else:
                row.value = source_id
                row.updated_at = datetime.now(UTC)

    async def login(self, source_id: str, redirect: str, user_id: str) -> None:
        cls = _known(source_id)
        source = self.instances.get(source_id)
        if not issubclass(cls, OAuthSource):
            raise SourceInputError("This source has no login")
        if not isinstance(source, OAuthSource):
            raise SourceInputError("Save your keys first", "not_configured")
        async with self._changes:
            try:
                code, state = pasted_code(redirect, source.callback())
                rev = self.records[source_id]["rev"]
                pending = self._pending.get(state)
                if (
                    pending is None
                    or (pending.source, pending.user, pending.rev) != (source_id, user_id, rev)
                    or self.t.clock() - pending.made >= STATE_TTL_S
                ):
                    raise SourceInputError(
                        "That login page is out of date or not yours. Open the login page again.",
                        "bad_state",
                    )
                # Single use, as is every other page this admin had open for this source.
                self._pending = {
                    k: p
                    for k, p in self._pending.items()
                    if (p.source, p.user) != (source_id, user_id)
                }
                tokens = await asyncio.to_thread(source.exchange, code)
            except SourceError as error:
                raise SourceInputError(error.reason, error.code) from None
            previous = self.records[source_id]["owner"]
            await asyncio.to_thread(self._save_login, source_id, tokens, user_id)
            self._build(source_id)  # a fresh connector: what stopped the old one is forgotten
            await self._apply(forget=source_id if previous != user_id else None)

    def _save_login(self, source_id: str, tokens: dict[str, Any], user_id: str) -> None:
        """Whoever logs in connects their own account: the source is theirs."""
        with self.write_lock:
            record = self.records[source_id]
            self.save(
                source_id,
                {
                    **record,
                    "tokens": tokens,
                    "owner": user_id,
                    "shared": record["shared"] and record["owner"] == user_id,
                    "rev": secrets.token_hex(8),
                },
            )

    async def test(self, source_id: str, user_id: str) -> dict[str, Any]:
        _known(source_id)
        source = self.instances.get(source_id)
        if source is None:
            raise SourceInputError("Connect this source first", "not_configured")
        result = await source.test()
        if source.owner_id != user_id:
            # Which symbol the owner is watching is the owner's business.
            result["symbol"] = TEST_SYMBOL
            if result.get("code") == "in_use":
                result["error"] = "The source is busy. Try again later."
        return result


def _not_owner() -> SourceInputError:
    return SourceInputError(
        "Only the administrator who connected this source can share it.", "not_owner", 403
    )


def _owner_after(
    cls: type[ConnectorSource],
    record: dict[str, Any] | None,
    values: dict[str, Any],
    user_id: str,
) -> str:
    """Who the source belongs to once `values` are saved by `user_id`. Another admin takes it
    over only by bringing every secret themselves; with no secret (the gateway), by pointing it
    at another gateway or account. A change to any other setting hands over nothing."""
    if record is None or record["owner"] == user_id:
        return user_id
    names = _secrets(cls)
    if names:
        brought = all(values.get(n) != record["values"].get(n) for n in names)
    else:
        new, old = cls.config_model(**values), cls.config_model(**record["values"])
        brought = any(getattr(new, n) != getattr(old, n) for n in cls.credential_fields)
    return user_id if brought else str(record["owner"])


def _known(source_id: str) -> type[ConnectorSource]:
    cls = SOURCES.get(source_id)
    if cls is None:
        raise SourceInputError("Unknown source", "unknown_source", 404)
    return cls


def _secrets(cls: type[ConnectorSource]) -> list[str]:
    return [n for n, f in cls.config_model.model_fields.items() if f.annotation is SecretStr]


def _plain(model: BaseModel, names: set[str]) -> dict[str, Any]:
    """The given settings as they are stored (normalised, secrets unwrapped)."""
    out = {}
    for name in names:
        value = getattr(model, name)
        out[name] = value.get_secret_value() if isinstance(value, SecretStr) else value
    return out


def _validated(cls: type[ConnectorSource], values: dict[str, Any]) -> dict[str, Any]:
    try:
        model = cls.config_model(**values)
    except ValidationError as exc:
        error = exc.errors()[0]
        name = str(error["loc"][0]) if error["loc"] else ""
        field = cls.config_model.model_fields.get(name)
        title = (field.title if field else None) or "A setting"
        if error["type"] == "missing":
            raise SourceInputError(f"Enter the {title}", "missing") from None
        if error["type"] == "value_error":
            # Our own validators' wording, which never repeats the value.
            raise SourceInputError(str(error["msg"]).removeprefix("Value error, ")) from None
        raise SourceInputError(f"Check the value of: {title}") from None
    return _plain(model, set(values))


def _fields(cls: type[ConnectorSource], record: dict[str, Any] | None) -> list[ConfigField]:
    stored = record["values"] if record else {}
    out = []
    for name, field in cls.config_model.model_fields.items():
        secret = field.annotation is SecretStr
        default = None if field.is_required() else field.get_default()
        out.append(
            ConfigField(
                name=name,
                env="",
                label=field.title or name,
                secret=secret,
                required=field.is_required(),
                set=name in stored,
                value=None if secret else stored.get(name, default),
                source="app" if name in stored else None,
            )
        )
    return out
