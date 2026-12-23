"""Notification channels configured in the app (Settings -> Channels; docs/alerts.md §4.1).

Stored in `app_meta` (never exported) as `channel_config:<id>`, the whole config sealed with
`SecretBox` (the row key is authenticated). An in-process copy, loaded at start-up and refreshed
on every save or delete, is what `channel_settings` overlays on the environment's `Settings`.

Per channel it is all or nothing: the environment wins when it configures the channel by itself,
otherwise a stored config replaces every field of that channel (missing ones are the defaults),
so a secret from one source is never sent to an address from the other.
"""

import logging
import re
import threading
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from ..models import AppMeta
from ..services.brokers.secretbox import SecretBox, SecretUnavailable
from ..settings import Settings

log = logging.getLogger(__name__)

PREFIX = "channel_config:"


@dataclass(frozen=True)
class ChannelField:
    name: str  # the `Settings` field name
    missing: str | None = None  # the message when a required field is absent; None: optional
    secret: bool = False

    @property
    def required(self) -> bool:
        return self.missing is not None


F = ChannelField

#: In `notifications.CHANNELS` order.
SPECS: dict[str, tuple[ChannelField, ...]] = {
    "webhook": (
        F("alerts_webhook_url", "Enter the webhook address", secret=True),
        F("alerts_webhook_secret", secret=True),
    ),
    "telegram": (
        F("telegram_bot_token", "Enter the bot token", secret=True),
        F("telegram_chat_id", "Enter a chat ID"),
    ),
    "email": (
        F("smtp_host", "Enter the mail server name"),
        F("smtp_port"),
        F("smtp_user"),
        F("smtp_password", secret=True),
        F("smtp_from", "Enter the sender email address"),
        F("smtp_to", "Enter at least one recipient email address"),
        F("smtp_tls"),
    ),
    "ntfy": (
        F("ntfy_url", "Enter the ntfy address"),
        F("ntfy_token", secret=True),
        F("ntfy_priority"),
    ),
    "gotify": (
        F("gotify_url", "Enter the Gotify address"),
        F("gotify_token", "Enter the Gotify application token", secret=True),
        F("gotify_priority"),
    ),
    "apprise": (
        F("apprise_url", "Enter the Apprise address", secret=True),
        F("apprise_urls", secret=True),
        F("apprise_tag"),
    ),
    "slack": (F("slack_webhook_url", "Enter the Slack webhook address", secret=True),),
    "mattermost": (
        F("mattermost_webhook_url", "Enter the Mattermost webhook address", secret=True),
        F("mattermost_channel"),
    ),
}

# ------------------------------------------------------------------- validation


class ChannelInputError(ValueError):
    """An unacceptable value. The message is shown to the user and never contains the value."""


_URL_LABELS = {
    "alerts_webhook_url": "webhook address",
    "ntfy_url": "ntfy address",
    "gotify_url": "Gotify address",
    "apprise_url": "Apprise address",
    "slack_webhook_url": "Slack webhook address",
    "mattermost_webhook_url": "Mattermost webhook address",
}
_MAX_LEN = {**dict.fromkeys(_URL_LABELS, 2000), "apprise_urls": 4000}
_MAX_SECRET_LEN = 1000
_MAX_TEXT_LEN = 320

TELEGRAM_TOKEN = re.compile(r"[0-9]+:[A-Za-z0-9_-]+")
_TELEGRAM_CHAT = re.compile(r"-?[0-9]+|@[A-Za-z0-9_]+")
_ADDRESS = r"""[^@\s<>,;:"()]+@[^@\s<>,;:"()/]+"""
_RECIPIENT = re.compile(_ADDRESS)
_SENDER = re.compile(rf"(?:[^<>@,]*<{_ADDRESS}>|{_ADDRESS})")
_HOSTNAME = re.compile(r"[A-Za-z0-9_.-]+|[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*")


def _number(value: str, low: int, high: int, message: str) -> int:
    if not re.fullmatch(r"[0-9]{1,6}", value) or not low <= int(value) <= high:
        raise ChannelInputError(message)
    return int(value)


def _url(name: str, value: str) -> str:
    label = _URL_LABELS[name]
    try:
        parts = urlsplit(value)
        _ = parts.port  # raises ValueError on a bad port
    except ValueError:
        raise ChannelInputError(f"The {label} is not a valid web address") from None
    if parts.scheme not in ("http", "https") or not parts.hostname or " " in value:
        raise ChannelInputError(f"The {label} must start with http:// or https://")
    if "@" in parts.netloc:
        raise ChannelInputError(f"The {label} must not contain a user name or password")
    if name == "ntfy_url":
        if parts.query:
            raise ChannelInputError("The ntfy address must not contain a question mark part")
        if not parts.path.rstrip("/").rpartition("/")[2]:
            raise ChannelInputError(
                "The ntfy address must end with a topic name, like https://ntfy.sh/my-topic"
            )
    return value


