"""Order flow (docs/design/order-flow.md): the `/ws/flow` socket and the `/api/orderflow`
routes. The stock source routes are in `orderflow_sources.py`."""

import asyncio
import json
import time
from typing import Annotated, Any, Literal

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..accounts import CurrentUser
from ..deps import AdminDep, UserDep
from ..live import KICK_FRAME
from ..providers.crypto.base import canonical_symbol
from ..services.orderflow.config import MAX_RECORD
from ..services.orderflow.history import FlowError, History
from ..services.orderflow.hub import CHANNELS, FlowClient, FlowHub, error_frame
from ..services.orderflow.venues import VENUE_IDS
from ._symbol import SymbolParam, clean_symbol

router = APIRouter(prefix="/orderflow", tags=["orderflow"])
ws_router = APIRouter(tags=["orderflow"])

MAX_FRAME_CHARS = 4096
MAX_BYTES_LIMIT = 10**12


def get_flow(request: Request) -> FlowHub:
    hub: FlowHub = request.app.state.orderflow
    return hub


FlowDep = Annotated[FlowHub, Depends(get_flow)]


# -- socket ------------------------------------------------------------------------------


def _handle(hub: FlowHub, client: FlowClient, text: str) -> None:
    if len(text) > MAX_FRAME_CHARS:
        raise ValueError("frame too large")
    try:
        msg = json.loads(text)
    except (json.JSONDecodeError, RecursionError) as exc:
        raise ValueError("invalid JSON") from exc
    if not isinstance(msg, dict):
        raise ValueError("frame must be a JSON object")
    op = msg.get("op")
    if op == "ping":
        client.send({"type": "pong"})
        return
    if op not in ("subscribe", "unsubscribe"):
        raise ValueError("unknown op")
    symbol = clean_symbol(msg.get("symbol")).upper()
    if op == "unsubscribe":
        hub.unsubscribe(client, symbol)
        return
    channels = msg.get("channels", list(CHANNELS))
    if not isinstance(channels, list) or not all(c in CHANNELS for c in channels):
        raise ValueError(f"'channels' must be a list of {', '.join(CHANNELS)}")
    step = msg.get("step")
    if step is not None:
        if isinstance(step, bool) or not isinstance(step, int | float):
            raise ValueError("'step' must be a positive number or null")
        # The range first: a huge whole number does not fit a float.
        if not 1e-8 <= step <= 1e9:
            raise ValueError("'step' must be a positive number or null")
        step = float(step)
    levels = msg.get("levels", 25)
    if isinstance(levels, bool) or not isinstance(levels, int) or not 5 <= levels <= 200:
        raise ValueError("'levels' must be a whole number from 5 to 200")
    hub.subscribe(client, symbol, frozenset(channels), step, levels)


async def _reader(ws: WebSocket, hub: FlowHub, client: FlowClient) -> None:
    while True:
        text = await ws.receive_text()
        try:
            _handle(hub, client, text)
        except ValueError as exc:
            client.send(error_frame("bad_request", str(exc)))


async def _writer(ws: WebSocket, client: FlowClient) -> None:
    while True:
        await client.wake.wait()
        for frame in client.drain():
            if frame is KICK_FRAME:
                await ws.close(code=4401)
                return
            await ws.send_text(json.dumps(frame, separators=(",", ":")))


@ws_router.websocket("/ws/flow")
async def flow_ws(ws: WebSocket) -> None:
    who: CurrentUser | None = ws.scope.get("state", {}).get("user")
    if who is None or who.is_system:  # the alerts service has no use for order flow
        await ws.close(code=4401)
        return
    hub: FlowHub = ws.app.state.orderflow
    await ws.accept()
    if not hub.admits(who):
        await ws.send_text(
            json.dumps(error_frame("too_many_sockets", "Too many order flow connections open"))
        )
        await ws.close(code=4429)
        return
    client = hub.register(who)
    try:
        async with asyncio.TaskGroup() as tg:
            tg.create_task(_reader(ws, hub, client))
            tg.create_task(_writer(ws, client))
    except* WebSocketDisconnect:
        pass
    finally:
        hub.unregister(client)


# -- history -----------------------------------------------------------------------------


@router.get("/bars", response_model=None)
async def bars(
    request: Request,
    response: Response,
    who: UserDep,
    symbol: SymbolParam,
    interval: Annotated[str, Query(min_length=2, max_length=8)],
    start: Annotated[int, Query(alias="from", ge=0, le=10**11)],
    end: Annotated[int | None, Query(alias="to", ge=0, le=10**11)] = None,
    venues: Literal["all", "binance"] = "all",
    levels: Literal[0, 1] | str = "0",
    step: Annotated[float | None, Query(ge=1e-8, le=1e9)] = None,
) -> dict[str, Any] | JSONResponse:
    if str(levels) not in ("0", "1"):
        raise HTTPException(422, "'levels' must be 0 or 1")
    history: History = request.app.state.orderflow_history
    response.headers["Cache-Control"] = "no-store"  # a `pending` answer is not the last word
    try:
        return await history.bars(
            who,
            symbol,
            interval,
            start,
            int(time.time()) if end is None else end,
            venues=venues,
            levels=str(levels) == "1",
            step=step,
        )
    except FlowError as exc:
        return JSONResponse({"detail": str(exc), "code": exc.code}, status_code=exc.status)


