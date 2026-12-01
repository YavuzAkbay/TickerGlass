"""The MCP server (docs/design/mcp-server.md): the SDK's low-level `Server` behind its
streamable HTTP session manager, mounted on the FastAPI app at `/api/mcp`.

SDK facts this relies on (`mcp` 2.x; checked against the installed package):

- **Stateless.** `StreamableHTTPSessionManager(stateless=True, json_response=True)` builds a
  transport per request: no session id, no state to share between requests or workers, and a
  JSON body rather than an event stream. A client that opens the optional GET stream is refused
  with 405 (`McpEndpoint`): in stateless mode the SDK would hold that connection open forever.
- **Lifespan.** The manager must be running (`manager.run()`, once per instance) for requests to
  be served. The app's lifespan enters it (`McpRuntime.run`); a fresh runtime is built at each
  startup, so an app that is started twice still works.
- **Mount.** The SDK's own Starlette app is not used: `McpEndpoint` is an ASGI route at exactly
  `/api/mcp` that hands the request to `manager.handle_request`. (A `Mount` would redirect the
  bare path, and clients do not follow a redirect on POST reliably.)
- **Host / Origin protection.** The SDK's DNS-rebinding check (`TransportSecuritySettings`) is
  switched off on purpose. It validates `Host` against a fixed allow-list, which a self-hosted
  app behind nginx, a tunnel or a LAN name cannot know; it would answer 421 on every real
  deployment. The same threat is covered by `McpGate` (it checks `Origin` against
  `MCP_ALLOWED_ORIGINS` before anything else) and by the bearer token: a rebinding page cannot
  read or guess a token, and a request without one is refused.
- **Identity.** Handlers run in the request's task context, so `McpEndpoint` puts the user that
  `AuthMiddleware` named into a context variable for the duration of the request and the tools
  read it from there (`current_user`). With none set the tool call fails closed.
"""

from __future__ import annotations

import json
import logging
from contextlib import AbstractAsyncContextManager
from contextvars import ContextVar
from typing import TYPE_CHECKING, Any

import anyio.to_thread
import mcp_types as types
from mcp.server import Server
from mcp.server.context import ServerRequestContext
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from mcp.server.transport_security import TransportSecuritySettings
from pydantic import ValidationError
from starlette.responses import JSONResponse
from starlette.types import Receive, Scope, Send

from .. import __version__
from ..accounts import CurrentUser
from ..providers.base import ProviderError, RateLimited
from ..services.cache_gate import CacheRetired
from .tools import (
    BY_NAME,
    MAX_RESULT_CHARS,
    TOOLS,
    Env,
    ToolError,
    clean_json,
    input_schema,
    validation_text,
)

if TYPE_CHECKING:
    from fastapi import FastAPI

log = logging.getLogger("tickerglass.mcp")

#: The user a tool call acts for. Set by `McpEndpoint` for one request; unset = refuse.
current_user: ContextVar[CurrentUser | None] = ContextVar("mcp_current_user", default=None)

MAX_BODY_BYTES = 1024 * 1024
#: The only `CurrentUser.method` values `McpGate` produces.
MCP_METHODS = ("token", "open")

INSTRUCTIONS = (
    "Read-only access to a TickerGlass user's market data (quotes, bars, fundamentals, events, "
    "news, screener) and saved data (watchlists, alerts, notes, portfolio transactions). "
    "Nothing can be created or changed. Data is for information only, not financial advice."
)


def _error(text: str) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(text=text)], is_error=True)


def _tool_list() -> list[types.Tool]:
    return [
        types.Tool(
            name=t.name,
            title=t.title,
            description=t.description,
            input_schema=input_schema(t.args),
            annotations=types.ToolAnnotations(
                title=t.title,
                read_only_hint=True,
                destructive_hint=False,
                idempotent_hint=True,
                open_world_hint=t.open_world,
            ),
        )
        for t in TOOLS
    ]


