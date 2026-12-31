"""The browser login of Schwab and TradeStation: the authorize address, the pasted redirect, and
access tokens refreshed early and saved before they are used."""

import asyncio
import json
import threading
import urllib.parse
from typing import Any, Protocol

from pydantic import BaseModel

from .common import ConnectorSource, SourceError, Transports

#: Refresh an access token this long before it ends.
EARLY_S = 180.0
#: A login is "expiring" this long before it ends.
EXPIRING_S = 86400.0


class TokenStore(Protocol):
    def read(self) -> dict[str, Any] | None: ...

    def write(self, tokens: dict[str, Any]) -> None:
        """Replace the saved tokens in one step."""


def pasted_code(redirect: str, callback: str) -> tuple[str, str]:
    """(code, state) of the pasted address, which must be the callback address."""
    wrong = SourceError(
        "Paste the whole address of the page you landed on after logging in.", code="bad_redirect"
    )
    try:
        given, wanted = urllib.parse.urlsplit(redirect.strip()), urllib.parse.urlsplit(callback)
        same = (
            given.scheme == wanted.scheme
            and given.hostname == wanted.hostname
            and given.port == wanted.port
            and (given.path or "/") == (wanted.path or "/")
            and "@" not in given.netloc
        )
        query = dict(urllib.parse.parse_qsl(given.query))
    except ValueError:
        raise wrong from None
    if not same:
        raise wrong
    if "error" in query:
        raise SourceError("The login was refused. Open the login page again.", code="refused")
    if not query.get("code") or not query.get("state"):
        raise wrong
    return query["code"], query["state"]


class OAuthSource(ConnectorSource):
    token_url: str
    authorize_base: str

    def __init__(self, config: BaseModel, transports: Transports, tokens: TokenStore) -> None:
        super().__init__(config, transports)
        self.tokens = tokens
        self._token_lock = threading.Lock()

    # -- what a subclass says -------------------------------------------------

    def keys(self) -> tuple[str, str]:
        """(client id, client secret)."""
        raise NotImplementedError

    def callback(self) -> str:
        raise NotImplementedError

    def authorize_params(self) -> dict[str, str]:
        return {}

    def token_request(self, grant: dict[str, str]) -> tuple[dict[str, str], dict[str, str]]:
        """(headers, form) of a token request."""
        raise NotImplementedError

    def login_ends(self, previous: dict[str, Any] | None, answer: dict[str, Any]) -> float | None:
        """When the user has to log in again (epoch seconds), None if unknown or never."""
        raise NotImplementedError

    # -- login ----------------------------------------------------------------

    def authorize_url(self, state: str) -> str:
        query = {
            "response_type": "code",
            "client_id": self.keys()[0],
            "redirect_uri": self.callback(),
            "state": state,
            **self.authorize_params(),
        }
        return (
            f"{self.authorize_base}?{urllib.parse.urlencode(query, quote_via=urllib.parse.quote)}"
        )

    def login_state(self) -> tuple[str, int | None]:
        tokens = self.tokens.read()
        if not tokens:
            return "needed", None
        ends = tokens.get("login_ends")
        at = int(ends) if ends is not None else None
        now = self.t.now()
        if tokens.get("dead") or (ends is not None and now >= ends):
            return "expired", at
        if ends is not None and ends - now < EXPIRING_S:
            return "expiring", at
        return "ok", at

    def _request(self, grant: dict[str, str]) -> tuple[int, dict[str, Any]]:
        headers, form = self.token_request(grant)
        headers = {
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
            **headers,
        }
        try:
            status, _, body = self.t.send(
                self.token_url, headers, 6.0, urllib.parse.urlencode(form).encode()
            )
            answer = json.loads(body) if body else {}
        except (OSError, ValueError):
            raise SourceError(f"{self.name} cannot be reached.", code="unreachable") from None
        return status, answer if isinstance(answer, dict) else {}

    def _keep(self, previous: dict[str, Any] | None, answer: dict[str, Any]) -> dict[str, Any]:
        access = answer.get("access_token")
        refresh = answer.get("refresh_token") or (previous or {}).get("refresh")
        if not isinstance(access, str) or not isinstance(refresh, str):
            raise SourceError(f"{self.name} did not give a usable login.", code="bad_answer")
        lasts = answer.get("expires_in")
        lasts = float(lasts) if isinstance(lasts, int | float) else 600.0
        return {
            "access": access,
            "refresh": refresh,
            "access_ends": self.t.now() + lasts,
            "login_ends": self.login_ends(previous, answer),
        }

    def exchange(self, code: str) -> dict[str, Any]:
        """The tokens for a fresh login code (blocking). Not saved."""
        status, answer = self._request(
            {"grant_type": "authorization_code", "code": code, "redirect_uri": self.callback()}
        )
        if status != 200:
            raise SourceError(
                f"{self.name} refused the login. The code lasts only seconds: log in again and "
                "paste the address right away. Also check the key and secret.",
                code="refused",
            )
        return self._keep(None, answer)

    # -- tokens ---------------------------------------------------------------

    def _expired(self) -> SourceError:
        return SourceError(
            f"Your {self.name} login has ended. Log in again in Settings.",
            fatal=True,
            code="login_expired",
        )

    def _access(self, stale: str | None) -> str:
        with self._token_lock:
            tokens = self.tokens.read()
            if not tokens:
                raise SourceError(
                    f"Log in to {self.name} in Settings.", fatal=True, code="login_needed"
                )
            if tokens.get("dead"):
                raise self._expired()
            ends = tokens.get("login_ends")
            if ends is not None and self.t.now() >= ends:
                raise self._expired()
            if tokens["access"] != stale and tokens["access_ends"] - self.t.now() > EARLY_S:
                return str(tokens["access"])
            status, answer = self._request(
                {"grant_type": "refresh_token", "refresh_token": tokens["refresh"]}
            )
            if status in (400, 401):
                self.tokens.write({**tokens, "dead": True})
                raise self._expired()
            if status != 200:
                raise SourceError(f"{self.name} could not renew the login.", code="refresh_failed")
            fresh = self._keep(tokens, answer)
            self.tokens.write(fresh)
            return str(fresh["access"])

    async def access_token(self, stale: str | None = None) -> str:
        """A usable access token. `stale`: one the upstream just rejected. Runs in a thread, so
        a cancelled stream does not lose a renewed token before it is saved."""
        return await asyncio.to_thread(self._access, stale)
