"""`/ws/flow` and `/api/orderflow`: the protocol and its limits, sign-in, bars merged from every
history source, settings, and who sees an unshared stock source."""

import asyncio
import json
import time
from collections.abc import Callable, Iterator
from functools import partial
from typing import Any

import pytest
from fastapi.testclient import TestClient
from multiuser import Multi, owner_id
from orderflow_fake import FakeRest, VenueNet, bitstamp_book
from starlette.websockets import WebSocketDisconnect
from test_desktop_guard import HOST, make_desktop  # noqa: F401
from test_orderflow_hub import ADMIN, FakeSource

import tickerglass_api.app as app_module
from tickerglass_api.services.orderflow.history import FlowError
from tickerglass_api.services.orderflow.hub import FlowHub
from tickerglass_api.services.orderflow.recorder import Minute
from tickerglass_api.static_web import is_reserved


class World:
    def __init__(self) -> None:
        self.net = VenueNet()
        self.rest = FakeRest()


@pytest.fixture
def world(monkeypatch: pytest.MonkeyPatch) -> World:
    out = World()
    monkeypatch.setattr(app_module, "FlowHub", partial(FlowHub, connect=out.net, send=out.rest))
    return out


@pytest.fixture
def api(world: World, client: TestClient) -> Iterator[TestClient]:
    yield client


def read(ws: Any, kind: str, where: Callable[[Any], bool] = lambda f: True) -> Any:
    for _ in range(200):
        frame = ws.receive_json()
        if frame["type"] == kind and where(frame):
            return frame
    raise AssertionError(f"no {kind} frame")


def test_socket_protocol_and_limits(world: World, api: TestClient) -> None:
    with api.websocket_connect("/ws/flow") as ws:
        ws.send_json({"op": "ping"})
        assert ws.receive_json() == {"type": "pong"}
        for bad in (
            "nope",
            "[]",
            json.dumps({"op": "what"}),
            json.dumps({"op": "subscribe"}),
            json.dumps({"op": "subscribe", "symbol": "BTC-USD", "levels": 4}),
            json.dumps({"op": "subscribe", "symbol": "BTC-USD", "levels": 201}),
            json.dumps({"op": "subscribe", "symbol": "BTC-USD", "step": -1}),
            json.dumps({"op": "subscribe", "symbol": "BTC-USD", "channels": ["x"]}),
            "x" * 5000,
        ):
            ws.send_text(bad)
            assert read(ws, "error")["code"] == "bad_request"
        ws.send_json({"op": "subscribe", "symbol": "btc-usd", "channels": ["book", "trades"]})
        status = read(ws, "status")
        assert status["kind"] == "crypto" and status["symbol"] == "BTC-USD"
        assert [v["id"] for v in status["venues"]] == [
            "binance",
            "coinbase",
            "kraken",
            "okx",
            "bybit",
            "bitstamp",
        ]
        assert read(ws, "trades")["snapshot"] is True
        deadline = time.time() + 5
        while not world.net.up("bitstamp") and time.time() < deadline:
            time.sleep(0.01)
        api.portal.call(world.net.conn("bitstamp").feed, bitstamp_book([(100, 1)], [(101, 1)]))  # type: ignore[union-attr]
        book = read(ws, "book", lambda f: "bitstamp" in f["venues"])
        assert book["asks"][0][1] >= 1 and book["step"] > 0
        for symbol in ("ETH-USD", "AAPL", "MSFT"):
            ws.send_json({"op": "subscribe", "symbol": symbol})
        assert read(ws, "status", lambda f: f["symbol"] == "AAPL")["reason"] == "no_source"
        ws.send_json({"op": "subscribe", "symbol": "TSLA"})
        assert read(ws, "error")["code"] == "too_many_symbols"
        ws.send_json({"op": "unsubscribe", "symbol": "MSFT"})
        ws.send_json({"op": "subscribe", "symbol": "TSLA"})
        assert read(ws, "status", lambda f: f["symbol"] == "TSLA")["kind"] == "none"


def test_sign_in_is_required_and_kick_closes(world: World, multi: Multi) -> None:
    with pytest.raises(WebSocketDisconnect) as refused, multi.root.websocket_connect("/ws/flow"):
        pass
    assert refused.value.code == 4401
    token = {"x-alerts-token": "svc-token-0123456789abcdef0123456789abcdef"}
    with (
        pytest.raises(WebSocketDisconnect),
        multi.root.websocket_connect("/ws/flow", headers=token),
    ):
        pass
    for path in (
        "/api/orderflow/settings",
        "/api/orderflow/bars?symbol=BTC-USD&interval=1m&from=0",
    ):
        assert multi.new_client().get(path).status_code == 401
    assert multi.alice.get("/api/orderflow/settings").status_code == 200
    assert multi.alice.put("/api/orderflow/settings", json={}).status_code == 403
    assert multi.alice.delete("/api/orderflow/history").status_code == 403
    assert multi.owner.delete("/api/orderflow/history").status_code == 204

    with multi.root.websocket_connect("/ws/flow", headers=multi.cookie_header(multi.alice)) as ws:
        ws.send_json({"op": "ping"})
        assert ws.receive_json()["type"] == "pong"
        assert multi.owner.delete(f"/api/users/{multi.ids['alice']}").status_code == 204
        with pytest.raises(WebSocketDisconnect) as gone:
            ws.receive_json()
        assert gone.value.code == 4401


