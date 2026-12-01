"""The signed-in user's MCP tokens (docs/design/mcp-server.md §3): list, create (the plaintext is
returned once), revoke. These routes take the normal session only: `AuthMiddleware` accepts a
bearer token on `/api/mcp` and nowhere else, so a token cannot manage tokens. They work whether
or not `MCP_ENABLED` is on."""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException, Response
from pydantic import Field, StringConstraints

from .. import models as m
from ..deps import OwnedSessionDep
from ..mcp import tokens
from ..userdata import schemas as s

router = APIRouter(prefix="/me/mcp-tokens", tags=["mcp"])

TokenName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=tokens.NAME_MAX_LEN,
        pattern=r"^[^\x00-\x1f\x7f]+$",
    ),
]


class TokenOut(s.ApiModel):
    id: str
    name: str
    created_at: datetime
    last_used_at: datetime | None
    expires_at: datetime | None
    revoked_at: datetime | None


class TokenCreated(TokenOut):
    #: The bearer token. Shown this once; only its hash is stored.
    token: str


class TokenIn(s.ApiModel):
    name: TokenName
    expires_in_days: int | None = Field(default=None, ge=1, le=tokens.MAX_EXPIRES_DAYS)


def _out(row: m.ApiToken) -> TokenOut:
    return TokenOut(
        id=row.id,
        name=row.name,
        created_at=s.aware(row.created_at),
        last_used_at=s.aware(row.last_used_at) if row.last_used_at else None,
        expires_at=s.aware(row.expires_at) if row.expires_at else None,
        revoked_at=s.aware(row.revoked_at) if row.revoked_at else None,
    )


@router.get("", response_model=list[TokenOut])
def list_tokens(session: OwnedSessionDep, response: Response) -> list[TokenOut]:
    """Newest first, revoked and expired ones included. Never the token itself."""
    response.headers["Cache-Control"] = "no-store"
    return [_out(r) for r in tokens.list_tokens(session)]


@router.post("", response_model=TokenCreated, status_code=201)
def create_token(session: OwnedSessionDep, response: Response, body: TokenIn) -> TokenCreated:
    """409 when the user already has `MAX_ACTIVE_TOKENS` usable tokens."""
    try:
        row, plaintext = tokens.create_token(session, body.name, body.expires_in_days)
    except tokens.TokenLimitReached:
        raise HTTPException(
            409, f"at most {tokens.MAX_ACTIVE_TOKENS} active tokens; revoke one first"
        ) from None
    response.headers["Cache-Control"] = "no-store"
    return TokenCreated(**_out(row).model_dump(), token=plaintext)


@router.delete("/{token_id}", status_code=204)
def revoke_token(session: OwnedSessionDep, token_id: str) -> Response:
    """Revoke (soft delete). Idempotent; 404 for an id that is not the user's."""
    if not tokens.revoke_token(session, token_id):
        raise HTTPException(404, "token not found")
    return Response(status_code=204)
