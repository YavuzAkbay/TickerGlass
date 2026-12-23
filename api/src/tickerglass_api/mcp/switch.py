"""Turning the MCP server on and off while the app runs (Settings -> MCP).

The choice is stored in `app_meta` (never exported) and wins over `MCP_ENABLED`, which is the
default until something was chosen. Off, `/api/mcp` answers 404 and the SDK is not running (nor
even imported, when it was never on).
"""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from sqlalchemy import Engine
from sqlalchemy.orm import Session
from starlette.types import Receive, Scope, Send

from ..models import AppMeta

if TYPE_CHECKING:
    from fastapi import FastAPI

    from .server import McpRuntime

log = logging.getLogger("tickerglass.mcp")

CONFIG_KEY = "mcp_config"


def load_enabled(engine: Engine, default: bool) -> bool:
    with Session(engine) as session:
        row = session.get(AppMeta, CONFIG_KEY)
        value = None if row is None else row.value
    enabled = value.get("enabled") if isinstance(value, dict) else None
    return enabled if isinstance(enabled, bool) else default


def save_enabled(engine: Engine, enabled: bool) -> None:
    value = {"enabled": enabled}
    with Session(engine) as session, session.begin():
        row = session.get(AppMeta, CONFIG_KEY)
        now = datetime.now(UTC)
        if row is None:
            session.add(AppMeta(key=CONFIG_KEY, value=value, updated_at=now))
        else:
            row.value = value
            row.updated_at = now


class McpSwitch:
    """Runs one `McpRuntime` while on; `app.state.mcp` is that runtime, or None."""

    def __init__(self, app: FastAPI) -> None:
        self._app = app
        self._lock = asyncio.Lock()
        self._task: asyncio.Task[None] | None = None
        self._stop = asyncio.Event()

    async def set(self, enabled: bool) -> None:
        async with self._lock:
            if enabled == (self._app.state.mcp is not None):
                return
            if enabled:
                await self._start()
            else:
                await self._end()

    async def _start(self) -> None:
        # Imported here: the SDK is only loaded once the endpoint is on. A new runtime each time
        # (a session manager runs once).
        from .server import McpRuntime

        runtime = McpRuntime(self._app)
        ready = asyncio.Event()
        stop = self._stop = asyncio.Event()
        task = asyncio.create_task(self._run(runtime, ready, stop), name="mcp")
        waiting = asyncio.create_task(ready.wait())
        await asyncio.wait({task, waiting}, return_when=asyncio.FIRST_COMPLETED)
        if not ready.is_set():
            waiting.cancel()
            await task  # raises what went wrong
            raise RuntimeError("the MCP server did not start")
        self._task = task
        self._app.state.mcp = runtime

    @staticmethod
    async def _run(runtime: McpRuntime, ready: asyncio.Event, stop: asyncio.Event) -> None:
        # The manager must be entered and left by the same task.
        async with runtime.run():
            ready.set()
            await stop.wait()

    async def _end(self) -> None:
        self._app.state.mcp = None  # new requests are refused from here on
        self._stop.set()
        task, self._task = self._task, None
        if task is not None:
            try:
                await task
            except Exception:
                log.exception("the MCP server did not stop cleanly")


class LazyEndpoint:
    """The ASGI route at `/api/mcp`; `AuthMiddleware` lets nothing through to it while off."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        from .server import McpEndpoint

        await McpEndpoint()(scope, receive, send)