def test_settings_roundtrip_and_validation(api: TestClient) -> None:
    body = api.get("/api/orderflow/settings").json()
    assert body["storage"]["maxBytes"] == 500 * 1024 * 1024
    assert body["storage"]["record"] == [] and body["storage"]["usedBytes"] == 0
    assert all(v["enabled"] and v["state"] is None for v in body["venues"])
    res = api.put(
        "/api/orderflow/settings",
        json={"venues": {"bybit": False}, "maxBytes": 1000, "keepDays": 7, "record": ["btc/usd"]},
    )
    assert res.status_code == 200, res.text
    storage = res.json()["storage"]
    assert (storage["maxBytes"], storage["keepDays"], storage["record"]) == (1000, 7, ["BTC-USD"])
    assert next(v for v in res.json()["venues"] if v["id"] == "bybit")["state"] == "off"
    assert (
        api.put("/api/orderflow/settings", json={"keepDays": None}).json()["storage"]["keepDays"]
        is None
    )
    for bad in (
        {"record": ["AAPL"]},
        {"record": [f"C{i}-USD" for i in range(6)]},
        {"venues": {"nope": True}},
        {"maxBytes": -1},
        {"other": 1},
    ):
        assert api.put("/api/orderflow/settings", json=bad).status_code == 422, bad


def get_bars(client: TestClient, symbol: str, interval: str, start: int, **extra: Any) -> Any:
    return client.get(
        "/api/orderflow/bars",
        params={"symbol": symbol, "interval": interval, "from": start, **extra},
    )