# -- settings ----------------------------------------------------------------------------


class SettingsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    venues: dict[str, bool] | None = None
    max_bytes: int | None = Field(None, alias="maxBytes", ge=0, le=MAX_BYTES_LIMIT)
    #: Null keeps until the size limit (absent: unchanged).
    keep_days: int | None = Field(None, alias="keepDays", ge=1, le=3650)
    record: list[str] | None = None

    @field_validator("venues")
    @classmethod
    def _known(cls, value: dict[str, bool] | None) -> dict[str, bool] | None:
        if value and set(value) - set(VENUE_IDS):
            raise ValueError(f"venues are {', '.join(VENUE_IDS)}")
        return value

    @field_validator("record")
    @classmethod
    def _pairs(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        out: list[str] = []
        for item in value:
            symbol = canonical_symbol(item) if len(item) <= 32 else None
            if symbol is None:
                raise ValueError("only crypto pairs such as BTC-USD can be recorded")
            if symbol not in out:
                out.append(symbol)
        if len(out) > MAX_RECORD:
            raise ValueError(f"at most {MAX_RECORD} symbols can be recorded")
        return out


def _state(hub: FlowHub, venue: str) -> str | None:
    if not hub.config.enabled(venue):
        return "off"
    states = {s.state() for s in hub.sessions.values() if s.venue_id == venue}
    for state in ("live", "stale", "connecting", "unavailable"):
        if state in states:
            return state
    return None


async def _settings(hub: FlowHub, who: CurrentUser) -> dict[str, Any]:
    usage = await asyncio.to_thread(hub.store.usage)
    used = 0
    source = hub.sources.active
    markets: dict[str, dict[str, Any]] = {}
    rates: dict[str, float] = {}
    first: int | None = None
    last: int | None = None
    for row in usage:
        # Which stocks someone else watches is theirs: not in any number here either.
        hidden = row.source != "crypto" and not (
            source is not None and source.id == row.source and source.visible_to(who)
        )
        if hidden:
            continue
        used += row.bytes
        first = row.first if first is None else min(first, row.first)
        last = row.last if last is None else max(last, row.last)
        symbol = row.symbol
        if row.source == "crypto":
            base, _, quote = symbol.partition("-")
            symbol = f"{base}-USD" if quote in ("USDT", "USDC") else symbol
        item = markets.setdefault(
            symbol, {"symbol": symbol, "bytes": 0, "from": row.first, "to": row.last}
        )
        item["bytes"] += row.bytes
        item["from"] = min(item["from"], row.first)
        item["to"] = max(item["to"], row.last)
        # Per exchange, so that a long history of one does not water down the others.
        if row.minutes >= 10:
            rates[symbol] = rates.get(symbol, 0.0) + row.bytes / row.minutes * 1440
    for symbol, item in markets.items():
        item["bytesPerDay"] = round(rates[symbol]) if symbol in rates else None
    return {
        "venues": [
            {
                "id": v,
                "name": hub.venues[v].name,
                "enabled": hub.config.enabled(v),
                "state": _state(hub, v),
            }
            for v in VENUE_IDS
        ],
        "storage": {
            "maxBytes": hub.config.max_bytes,
            "keepDays": hub.config.keep_days,
            "record": list(hub.config.record),
            "usedBytes": used,
            "oldest": first,
            "newest": last,
            "symbols": sorted(markets.values(), key=lambda m: -m["bytes"]),
        },
    }


@router.get("/settings")
async def get_settings(who: UserDep, hub: FlowDep) -> dict[str, Any]:
    return await _settings(hub, who)


@router.put("/settings")
async def put_settings(body: SettingsBody, who: AdminDep, hub: FlowDep) -> dict[str, Any]:
    changes: dict[str, Any] = {}
    for name, key in (("venues", "venues"), ("max_bytes", "maxBytes"), ("record", "record")):
        value = getattr(body, name)
        if value is not None:
            changes[key] = value
    if "keep_days" in body.model_fields_set:
        changes["keepDays"] = body.keep_days
    if changes:
        await hub.update_config(changes)
    return await _settings(hub, who)


@router.delete("/history", status_code=204)
async def delete_history(_: AdminDep, hub: FlowDep) -> None:
    await hub.delete_history()
