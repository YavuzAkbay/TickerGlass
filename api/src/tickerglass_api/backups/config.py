"""Backup settings entered in the app (Settings -> Server -> Backups).

Stored in one `app_meta` row (never exported) as `{"values": {...}, "sealed": "..."}`: `values`
overrides the `backup_*` fields of `Settings` by name, `sealed` holds the two secrets, encrypted
with the server's `SecretBox`. What was set in the app wins; the environment gives the defaults.

A secret that can no longer be opened (the database moved to another machine, the key file is
gone) must not silently change what a backup is: without its password it would be written
unencrypted. `load` then reports a `problem`, and nothing runs until it is entered again.
"""

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path, PurePath
from typing import Any
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import SecretStr
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from ..models import AppMeta
from ..services.brokers.secretbox import SecretBox, SecretUnavailable
from ..settings import BACKUP_PASSPHRASE_MIN, Settings
from .targets import LocalTarget, S3Target, TargetError, configured_targets

CONFIG_KEY = "backup_config"
#: Folder used when none was chosen, next to the database.
DEFAULT_FOLDER = "backups"
#: `values["backup_dir"]` for that folder: resolved on load, so it moves with the database.
USE_DEFAULT = ""

PASSWORD = "backup_passphrase"
S3_SECRET = "backup_s3_secret_access_key"
S3_FIELDS = ("backup_s3_endpoint", "backup_s3_bucket", "backup_s3_access_key_id", S3_SECRET)
#: Fields the stored row may override.
PLAIN = frozenset(
    {
        "backup_enabled",
        "backup_dir",
        "backup_at",
        "backup_tz",
        "backup_include_cache",
        "backup_keep_daily",
        "backup_keep_weekly",
        "backup_keep_monthly",
        "backup_s3_endpoint",
        "backup_s3_bucket",
        "backup_s3_region",
        "backup_s3_access_key_id",
    }
)

S3_ERRORS = {
    "http_403": "the storage refused the access key, or the key may not use this bucket",
    "AccessDenied": "the storage refused the access key, or the key may not use this bucket",
    "InvalidAccessKeyId": "the storage does not know this access key",
    "SignatureDoesNotMatch": "the secret key is wrong",
    "http_404": "there is no bucket with this name",
    "NoSuchBucket": "there is no bucket with this name",
}


class BackupConfigError(ValueError):
    """A setting was refused; `str(exc)` is safe to show and names no server variable."""


@dataclass
class StoredConfig:
    values: dict[str, Any] = field(default_factory=dict)
    #: The secrets that could be opened; None: removed in the app.
    secrets: dict[str, str | None] = field(default_factory=dict)
    #: The secrets that are stored, but could not be opened.
    unreadable: frozenset[str] = frozenset()


def read(engine: Engine, box: SecretBox) -> StoredConfig:
    with Session(engine) as session:
        row = session.get(AppMeta, CONFIG_KEY)
        raw: Any = None if row is None else row.value
    if not isinstance(raw, dict):
        return StoredConfig()
    values = raw.get("values")
    names = raw.get("secrets")
    known = {k: bool(v) for k, v in names.items()} if isinstance(names, dict) else {}
    opened: dict[str, Any] = {}
    if isinstance(raw.get("sealed"), str):
        try:
            opened = box.open(raw["sealed"], CONFIG_KEY)
        except SecretUnavailable:
            opened = {}
    return StoredConfig(
        values={k: v for k, v in values.items() if k in PLAIN} if isinstance(values, dict) else {},
        secrets={
            k: opened.get(k) if is_set else None
            for k, is_set in known.items()
            if not is_set or opened.get(k)
        },
        unreadable=frozenset(k for k, is_set in known.items() if is_set and not opened.get(k)),
    )


def write(engine: Engine, box: SecretBox, config: StoredConfig) -> None:
    present = {k: v for k, v in config.secrets.items() if v}
    if present and box.ephemeral:
        raise BackupConfigError("this server cannot store passwords safely")
    value = {
        "values": config.values,
        # Which secrets are set, so that one that no longer opens is noticed.
        "secrets": {
            **{k: v is not None for k, v in config.secrets.items()},
            **dict.fromkeys(config.unreadable, True),
        },
        "sealed": box.seal(present, CONFIG_KEY) if present else None,
    }
    with Session(engine) as session, session.begin():
        row = session.get(AppMeta, CONFIG_KEY)
        now = datetime.now(UTC)
        if row is None:
            session.add(AppMeta(key=CONFIG_KEY, value=value, updated_at=now))
        else:
            row.value = value
            row.updated_at = now


def effective(base: Settings, config: StoredConfig, data_dir: Path) -> Settings:
    """`base` (the environment) with what was set in the app on top."""
    update: dict[str, Any] = dict(config.values)
    if update.get("backup_dir") == USE_DEFAULT:
        update["backup_dir"] = str(data_dir / DEFAULT_FOLDER)
    for name, secret in config.secrets.items():
        update[name] = SecretStr(secret) if secret else None
    return base.model_copy(update=update)