def test_bars_merge_saved_rest_and_klines(world: World, api: TestClient) -> None:
    now = int(time.time())
    hour = now // 3600 * 3600
    old = hour - 5 * 3600
    world.rest.unlisted |= {("coinbase", "BTC", "USDT")}
    # Binance: an old hour from klines only.
    world.rest.klines = [
        [t * 1000, "1", "1", "1", "1", "10", 0, "0", 0, "4", "0", "0"]
        for t in range(old, old + 3600, 60)
    ] + [[old * 1000, "1", "1", "1", "1", "10", 0, "0", 0, "4", "0", "0"]]
    world.rest.klines = [world.rest.klines[-1]]
    hub: FlowHub = api.app.state.orderflow  # type: ignore[attr-defined]
    saved = Minute(old + 60, buy=2, sell=1, trades=2, step=1, levels={100: [2, 1]}, complete=True)
    hub.store.write([(("crypto", "BTC-USD", "kraken"), saved)], 10**9)
    # Coinbase's REST trades, two minutes ago.
    at = (now // 60 - 2) * 60_000 + 5_000
    world.rest.trades["coinbase"] = [(at, 100.0, 3.0, 1), (at - 200_000, 100.0, 5.0, -1)]

    body = get_bars(api, "BTC-USD", "1h", old, levels=1).json()
    venues = body["venues"]
    assert venues == ["binance", "coinbase", "kraken", "okx", "bybit", "bitstamp"]
    assert body["t"] == sorted(body["t"]) and body["t"][0] == old
    bit = {v: 1 << i for i, v in enumerate(venues)}
    assert body["coverage"][0] == bit["binance"] | bit["kraken"]
    assert (body["buy"][0], body["sell"][0], body["partial"][0]) == (4 + 2, 6 + 1, 1)
    assert body["levels"]["rows"][0] == [[100, 2, 1]]
    assert body["levelsFrom"] == old + 60
    assert sum(body["buy"][1:]) >= 3 and body["capabilities"] == {"depth": True, "trades": True}

    only = get_bars(api, "BTC-USD", "1h", old, venues="binance").json()
    assert only["venues"] == ["binance"] and only["partial"] == [0] and "levels" not in only

    calls = len(world.rest.calls)
    assert get_bars(api, "BTC-USD", "1h", old, levels=1).status_code == 200
    assert len(world.rest.calls) == calls  # upstream answers are cached


def test_bars_errors(api: TestClient) -> None:
    now = int(time.time())
    assert get_bars(api, "BTC-USD", "7y", now).status_code == 422
    assert get_bars(api, "BTC-USD", "1m", now + 10**6).status_code == 422
    assert get_bars(api, "BTC-USD", "1m", now, levels=2).status_code == 422
    for symbol in ("AAPL", "ZZZ-QQQ", "LOCAL:X"):
        res = get_bars(api, symbol, "1d", now - 86400)
        assert (res.status_code, res.json()["code"]) == (404, "no_source"), symbol
    # A very long range is cut to the newest bars.
    res = get_bars(api, "BTC-USD", "1m", 0)
    assert res.status_code == 200 and len(res.json()["t"]) <= 5000


def test_bar_times_follow_the_charts() -> None:
    from tickerglass_api.services.orderflow.history import bar_times, parse_interval

    wednesday = 1_798_675_200 + 3600 * 13  # 2026-12-30, a Wednesday
    assert parse_interval("1wk").start(wednesday) == 1_798_416_000  # Monday 28th
    assert parse_interval("1d").start(wednesday) == 1_798_675_200 - 0
    assert parse_interval("4h").start(wednesday) == 1_798_675_200 + 12 * 3600
    assert parse_interval("1M").start(wednesday) == 1_796_083_200  # 1 December
    assert parse_interval("3mo").start(wednesday) == 1_790_812_800  # 1 October
    # Stock hours start at the New York open (14:30 UTC in winter).
    assert parse_interval("1h").start(wednesday + 5400, stock=True) == 1_798_675_200 + 14.5 * 3600
    times = bar_times(parse_interval("1M"), 0, wednesday, False)
    assert times[-1] > wednesday and all(a < b for a, b in zip(times, times[1:], strict=False))


def test_unshared_source_is_only_the_owners(world: World, multi: Multi) -> None:
    hub: FlowHub = multi.root.app.state.orderflow  # type: ignore[attr-defined]
    source = FakeSource()
    source.owner_id = owner_id(hub.engine)
    hub.sources.active = source
    now = int(time.time())
    saved = Minute(now // 60 * 60 - 120, buy=2, sell=1, trades=1, step=1, complete=True)
    hub.store.write([(("databento", "AAPL", "databento"), saved)], 10**9)

    mine = get_bars(multi.owner, "AAPL", "1m", now - 600)
    assert mine.status_code == 200 and mine.json()["venues"] == ["databento"]
    assert get_bars(multi.alice, "AAPL", "1m", now - 600).status_code == 404
    symbols = multi.owner.get("/api/orderflow/settings").json()["storage"]["symbols"]
    assert [s["symbol"] for s in symbols] == ["AAPL"]
    theirs = multi.alice.get("/api/orderflow/settings").json()["storage"]
    assert theirs["symbols"] == []
    assert (theirs["usedBytes"], theirs["oldest"], theirs["newest"]) == (0, None, None)
    with multi.root.websocket_connect("/ws/flow", headers=multi.cookie_header(multi.alice)) as ws:
        ws.send_json({"op": "subscribe", "symbol": "AAPL"})
        assert read(ws, "status")["reason"] == "not_shared"
    source.shared = True
    assert get_bars(multi.alice, "AAPL", "1m", now - 600).status_code == 200
    source.capabilities = type(source.capabilities)(depth=True, trades=False)
    res = get_bars(multi.alice, "AAPL", "1m", now - 600)
    assert (res.status_code, res.json()["code"]) == (501, "no_trades")


def test_desktop_guard_and_static_web_cover_the_socket(
    world: World,
    make_desktop: Callable[..., TestClient],  # noqa: F811
) -> None:
    assert is_reserved("/ws/flow")
    desktop = make_desktop()
    with pytest.raises(WebSocketDisconnect), desktop.websocket_connect("/ws/flow", headers=HOST):
        pass
    assert desktop.get("/api/orderflow/settings", headers=HOST).status_code == 403


def test_slow_backfill_answers_pending_and_runs_once(world: World, api: TestClient) -> None:
    import threading

    release = threading.Event()
    calls: list[int] = []
    hub: FlowHub = api.app.state.orderflow  # type: ignore[attr-defined]
    api.app.state.orderflow_history.budget_s = 0.2  # type: ignore[attr-defined]
    venue = hub.venues["coinbase"]
    real = venue.recent_trades
    now = int(time.time())
    at = (now // 60 - 2) * 60_000 + 5_000
    world.rest.trades["coinbase"] = [(at, 100.0, 3.0, 1), (at - 200_000, 100.0, 5.0, -1)]

    def slow(*args: Any) -> Any:
        calls.append(1)
        release.wait(10)
        return real(*args)

    venue.recent_trades = slow  # type: ignore[method-assign]
    try:
        started = time.monotonic()
        first = get_bars(api, "BTC-USD", "1m", now - 600)
        assert time.monotonic() - started < 1.5
        assert first.headers["cache-control"] == "no-store"
        assert first.json()["pending"] is True and sum(first.json()["buy"]) == 0
        assert get_bars(api, "BTC-USD", "1m", now - 600).json()["pending"] is True
        assert len(calls) == 1  # one fetch per pair, however many ask
        release.set()
        deadline = time.time() + 5
        body = get_bars(api, "BTC-USD", "1m", now - 600).json()
        while body["pending"] and time.time() < deadline:
            body = get_bars(api, "BTC-USD", "1m", now - 600).json()
        assert body["pending"] is False and sum(body["buy"]) == 3
        again = len(calls)
        assert get_bars(api, "BTC-USD", "1m", now - 600).json()["pending"] is False
        assert len(calls) == again
    finally:
        release.set()


def test_slow_market_lists_answer_pending_and_empty(world: World, api: TestClient) -> None:
    import threading

    release = threading.Event()
    hub: FlowHub = api.app.state.orderflow  # type: ignore[attr-defined]
    api.app.state.orderflow_history.budget_s = 0.1  # type: ignore[attr-defined]
    for venue in hub.venues.values():
        real = venue.load_markets

        def slow(real: Any = real) -> Any:
            release.wait(10)
            return real()

        venue.load_markets = slow  # type: ignore[method-assign]
    try:
        response = get_bars(api, "BTC-USD", "1m", int(time.time()) - 600)
        assert response.status_code == 200
        body = response.json()
        assert body["pending"] is True and body["venues"] == []
    finally:
        release.set()


def test_old_history_is_summed_and_capped(world: World, api: TestClient) -> None:
    hub: FlowHub = api.app.state.orderflow  # type: ignore[attr-defined]
    now = int(time.time())
    day = now // 86400 * 86400
    key = ("crypto", "BTC-USD", "bitstamp")
    levels = {100: [2.0, 1.0]}
    items = [
        (key, Minute(at, buy=2, sell=1, trades=1, step=1, levels=levels, rate=1, complete=True))
        for at in (day - 3 * 86400, day - 3 * 86400 + 60, day - 30 * 86400, day - 500 * 86400)
    ]
    hub.store.write(items, 10**9)
    asked: list[bool] = []
    real = hub.store.read

    def read_spy(k: Any, start: int, end: int, levels: bool = True) -> Any:
        asked.append(levels)
        assert start >= now - 86400 - 1800  # older minutes are never loaded one by one
        return real(k, start, end, levels)

    hub.store.read = read_spy  # type: ignore[method-assign]
    body = get_bars(api, "BTC-USD", "1d", 0, to=day - 1).json()
    assert body["t"] == [day - 30 * 86400, day - 3 * 86400]  # a year at most
    assert (body["buy"], body["sell"], body["partial"]) == ([2, 4], [1, 2], [1, 1])
    assert asked and not any(asked)
    with_levels = get_bars(api, "BTC-USD", "1d", 0, to=day - 1, levels="1").json()["levels"]
    # Price levels reach a week back: the month-old bar has none.
    assert [len(r) for r in with_levels["rows"]] == [0, 1]
    assert with_levels["rows"][1][0][1:] == [4, 2]
    assert get_bars(api, "BTC-USD", "999d", 0).status_code == 200


def test_history_reads_queue_and_then_refuse(world: World, api: TestClient) -> None:
    history = api.app.state.orderflow_history  # type: ignore[attr-defined]

    async def scenario() -> None:
        running, most = 0, 0

        async def read_once() -> None:
            nonlocal running, most
            async with history._reading(ADMIN):
                running += 1
                most = max(most, running)
                await asyncio.sleep(0.005)
                running -= 1

        done = await asyncio.gather(*(read_once() for _ in range(30)), return_exceptions=True)
        refused = [e for e in done if isinstance(e, FlowError)]
        assert most == 2 and len(refused) == 6 and refused[0].status == 429
        assert not history._queued and not history._user_reads

    asyncio.run(scenario())


def test_huge_step_and_too_many_sockets(world: World, api: TestClient) -> None:
    with api.websocket_connect("/ws/flow") as ws:
        ws.send_text('{"op":"subscribe","symbol":"BTC-USD","step":1' + "0" * 400 + "}")
        assert read(ws, "error")["code"] == "bad_request"
        ws.send_json({"op": "ping"})
        assert read(ws, "pong")
    hub: FlowHub = api.app.state.orderflow  # type: ignore[attr-defined]
    hub.admits = lambda who: False  # type: ignore[method-assign]
    with api.websocket_connect("/ws/flow") as ws:
        assert ws.receive_json()["code"] == "too_many_sockets"
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 4429
