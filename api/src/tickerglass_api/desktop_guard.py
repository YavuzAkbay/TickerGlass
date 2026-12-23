"""Desktop mode: a loopback-only API for the desktop shell (`TG_DESKTOP=1`).

The shell starts the API on 127.0.0.1 and points its webview at it, so `/api`, `/ws` and cookies
are same-origin. Anything else on the machine (another local app, a web page doing DNS
rebinding, another user's browser tab) can reach that port too, so this pure ASGI middleware
(HTTP and WebSocket) checks every request:

- `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (anti DNS rebinding), else 403.
  Applies to everything, `/api/health` included.
- `GET`/`HEAD /api/health` then pass without a credential (the shell polls it before it has one).
- `GET /__desktop_boot?t=<token>` trades the per-launch token for the `tg_desktop` cookie
  (HttpOnly, SameSite=Strict, Path=/, no Secure: the origin is plain http on loopback) and
  redirects to `/`. A wrong or missing token is a 403.
- Everything else needs that cookie or an `X-TG-Desktop-Token` header (compared in constant time).
  The alerts sidecar sends the header on its HTTP calls and WebSocket handshakes
  (`services/alerts/src/ws-auth.ts`), next to its own `X-Alerts-Token`.
- `/api/mcp` with an `Authorization` header passes to `McpGate`, which takes nothing but a valid
  MCP token: AI clients on this computer have no cookie. Without that header it needs the
  desktop credential like everything else (the app has no sign-in of its own here, and the gate
  would serve the owner without a token).
- A WebSocket authenticated by the cookie must also come from an allowed `Origin`. One that
  carries the header token needs none: a browser cannot set that header, and the alerts
  service is not a browser.

The guard is the outermost middleware, ahead of CORS and the app's own optional auth
(`auth.py`), which still runs for requests that pass: the token proves the caller is the
desktop shell, not who the user is. The port is the one the server is bound to (`API_PORT=0`
is resolved by `__main__` before the app is created). The token never appears in logs
(`logredact.py` masks the boot URL's query).
"""

import hmac
from typing import cast
from urllib.parse import parse_qs

from starlette.responses import PlainTextResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from .mcp.gate import is_mcp_path

COOKIE_NAME = "tg_desktop"
HEADER_NAME = "x-tg-desktop-token"
BOOT_PATH = "/__desktop_boot"
HEALTH_PATH = "/api/health"


def _header(scope: Scope, name: bytes) -> str | None:
    headers = cast("list[tuple[bytes, bytes]]", scope.get("headers", []))
    for key, value in headers:
        if key == name:
            return value.decode("latin-1")
    return None


def _cookie(scope: Scope, name: str) -> str | None:
    raw = _header(scope, b"cookie")
    if raw is None:
        return None
    for part in raw.split(";"):
        key, _, value = part.strip().partition("=")
        if key == name:
            return value
    return None


class DesktopGuard:
    def __init__(self, app: ASGIApp, token: str, port: int) -> None:
        if port <= 0:
            raise ValueError("desktop mode needs the bound port (API_PORT=0 is resolved by main)")
        if not token:
            raise ValueError("desktop mode needs a token")
        self.app = app
        self.token = token.encode()
        self.hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        self.origins = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}

    def _matches(self, value: str | None) -> bool:
        return value is not None and hmac.compare_digest(value.encode(), self.token)

    @staticmethod
    async def _deny(scope: Scope, receive: Receive, send: Send, why: str) -> None:
        if scope["type"] == "websocket":
            # Before accept: the server answers the handshake with 403.
            await receive()
            await send({"type": "websocket.close", "code": 1008, "reason": why})
            return
        await PlainTextResponse(why, status_code=403)(scope, receive, send)

    async def _boot(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["method"] != "GET":
            await PlainTextResponse("Method Not Allowed", status_code=405)(scope, receive, send)
            return
        query = parse_qs(scope.get("query_string", b"").decode("latin-1"))
        if not self._matches((query.get("t") or [None])[0]):
            await self._deny(scope, receive, send, "forbidden")
            return
        response = Response(status_code=302, headers={"Location": "/", "Cache-Control": "no-store"})
        response.set_cookie(
            COOKIE_NAME,
            self.token.decode(),
            path="/",
            httponly=True,
            samesite="strict",
            secure=False,
        )
        await response(scope, receive, send)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        if _header(scope, b"host") not in self.hosts:
            await self._deny(scope, receive, send, "forbidden host")
            return
        path: str = scope["path"]
        is_http = scope["type"] == "http"
        if is_http and path == HEALTH_PATH and scope["method"] in ("GET", "HEAD"):
            await self.app(scope, receive, send)
            return
        if is_http and path == BOOT_PATH:
            await self._boot(scope, receive, send)
            return
        if is_http and is_mcp_path(path) and _header(scope, b"authorization") is not None:
            await self.app(scope, receive, send)
            return
        header_ok = self._matches(_header(scope, HEADER_NAME.encode()))
        cookie_ok = self._matches(_cookie(scope, COOKIE_NAME))
        if not (header_ok or cookie_ok):
            await self._deny(scope, receive, send, "forbidden")
            return
        if not is_http and not header_ok and _header(scope, b"origin") not in self.origins:
            await self._deny(scope, receive, send, "forbidden origin")
            return
        await self.app(scope, receive, send)
