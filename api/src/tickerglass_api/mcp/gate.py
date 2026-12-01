"""The request guard of `/api/mcp` (docs/design/mcp-server.md §3, §5), called by
`AuthMiddleware` for that path and nowhere else.

Order of checks: `Origin` (a browser page must be allow-listed), the credential (a valid token
is accepted even from a locked-out address; one that does not verify is refused with 429 while
the address is locked, and counted otherwise), the per-user rate. The credential is a bearer
token (`tg_mcp_...`) and nothing else: no session cookie (a cross-site request would carry it)
and never the alerts service token (it reads every user's data). In open mode (no sign-in
configured) a request with no `Authorization` header is the owner user, like the rest of the
API; one with an invalid header is still refused.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from starlette.types import Scope

from ..accounts import Accounts, CurrentUser
from ..ratelimit import SlidingWindowLimiter
from . import tokens

if TYPE_CHECKING:
    from sqlalchemy.orm import Session, sessionmaker

    from ..auth import LoginLimiter, Networks
    from ..settings import Settings

MCP_PATH = "/api/mcp"
BEARER = "Bearer"


def is_mcp_path(path: str) -> bool:
    return path == MCP_PATH or path.startswith(MCP_PATH + "/")


@dataclass
class GateResult:
    """Either a user (let the request through) or the refusal to send."""

    user: CurrentUser | None = None
    status: int = 0
    detail: str = ""
    headers: dict[str, str] = field(default_factory=dict)


def _refuse(status: int, detail: str, **headers: str) -> GateResult:
    return GateResult(status=status, detail=detail, headers=headers)


def _unauthorized() -> GateResult:
    return _refuse(401, "unauthorized", **{"WWW-Authenticate": BEARER})


def _locked(seconds: float) -> GateResult:
    return _refuse(
        429, "too many failed attempts; try again later", **{"Retry-After": str(int(seconds) + 1)}
    )


def _values(scope: Scope, name: bytes) -> list[str]:
    return [value.decode("latin-1") for key, value in scope.get("headers", []) if key == name]


def bearer_token(values: list[str]) -> str | None:
    """The token of exactly one `Authorization: Bearer <token>` header, else None."""
    if len(values) != 1:
        return None
    scheme, _, rest = values[0].strip().partition(" ")
    token = rest.strip()
    if scheme.lower() != BEARER.lower() or not token or " " in token:
        return None
    return token


class McpGate:
    def __init__(
        self,
        settings: Settings,
        *,
        auth_enabled: bool,
        failures: LoginLimiter,
        trusted: Networks,
    ) -> None:
        self.auth_enabled = auth_enabled
        self.failures = failures
        self.trusted = trusted
        self.rate_per_min = settings.mcp_rate_per_min
        self.origins = frozenset(settings.mcp_allowed_origins)
        self.rate = SlidingWindowLimiter()

    def _origin_ok(self, scope: Scope) -> bool:
        values = _values(scope, b"origin")
        if not values:
            return True  # not a browser (CLI, desktop app, server)
        return len(values) == 1 and values[0].strip().lower().rstrip("/") in self.origins

    def authorize(self, scope: Scope) -> GateResult:
        """Blocking (reads the database): run it in a worker thread."""
        # Imported here: `auth` imports this module's `is_mcp_path` for its dispatch.
        from ..auth import client_ip

        if not self._origin_ok(scope):
            return _refuse(403, "origin not allowed")
        app = scope.get("app")
        state = getattr(app, "state", None)
        maker: sessionmaker[Session] | None = getattr(state, "sessionmaker", None)
        accounts: Accounts | None = getattr(state, "accounts", None)
        if maker is None or accounts is None:
            return _refuse(503, "starting up", **{"Retry-After": "1"})
        ip = client_ip(scope, self.trusted)
        locked = self.failures.lockout_remaining(ip)

        header = _values(scope, b"authorization")
        if not header and not self.auth_enabled:
            return self._open(accounts)  # nothing to guess: the lockout does not apply
        if not header:
            # No credential offered: not a guess, not counted.
            return _locked(locked) if locked > 0 else _unauthorized()
        # The token is looked up even while the address is locked out: a valid one is served
        # (so a stranger who burns the shared address's budget, behind a proxy that hides
        # the real client, cannot shut the owner out); only a token that does not verify is
        # refused with 429, and it is not counted further.
        token = bearer_token(header)
        verified = tokens.verify_token(maker, token) if token else None
        record = accounts.get(verified.owner_id) if verified else None
        if verified is None or record is None or record.disabled:
            if locked > 0:
                return _locked(locked)
            locked = self.failures.record_failure(ip)
            return _locked(locked) if locked > 0 else _unauthorized()
        # Per user, not per token: minting more tokens does not buy more budget.
        wait = self.rate.retry_after(f"user:{verified.owner_id}", self.rate_per_min)
        if wait > 0:
            return _refuse(429, "rate limit exceeded", **{"Retry-After": str(int(wait) + 1)})
        tokens.touch_token(maker, verified)
        return GateResult(
            user=CurrentUser(record.id, record.name, record.email, record.role, "token")
        )

    def _open(self, accounts: Accounts) -> GateResult:
        """No sign-in configured: the owner user, rate limited as one client."""
        record = accounts.get(accounts.owner_id())
        if record is None or record.disabled:
            return _unauthorized()
        wait = self.rate.retry_after(f"user:{record.id}", self.rate_per_min)
        if wait > 0:
            return _refuse(429, "rate limit exceeded", **{"Retry-After": str(int(wait) + 1)})
        return GateResult(
            user=CurrentUser(record.id, record.name, record.email, record.role, "open")
        )