def parse_value(name: str, value: str) -> str | int:
    """A trimmed, non-blank value of field `name`, typed as `Settings` holds it."""
    if any(ord(c) < 32 or 127 <= ord(c) < 160 or c in "\u2028\u2029" for c in value):
        raise ChannelInputError("Values must not contain line breaks or control characters")
    secret = any(f.name == name and f.secret for spec in SPECS.values() for f in spec)
    if len(value) > _MAX_LEN.get(name, _MAX_SECRET_LEN if secret else _MAX_TEXT_LEN):
        raise ChannelInputError("That value is too long")
    if name in _URL_LABELS:
        return _url(name, value)
    if name == "smtp_port":
        return _number(value, 1, 65535, "The port must be a number between 1 and 65535")
    if name == "ntfy_priority":
        try:
            return int(Settings._ntfy_priority(value))  # the environment's parsing
        except ValueError:
            raise ChannelInputError("The priority must be a number between 1 and 5") from None
    if name == "gotify_priority":
        return _number(value, 0, 10, "The priority must be a number between 0 and 10")
    if name == "smtp_tls":
        if value not in ("starttls", "ssl", "none"):
            raise ChannelInputError("Choose a security option: starttls, ssl or none")
        return value
    if name == "smtp_host" and not _HOSTNAME.fullmatch(value):
        raise ChannelInputError("Enter only the mail server name, like smtp.example.com")
    if name == "smtp_from" and not _SENDER.fullmatch(value):
        raise ChannelInputError("The sender must be an email address")
    if name == "smtp_to":
        addresses = [a.strip() for a in value.split(",") if a.strip()]
        if not addresses or not all(_RECIPIENT.fullmatch(a) for a in addresses):
            raise ChannelInputError("The recipients must be email addresses, separated by commas")
    if name == "telegram_bot_token" and not TELEGRAM_TOKEN.fullmatch(value):
        raise ChannelInputError("That does not look like a Telegram bot token")
    if name == "telegram_chat_id" and not _TELEGRAM_CHAT.fullmatch(value):
        raise ChannelInputError("The chat ID must be a number or a name starting with @")
    if name in ("ntfy_token", "gotify_token") and not (value.isascii() and value.isprintable()):
        raise ChannelInputError("The token may only contain plain letters, digits and symbols")
    return value


# ------------------------------------------------------------------- stored copy

#: channel -> {field: value}; replaced, never mutated in place.
_stored: dict[str, dict[str, Any]] = {}
_lock = threading.Lock()
#: Held by a route from reading the stored config to saving the merged one.
write_lock = threading.Lock()


def stored_config(channel: str) -> dict[str, Any] | None:
    with _lock:
        values = _stored.get(channel)
    return dict(values) if values is not None else None


def replace_stored(configs: Mapping[str, Mapping[str, Any]]) -> None:
    global _stored
    with _lock:
        _stored = {k: dict(v) for k, v in configs.items()}


def _set_stored(channel: str, values: Mapping[str, Any] | None) -> None:
    global _stored
    with _lock:
        updated = dict(_stored)
        if values is None:
            updated.pop(channel, None)
        else:
            updated[channel] = dict(values)
        _stored = updated


def load_channel_configs(engine: Engine, box: SecretBox) -> None:
    """Replace the in-process copy from the database (start-up). A row that cannot be opened or
    does not validate leaves its channel not configured."""
    out: dict[str, dict[str, Any]] = {}
    with Session(engine) as session:
        rows = session.scalars(select(AppMeta).where(AppMeta.key.like(f"{PREFIX}%"))).all()
        for row in rows:
            channel = row.key.removeprefix(PREFIX)
            spec = SPECS.get(channel)
            try:
                if spec is None or not isinstance(row.value, str):
                    raise ChannelInputError("unknown or malformed")
                data = box.open(row.value, row.key)
                out[channel] = {
                    f.name: parse_value(f.name, str(data[f.name])) for f in spec if f.name in data
                }
            except (SecretUnavailable, ChannelInputError) as exc:
                log.warning("ignoring the stored %r channel settings: %s", channel, exc)
    replace_stored(out)


def save_channel_config(
    engine: Engine, box: SecretBox, channel: str, values: Mapping[str, Any]
) -> None:
    key = f"{PREFIX}{channel}"
    sealed = box.seal(dict(values), key)
    with Session(engine) as session, session.begin():
        row = session.get(AppMeta, key)
        if row is None:
            session.add(AppMeta(key=key, value=sealed, updated_at=datetime.now(UTC)))
        else:
            row.value = sealed
            row.updated_at = datetime.now(UTC)
    _set_stored(channel, values)


def delete_channel_config(engine: Engine, channel: str) -> None:
    with Session(engine) as session, session.begin():
        row = session.get(AppMeta, f"{PREFIX}{channel}")
        if row is not None:
            session.delete(row)
    _set_stored(channel, None)


# ------------------------------------------------------------------- overlay


def env_configures(settings: Settings, channel: str) -> bool:
    """Do `settings` (not yet overlaid) configure `channel` by themselves?"""
    for f in SPECS[channel]:
        if not f.required:
            continue
        value = getattr(settings, f.name)
        if not value or (f.name == "smtp_to" and not value.replace(",", " ").strip()):
            return False
    return True


def channel_settings(settings: Settings) -> Settings:
    """`settings` with the app-entered channels overlaid. A result is a snapshot: passing it
    in again returns it unchanged."""
    if settings._app_channels is not None:
        return settings
    with _lock:
        stored = _stored
    if not stored:
        return settings
    update: dict[str, Any] = {}
    applied: set[str] = set()
    for channel, values in stored.items():
        if env_configures(settings, channel):
            continue
        applied.add(channel)
        for f in SPECS[channel]:
            default = Settings.model_fields[f.name].default
            update[f.name] = values.get(f.name, default)
    result = settings.model_copy(update=update)
    result._app_channels = frozenset(applied)
    return result


def private_allowed(settings: Settings) -> bool:
    """May an app-entered destination be a private or loopback address? Only when not anyone who
    reaches the port can enter one."""
    return (
        settings.desktop_mode
        or bool(settings.auth_methods)
        or settings.alerts_webhook_allow_private
    )


def channel_allow_private(settings: Settings, channel: str) -> bool:
    """The send-time SSRF rule of a channel's own address: the operator's environment is
    trusted, an app-entered one only as far as `private_allowed`."""
    resolved = channel_settings(settings)
    return channel not in (resolved._app_channels or ()) or private_allowed(resolved)
