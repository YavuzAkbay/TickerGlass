"""MCP bearer tokens (docs/design/mcp-server.md §3): generation, hashing and the lookups.

A token is `tg_mcp_` + 32 random bytes (urlsafe base64). Only its SHA-256 hex is stored, so a
database copy (a backup, say) cannot be replayed; the plaintext is returned once, at creation.
Management (create / list / revoke) runs in the signed-in user's owner-scoped session; the
bearer lookup that identifies a request runs before any user is known, so it uses a system
session and returns only the token's id and owner.
"""

import hashlib
import hmac
import logging
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import cast

from sqlalchemy import Table, func, or_, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from .. import models as m
from ..ownership import system_session
from ..userdata import schemas as s

log = logging.getLogger("tickerglass.mcp")

TOKEN_PREFIX = "tg_mcp_"
#: Longest string worth hashing: the real token is 7 + 43 characters.
TOKEN_MAX_LEN = 128
MAX_ACTIVE_TOKENS = 20
NAME_MAX_LEN = 80
MAX_EXPIRES_DAYS = 365
#: `last_used_at` is rewritten at most this often per token (not once per request).
LAST_USED_EVERY_S = 60.0


class TokenLimitReached(Exception):
    """The user already has `MAX_ACTIVE_TOKENS` usable tokens."""


@dataclass(frozen=True)
class VerifiedToken:
    id: str
    owner_id: str
    last_used_at: datetime | None


def new_token() -> str:
    return TOKEN_PREFIX + secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _usable(row: m.ApiToken, now: datetime) -> bool:
    if row.revoked_at is not None:
        return False
    return row.expires_at is None or s.aware(row.expires_at) > now


def active_count(session: Session, now: datetime) -> int:
    """Tokens that still work (not revoked, not expired) in the session's owner scope."""
    stmt = (
        select(func.count())
        .select_from(m.ApiToken)
        .where(m.ApiToken.revoked_at.is_(None))
        .where(or_(m.ApiToken.expires_at.is_(None), m.ApiToken.expires_at > now))
    )
    return session.scalar(stmt) or 0


def create_token(
    session: Session, name: str, expires_in_days: int | None, now: datetime | None = None
) -> tuple[m.ApiToken, str]:
    """Store a new token for the session's owner and return it with its plaintext (the only
    time the plaintext exists). Raises `TokenLimitReached`. Commits."""
    at = now or s.now()
    if active_count(session, at) >= MAX_ACTIVE_TOKENS:
        raise TokenLimitReached
    token = new_token()
    row = m.ApiToken(
        id=s.new_id(),
        name=name,
        token_hash=hash_token(token),
        created_at=at,
        expires_at=at + timedelta(days=expires_in_days) if expires_in_days else None,
    )
    session.add(row)
    session.commit()
    # Two requests can pass the pre-check together: count again once the row is stored and
    # take it back when it is over the cap (both may then back out; neither exceeds it).
    if active_count(session, at) > MAX_ACTIVE_TOKENS:
        session.delete(row)
        session.commit()
        raise TokenLimitReached
    return row, token


def list_tokens(session: Session) -> list[m.ApiToken]:
    """The owner's tokens, newest first (revoked and expired ones included)."""
    q = select(m.ApiToken).order_by(m.ApiToken.created_at.desc(), m.ApiToken.id)
    return list(session.scalars(q))


def revoke_token(session: Session, token_id: str, now: datetime | None = None) -> bool:
    """Soft-delete one of the owner's tokens. False: no such token (for this owner).
    Idempotent: revoking again keeps the first revocation time. Commits."""
    row = session.scalar(select(m.ApiToken).where(m.ApiToken.id == token_id))
    if row is None:
        return False
    if row.revoked_at is None:
        row.revoked_at = now or s.now()
        session.commit()
    return True


def revoke_all_for_user(session: Session, owner_id: str, now: datetime | None = None) -> int:
    """Revoke every token of `owner_id` that is not revoked yet, in the session's own
    transaction (the caller commits, together with whatever made this necessary: a password
    change). Returns how many. Goes through the connection, below the ownership hooks, on
    purpose: an admin's reset acts on another user's rows from the admin's scoped session."""
    table = cast("Table", m.ApiToken.__table__)
    result = session.connection().execute(
        update(table)
        .where(table.c.owner_id == owner_id, table.c.revoked_at.is_(None))
        .values(revoked_at=now or s.now())
    )
    return int(result.rowcount or 0)


# ------------------------------------------------------------- the bearer lookup


def verify_token(
    maker: sessionmaker[Session], token: str, now: datetime | None = None
) -> VerifiedToken | None:
    """The token's id and owner when `token` is a known, unrevoked, unexpired token, else None.
    Blocking (a database read): call it from a worker thread. Does not look at the user, nor
    count a use: see `touch_token`."""
    if not token.startswith(TOKEN_PREFIX) or len(token) > TOKEN_MAX_LEN:
        return None
    digest = hash_token(token)
    at = now or s.now()
    with system_session(maker) as session:
        row = session.scalar(select(m.ApiToken).where(m.ApiToken.token_hash == digest))
        # The database matched by value; the constant-time compare is the check that counts.
        if row is None or not hmac.compare_digest(row.token_hash.encode(), digest.encode()):
            return None
        if not _usable(row, at):
            return None
        last = s.aware(row.last_used_at) if row.last_used_at else None
        return VerifiedToken(row.id, row.owner_id, last)


def touch_token(
    maker: sessionmaker[Session], token: VerifiedToken, now: datetime | None = None
) -> None:
    """Record a use: `last_used_at`, written only when the stored value is a minute old or
    unset, so a busy client costs one write a minute (and no write at all in between: the
    check is made on what the lookup read). A failed write is logged, never raised."""
    at = now or s.now()
    if token.last_used_at is not None and at - token.last_used_at < timedelta(
        seconds=LAST_USED_EVERY_S
    ):
        return
    cutoff = at - timedelta(seconds=LAST_USED_EVERY_S)
    token_id = token.id
    stmt = (
        update(m.ApiToken)
        .where(
            m.ApiToken.id == token_id,
            or_(m.ApiToken.last_used_at.is_(None), m.ApiToken.last_used_at <= cutoff),
        )
        .values(last_used_at=at)
        .execution_options(synchronize_session=False)
    )
    try:
        with system_session(maker) as session:
            session.execute(stmt)
            session.commit()
    except SQLAlchemyError:
        log.warning("could not record the use of an MCP token", exc_info=True)