class McpRuntime:
    """The server and its session manager for one app startup."""

    def __init__(self, app: FastAPI) -> None:
        self.app = app
        self._tools = _tool_list()
        self.server: Server[Any] = Server(
            "tickerglass",
            version=__version__,
            instructions=INSTRUCTIONS,
            on_list_tools=self._list_tools,
            on_call_tool=self._call_tool,
        )
        self.manager = StreamableHTTPSessionManager(
            app=self.server,
            json_response=True,
            stateless=True,
            # Off on purpose: see the module docstring ("Host / Origin protection").
            security_settings=TransportSecuritySettings(enable_dns_rebinding_protection=False),
            max_request_body_size=MAX_BODY_BYTES,
        )

    def run(self) -> AbstractAsyncContextManager[None]:
        """Keep this open while the app serves (the app's lifespan does)."""
        return self.manager.run()

    async def _list_tools(
        self, _: ServerRequestContext[Any], __: types.PaginatedRequestParams | None
    ) -> types.ListToolsResult:
        return types.ListToolsResult(tools=self._tools)

    async def _call_tool(
        self, _: ServerRequestContext[Any], params: types.CallToolRequestParams
    ) -> types.CallToolResult:
        user = current_user.get()
        if user is None or user.is_system or user.method not in MCP_METHODS:
            return _error("not authenticated")  # fail closed: never a system or unscoped run
        tool = BY_NAME.get(params.name)
        if tool is None:
            return _error(f"unknown tool: {params.name[:80]}")
        try:
            args = tool.args.model_validate(params.arguments or {})
        except ValidationError as exc:
            return _error(validation_text(exc))
        env = Env(self.app, user)
        try:
            result = await anyio.to_thread.run_sync(tool.run, env, args)
            data = clean_json(result)
        except ToolError as exc:
            return _error(str(exc))
        except RateLimited as exc:
            return _error(
                f"{exc} (the data provider is rate limited; retry in ~{exc.retry_after}s)"
            )
        except ProviderError as exc:
            return _error(str(exc) or type(exc).__name__)
        except CacheRetired:
            return _error("the data source was switched while this ran; retry")
        except Exception:
            log.exception("MCP tool %s failed", tool.name)
            return _error("internal error")
        text = json.dumps(data, separators=(",", ":"), ensure_ascii=False)
        if len(text) > MAX_RESULT_CHARS:
            return _error(f"the result is too large ({len(text)} characters); ask for less")
        return types.CallToolResult(content=[types.TextContent(text=text)], structured_content=data)


class McpEndpoint:
    """The ASGI route at `/api/mcp`. `AuthMiddleware` (`McpGate`) has already authenticated the
    request and stored the user in `scope["state"]`; this hands it to the session manager with
    that user as `current_user`."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return
        if scope.get("method") != "POST":
            # No server-to-client stream and no sessions to end: GET and DELETE are not served.
            response = JSONResponse(
                {"detail": "method not allowed"}, status_code=405, headers={"Allow": "POST"}
            )
            await response(scope, receive, send)
            return
        user: CurrentUser | None = scope.get("state", {}).get("user")
        runtime: McpRuntime | None = getattr(scope["app"].state, "mcp", None)
        # Defence in depth: the gate only ever names a bearer-token user (or the owner in open
        # mode). A user from any other method (a cookie, a proxy header) is refused here too.
        if user is None or user.is_system or user.method not in MCP_METHODS:
            response = JSONResponse({"detail": "unauthorized"}, status_code=401)
            await response(scope, receive, send)
            return
        if runtime is None:
            response = JSONResponse(
                {"detail": "starting up"}, status_code=503, headers={"Retry-After": "1"}
            )
            await response(scope, receive, send)
            return
        marker = current_user.set(user)
        try:
            await runtime.manager.handle_request(scope, receive, send)
        finally:
            current_user.reset(marker)
