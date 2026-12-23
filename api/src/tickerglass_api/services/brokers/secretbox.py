"""AES-256-GCM sealing of broker credentials at rest.

The sealed form is `base64(nonce(12) | ciphertext+tag)` of a JSON object. The key is
`BROKER_SECRET_KEY`, else HKDF-SHA256 of `AUTH_SECRET` (info `tickerglass-broker`), else a random
key file `.broker_key` (0600) next to a SQLite database, else an ephemeral key (sealed secrets
then do not survive a restart). A wrong key or a damaged blob is `SecretUnavailable`: the
connection asks for its credentials again. Plaintext never reaches a log line or an exception.
"""

import base64
import binascii
import json
import logging
import os
import secrets
import time
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from ...db import sqlite_path
from ...settings import Settings

log = logging.getLogger(__name__)

NONCE_LEN = 12
KEY_FILE = ".broker_key"
HKDF_INFO = b"tickerglass-broker"


class SecretUnavailable(Exception):
    """The sealed secret cannot be opened (another key, or damaged)."""


class SecretBox:
    """`ephemeral`: the key is random per process (nothing persistent could hold one), so a
    sealed secret would not survive a restart."""

    def __init__(self, key: bytes, *, ephemeral: bool = False) -> None:
        if len(key) != 32:
            raise ValueError("the broker secret key must be 32 bytes")
        self._aead = AESGCM(key)
        self.ephemeral = ephemeral

    def __repr__(self) -> str:
        return "SecretBox()"

    def seal(self, payload: dict[str, Any], aad: str) -> str:
        """`aad` (the connection id) is authenticated: a blob moved to another row will not open."""
        nonce = os.urandom(NONCE_LEN)
        plain = json.dumps(payload, separators=(",", ":")).encode()
        sealed = self._aead.encrypt(nonce, plain, aad.encode())
        return base64.b64encode(nonce + sealed).decode("ascii")

    def open(self, sealed: str, aad: str) -> dict[str, Any]:
        try:
            raw = base64.b64decode(sealed, validate=True)
            plain = self._aead.decrypt(raw[:NONCE_LEN], raw[NONCE_LEN:], aad.encode())
            data = json.loads(plain)
        except (binascii.Error, ValueError, InvalidTag):
            raise SecretUnavailable("the stored credentials cannot be decrypted") from None
        if not isinstance(data, dict):
            raise SecretUnavailable("the stored credentials cannot be decrypted")
        return data


def _derive(auth_secret: str) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=HKDF_INFO).derive(
        auth_secret.encode()
    )


#: How often a key file that is still empty (another worker is creating it) is re-read.
EMPTY_RETRIES = 5
EMPTY_WAIT_S = 0.05


def _read_key_file(file: Path) -> tuple[str, bytes | None]:
    """("missing" | "bad" | "ok", key)."""
    for attempt in range(EMPTY_RETRIES):
        try:
            text = file.read_text().strip()
        except FileNotFoundError:
            return "missing", None
        except OSError as exc:
            log.error("broker key file %s cannot be read (%s)", file, type(exc).__name__)
            return "bad", None
        if text:
            try:
                key = base64.b64decode(text, validate=True)
            except ValueError:
                key = b""
            if len(key) == 32:
                return "ok", key
            log.error(
                "broker key file %s is invalid (not base64 of 32 bytes): delete it to create "
                "a new one (stored broker credentials will need to be entered again)",
                file,
            )
            return "bad", None
        if attempt < EMPTY_RETRIES - 1:
            time.sleep(EMPTY_WAIT_S)
    log.error("broker key file %s stays empty: delete it to create a new one", file)
    return "bad", None


def _key_file(file: Path) -> bytes | None:
    """The random key persisted at `file` (created 0600 on first use); None when it cannot be
    read or created."""
    state, key = _read_key_file(file)
    if state != "missing":
        return key
    new = secrets.token_bytes(32)
    try:
        file.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as fh:
            fh.write(base64.b64encode(new).decode("ascii"))
    except FileExistsError:
        return _read_key_file(file)[1]  # lost the creation race: use the winner's key
    except OSError:
        return None
    return new


def resolve_key(settings: Settings) -> tuple[bytes, bool]:
    """(key, ephemeral)."""
    if settings.broker_secret_key is not None:
        return base64.b64decode(settings.broker_secret_key.get_secret_value()), False
    if settings.auth_secret:
        return _derive(settings.auth_secret), False
    path = sqlite_path(settings.database_url)
    if path is not None:
        key = _key_file(path.parent / KEY_FILE)
        if key is not None:
            return key, False
    log.warning(
        "no BROKER_SECRET_KEY / AUTH_SECRET and no usable key file: broker credentials cannot "
        "be stored until BROKER_SECRET_KEY is set"
    )
    return secrets.token_bytes(32), True


def make_box(settings: Settings) -> SecretBox:
    key, ephemeral = resolve_key(settings)
    return SecretBox(key, ephemeral=ephemeral)