def problem(config: StoredConfig) -> str | None:
    """Which secret has to be entered again: "password", "storage" or None."""
    if PASSWORD in config.unreadable:
        return "password"
    return "storage" if S3_SECRET in config.unreadable else None


# ------------------------------------------------------------------- changes


def _time(value: str) -> str:
    if not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", value):
        raise BackupConfigError("the time must look like 03:30")
    return value


def _zone(value: str) -> str:
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        raise BackupConfigError("unknown time zone") from None
    return value


def _endpoint(value: str) -> str:
    value = value.strip()
    if value and "://" not in value:
        value = f"https://{value}"
    try:
        parts = urlsplit(value)
        _ = parts.port
    except ValueError:
        raise BackupConfigError("the storage address is not valid") from None
    plain = not (parts.query or parts.fragment or parts.username or parts.password)
    if parts.scheme not in ("http", "https") or not parts.hostname or not plain:
        raise BackupConfigError("the storage address is not valid")
    return value.rstrip("/")


def _lost_on_update(folder: Path) -> bool:
    """In a container, a folder outside every mount disappears with the container."""
    if not Path("/.dockerenv").exists():
        return False
    probe = folder
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    return os.stat(probe).st_dev == os.stat("/").st_dev


def _folder(value: str | None) -> str:
    value = (value or "").strip()
    if not value:
        return USE_DEFAULT
    if not PurePath(value).is_absolute():
        raise BackupConfigError("enter the full path of the folder, starting from the top")
    if _lost_on_update(Path(value)):
        raise BackupConfigError(
            "this folder is inside the app's container and would be lost with the next update; "
            "leave it empty to use the standard folder"
        )
    return value


def change(config: StoredConfig, body: Mapping[str, Any], base: Settings) -> StoredConfig:
    """`config` with the fields of `body` (`BackupConfigBody`; only those sent) applied."""
    values = dict(config.values)
    secrets = dict(config.secrets)
    unreadable = set(config.unreadable)

    def secret(name: str, value: str | None) -> None:
        secrets[name] = value
        unreadable.discard(name)

    for sent, name in (
        ("enabled", "backup_enabled"),
        ("includeCache", "backup_include_cache"),
        ("keepDaily", "backup_keep_daily"),
        ("keepWeekly", "backup_keep_weekly"),
        ("keepMonthly", "backup_keep_monthly"),
    ):
        if body.get(sent) is not None:
            values[name] = body[sent]
    if body.get("at") is not None:
        values["backup_at"] = _time(body["at"])
    if body.get("tz") is not None:
        values["backup_tz"] = _zone(body["tz"])
    if "folder" in body:
        values["backup_dir"] = _folder(body["folder"])
    if body.get("local") is False:
        values["backup_dir"] = None
    elif body.get("local") is True and "folder" not in body:
        values["backup_dir"] = base.backup_dir or USE_DEFAULT
    if "password" in body:
        password = body["password"]
        if password is not None and len(password) < BACKUP_PASSPHRASE_MIN:
            raise BackupConfigError(
                f"the password needs at least {BACKUP_PASSPHRASE_MIN} characters"
            )
        secret(PASSWORD, password)
    if "s3" in body:
        s3 = body["s3"]
        if s3 is None:
            for name in S3_FIELDS[:3]:
                values[name] = None
            secret(S3_SECRET, None)
        else:
            values["backup_s3_endpoint"] = _endpoint(s3["endpoint"])
            values["backup_s3_bucket"] = s3["bucket"].strip()
            values["backup_s3_region"] = (s3.get("region") or "").strip() or "us-east-1"
            if (s3.get("accessKeyId") or "").strip():
                values["backup_s3_access_key_id"] = s3["accessKeyId"].strip()
            if (s3.get("secretAccessKey") or "").strip():
                secret(S3_SECRET, s3["secretAccessKey"].strip())
    return StoredConfig(values, secrets, frozenset(unreadable))


def check(new: Settings, old: Settings, body: Mapping[str, Any], config: StoredConfig) -> None:
    """Refuse a config that cannot work: no place to write to, incomplete online storage, or
    a place just entered that cannot be reached."""
    if body.get("s3") is not None and not new.backup_s3_configured:
        raise BackupConfigError("fill in the address, bucket, access key and secret key")
    storage_pending = S3_SECRET in config.unreadable
    targets = configured_targets(new)
    if new.backup_enabled and not targets and not storage_pending:
        raise BackupConfigError("keep at least one place to store backups")
    for target in targets:
        moved = isinstance(target, LocalTarget) and new.backup_dir != old.backup_dir
        if not moved and not (isinstance(target, S3Target) and body.get("s3") is not None):
            continue
        try:
            target.test()
        except TargetError as exc:
            text = str(exc)
            if isinstance(target, S3Target):
                code = text.removeprefix("S3 ")
                text = S3_ERRORS.get(code, f"could not connect to the online storage ({code})")
            raise BackupConfigError(text) from None
