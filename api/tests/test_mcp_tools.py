"""The MCP endpoint's protocol surface and tools (docs/design/mcp-server.md §4): the handshake, the
SDK's own client, every tool against the demo provider, size caps, errors as `isError`, and the
isolation of two users."""

import asyncio
import json
import re
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient
from mcp import Client
from mcp.client.streamable_http import streamable_http_client
from mcpkit import call, data, error_text, new_token, rpc
from multiuser import Multi, system_session
from sqlalchemy import update
from test_alerts import create as create_alert
from test_portfolio import mk_portfolio, post_tx
from test_screener_query import TARGET, add_fund, add_run, add_snap, add_symbol

from tickerglass_api import models as m
from tickerglass_api.app import create_app
from tickerglass_api.mcp import server as mcp_server
from tickerglass_api.mcp import tools as mcp_tools
from tickerglass_api.ownership import OwnershipError, session_owner
from tickerglass_api.providers.base import ProviderUnsupported
from tickerglass_api.providers.demo import DemoProvider
from tickerglass_api.services.screener.job import ScreenerJob
from tickerglass_api.settings import Settings

TOOL_NAMES = [
    "search_symbols",
    "get_quotes",
    "get_bars",
    "get_fundamentals",
    "get_events",
    "get_insider_trades",
    "get_sec_filings",
    "get_institutional_holders",
    "get_news",
    "screener_fields",
    "screener_scan",
    "list_watchlists",
    "list_alerts",
    "list_notes",
    "list_portfolios",
]


@pytest.fixture
def alice_token(mcp_multi: Multi) -> str:
    return new_token(mcp_multi.alice, "claude")


def run(multi: Multi, token: str, tool: str, **arguments: Any) -> dict[str, Any]:
    return call(multi.root, token, tool, **arguments)


# ----------------------------------------------------------------- protocol


def test_initialize_and_list_tools(mcp_multi: Multi, alice_token: str) -> None:
    init = rpc(
        mcp_multi.root,
        "initialize",
        {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "pytest", "version": "1"},
        },
        token=alice_token,
    )
    assert init.status_code == 200, init.text
    result = init.json()["result"]
    assert result["serverInfo"]["name"] == "tickerglass"
    assert "tools" in result["capabilities"]
    assert "not financial advice" in result["instructions"]
    assert "mcp-session-id" not in init.headers  # stateless

    listed = rpc(mcp_multi.root, "tools/list", token=alice_token).json()["result"]["tools"]
    assert [t["name"] for t in listed] == TOOL_NAMES
    for tool in listed:
        schema = tool["inputSchema"]
        assert schema["type"] == "object" and schema["additionalProperties"] is False
        assert tool["description"] and len(tool["description"]) < 600
        assert tool["annotations"]["readOnlyHint"] is True
        assert tool["annotations"]["destructiveHint"] is False
        assert "title" not in schema
    # Read-only: nothing that writes.
    assert not [n for n in TOOL_NAMES if re.match(r"(create|update|delete|set|add|remove)_", n)]
    quotes = next(t for t in listed if t["name"] == "get_quotes")
    assert quotes["inputSchema"]["properties"]["symbols"]["maxItems"] == 50
    bars = next(t for t in listed if t["name"] == "get_bars")
    assert bars["inputSchema"]["properties"]["count"]["maximum"] == 1000
    assert {"from", "to", "interval"} <= set(bars["inputSchema"]["properties"])


def test_ping_and_unknown_method(mcp_multi: Multi, alice_token: str) -> None:
    assert rpc(mcp_multi.root, "ping", token=alice_token).json()["result"] == {}
    res = rpc(mcp_multi.root, "resources/list", token=alice_token)
    assert "error" in res.json()


def test_sdk_client_over_both_handshakes(tmp_path: Path) -> None:
    """The SDK's own client against the app (in-process ASGI, the app's lifespan in the same
    loop): the 2025 `initialize` flavour and the stateless 2026 one it negotiates."""

    async def main() -> None:
        app = create_app(
            provider=DemoProvider(),
            database_url=f"sqlite:///{tmp_path}/sdk.db",
            settings_override=Settings(  # type: ignore[call-arg]
                _env_file=None, auth_password="sesame", mcp_enabled=True
            ),
        )
        async with app.router.lifespan_context(app):
            transport = httpx2.ASGITransport(app=app)
            async with httpx2.AsyncClient(transport=transport, base_url="http://test") as web:
                assert (
                    await web.post("/api/auth/login", json={"password": "sesame"})
                ).status_code == 204
                made = await web.post("/api/me/mcp-tokens", json={"name": "sdk"})
                token = made.json()["token"]
            for mode in ("legacy", "auto"):
                http = httpx2.AsyncClient(
                    transport=transport, headers={"authorization": f"Bearer {token}"}
                )
                async with http:
                    streams = streamable_http_client("http://test/api/mcp", http_client=http)
                    async with Client(streams, mode=mode) as client:
                        listed = await client.list_tools()
                        assert [t.name for t in listed.tools] == TOOL_NAMES
                        res = await client.call_tool("get_quotes", {"symbols": ["GLSS"]})
                        assert res.is_error is False
                        assert res.structured_content["quotes"][0]["symbol"] == "GLSS"
                        bad = await client.call_tool("get_quotes", {"symbols": []})
                        assert bad.is_error is True

    asyncio.run(main())


def test_unknown_tool_and_bad_arguments(mcp_multi: Multi, alice_token: str) -> None:
    assert "unknown tool" in error_text(run(mcp_multi, alice_token, "drop_tables"))
    text = error_text(run(mcp_multi, alice_token, "get_quotes", symbols=[]))
    assert text.startswith("invalid arguments") and "symbols" in text
    extra = error_text(run(mcp_multi, alice_token, "list_notes", surprise=1))
    assert "surprise" in extra
    wrong = error_text(run(mcp_multi, alice_token, "get_bars", symbol="GLSS", count="many"))
    assert "count" in wrong


def test_a_call_without_identity_fails_closed(mcp_multi: Multi) -> None:
    runtime = mcp_multi.root.app.state.mcp  # type: ignore[attr-defined]
    params = mcp_server.types.CallToolRequestParams(name="list_notes", arguments={})

    async def attempt(user: Any) -> Any:
        marker = mcp_server.current_user.set(user)
        try:
            return await runtime._call_tool(None, params)
        finally:
            mcp_server.current_user.reset(marker)

    cookie_user = mcp_server.CurrentUser(mcp_multi.ids["alice"], "Alice", None, "user", "password")
    for user in (None, mcp_server.CurrentUser.SYSTEM, cookie_user):
        result = asyncio.run(attempt(user))
        assert result.is_error is True
        assert result.content[0].text == "not authenticated"


@pytest.mark.parametrize("method", ["password", "oidc", "header", "service"])
def test_the_endpoint_refuses_a_user_the_gate_did_not_make(mcp_multi: Multi, method: str) -> None:
    """Defence in depth: only `token` / `open` users reach the session manager."""
    app = mcp_multi.root.app
    user = mcp_server.CurrentUser(mcp_multi.ids["alice"], "Alice", None, "user", method)
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}).encode()
    sent: list[dict[str, Any]] = []

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": body, "more_body": False}

    async def send(message: dict[str, Any]) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/mcp",
        "headers": [(b"content-type", b"application/json")],
        "app": app,
        "state": {"user": user},
    }
    asyncio.run(mcp_server.McpEndpoint()(scope, receive, send))
    assert sent[0]["status"] == 401


def test_tools_only_get_owner_scoped_sessions(mcp_multi: Multi) -> None:
    env = mcp_tools.Env(
        mcp_multi.root.app,
        mcp_server.CurrentUser(mcp_multi.ids["alice"], "Alice", None, "user", "token"),
    )
    with env.session() as session:
        assert session_owner(session) == mcp_multi.ids["alice"]
        assert session.info.get("all_owners") is not True
        with pytest.raises(OwnershipError):
            session.add(
                m.Note(
                    id="x",
                    text="t",
                    kind="note",
                    revision=1,
                    created_at=datetime.now(UTC),
                    updated_at=datetime.now(UTC),
                    owner_id=mcp_multi.ids["bob"],
                )
            )
            session.flush()
    source = Path(mcp_tools.__file__).read_text()
    for forbidden in ("system_session", "scope_to_system", "all_owners", "get_system_db"):
        assert forbidden not in source
    for name in ("search_symbols", "list_notes"):
        assert name in mcp_tools.BY_NAME


def test_result_size_is_capped(
    mcp_multi: Multi, alice_token: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(mcp_server, "MAX_RESULT_CHARS", 500)
    text = error_text(run(mcp_multi, alice_token, "get_bars", symbol="GLSS", count=200))
    assert "too large" in text


# -------------------------------------------------------------- market data


def test_search_symbols(mcp_multi: Multi, alice_token: str) -> None:
    out = data(run(mcp_multi, alice_token, "search_symbols", query="glass", limit=3))
    assert out["count"] == len(out["results"]) <= 3
    assert all({"symbol", "name"} <= set(r) for r in out["results"])
    assert "limit" in error_text(run(mcp_multi, alice_token, "search_symbols", query="a", limit=21))


def test_get_quotes(mcp_multi: Multi, alice_token: str) -> None:
    out = data(run(mcp_multi, alice_token, "get_quotes", symbols=["glss", "LENS", " GLSS "]))
    assert [q["symbol"] for q in out["quotes"]] == ["GLSS", "LENS"]  # deduped, upper-cased
    assert out["quotes"][0]["last"] > 0 and out["missing"] == []
    # At most 50 symbols; a malformed one is named.
    many = [f"S{i}" for i in range(51)]
    assert "symbols" in error_text(run(mcp_multi, alice_token, "get_quotes", symbols=many))
    ok = data(run(mcp_multi, alice_token, "get_quotes", symbols=many[:50]))
    assert len(ok["quotes"]) == 50
    assert "invalid symbol" in error_text(
        run(mcp_multi, alice_token, "get_quotes", symbols=["AA BB"])
    )


def test_get_bars_columns_cap_and_paging(mcp_multi: Multi, alice_token: str) -> None:
    out = data(run(mcp_multi, alice_token, "get_bars", symbol="GLSS", count=50))
    n = len(out["t"])
    assert n == out["count"] == 50
    assert all(len(out[k]) == n for k in "ohlcv")
    assert out["t"] == sorted(out["t"]) and out["interval"] == "1d"
    assert out["hasMore"] is True and out["truncated"] is True
    assert all(h >= max(o, c) for o, h, c in zip(out["o"], out["h"], out["c"], strict=True))
    # Page backwards with `to` = the oldest bar of the last page.
    older = data(run(mcp_multi, alice_token, "get_bars", symbol="GLSS", count=10, to=out["t"][0]))
    assert older["t"][-1] < out["t"][0] and len(older["t"]) == 10
    big = data(run(mcp_multi, alice_token, "get_bars", symbol="GLSS", count=1000))
    assert big["count"] == 1000 and len(json.dumps(big)) < mcp_tools.MAX_RESULT_CHARS
    assert "count" in error_text(run(mcp_multi, alice_token, "get_bars", symbol="GLSS", count=1001))
    assert "count" in error_text(run(mcp_multi, alice_token, "get_bars", symbol="GLSS", count=0))


def test_get_bars_range_and_interval(mcp_multi: Multi, alice_token: str) -> None:
    start = datetime(2026, 3, 2, tzinfo=UTC)
    out = data(
        run(
            mcp_multi,
            alice_token,
            "get_bars",
            symbol="GLSS",
            **{"from": "2026-03-02", "to": "2026-03-07T00:00:00Z"},
        )
    )
    assert out["t"] and out["t"][0] >= int(start.timestamp())
    assert out["t"][-1] < int(datetime(2026, 3, 7, tzinfo=UTC).timestamp())
    assert len(out["t"]) <= 5
    unix = data(
        run(
            mcp_multi,
            alice_token,
            "get_bars",
            symbol="GLSS",
            **{"from": int(start.timestamp())},
            to=str(int(datetime(2026, 3, 7, tzinfo=UTC).timestamp())),
        )
    )
    assert unix["t"] == out["t"]
    hourly = data(run(mcp_multi, alice_token, "get_bars", symbol="GLSS", interval="1h", count=5))
    assert hourly["interval"] == "60m" and hourly["count"] == 5
    assert "unsupported interval" in error_text(
        run(mcp_multi, alice_token, "get_bars", symbol="GLSS", interval="7m")
    )
    assert "ISO 8601" in error_text(
        run(mcp_multi, alice_token, "get_bars", symbol="GLSS", **{"from": "last tuesday"})
    )
    assert "out of range" in error_text(
        run(mcp_multi, alice_token, "get_bars", symbol="GLSS", to=10**12)
    )
    assert "invalid symbol" in error_text(run(mcp_multi, alice_token, "get_bars", symbol="A/../B"))
    assert "from_" not in json.dumps(rpc(mcp_multi.root, "tools/list", token=alice_token).json())


def test_fundamentals_events_news(mcp_multi: Multi, alice_token: str) -> None:
    fund = data(run(mcp_multi, alice_token, "get_fundamentals", symbol="glss"))
    assert fund["symbol"] == "GLSS" and fund["fundamentals"]["info"]["longName"]
    events = data(run(mcp_multi, alice_token, "get_events", symbol="GLSS"))
    assert set(events["events"]) == {"dividends", "splits", "earnings"}
    assert len(events["events"]["dividends"]) == mcp_tools.MAX_EVENTS_PER_KIND
    assert events["truncated"] is True
    times = [d["t"] for d in events["events"]["dividends"]]
    assert times == sorted(times)  # the newest forty, oldest first
    news = data(run(mcp_multi, alice_token, "get_news", symbol="GLSS", limit=5))
    assert news["symbol"] == "GLSS" and news["count"] == len(news["items"]) <= 5
    assert "limit" in error_text(run(mcp_multi, alice_token, "get_news", symbol="GLSS", limit=31))


def test_provider_problems_are_error_results(
    mcp_multi: Multi, alice_token: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def unsupported(self: DemoProvider, symbol: str) -> Any:
        raise ProviderUnsupported("fundamentals")

    monkeypatch.setattr(DemoProvider, "fundamentals", unsupported)
    text = error_text(run(mcp_multi, alice_token, "get_fundamentals", symbol="GLSS"))
    assert "does not support fundamentals" in text

    def broken(self: DemoProvider, symbol: str, limit: int) -> Any:
        raise RuntimeError("secret internals: /srv/key")

    monkeypatch.setattr(DemoProvider, "news", broken)
    text = error_text(run(mcp_multi, alice_token, "get_news", symbol="GLSS"))
    assert text == "internal error"  # unexpected failures never leak their details


# ----------------------------------------------------------------- screener


def seed_screener(multi: Multi, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ScreenerJob, "target_date", lambda self, now=None: TARGET)
    engine = multi.root.app.state.engine  # type: ignore[attr-defined]
    with system_session(engine) as s:
        for i, sym in enumerate(["AAA", "BBB", "CCC"], start=1):
            add_symbol(s, sym, 9000 + i)
        add_snap(s, "AAA", last=110.0, rsi14=72.0, prev_rsi14=68.0, cross_state=1, perf_1m=10.0)
        add_snap(s, "BBB", last=50.0, rsi14=28.0, prev_rsi14=33.0, cross_state=-1, perf_1m=-5.0)
        add_snap(s, "CCC")
        add_fund(s, "AAA", mcap=5e9, sector="Technology")
        add_run(s)
        s.commit()


def test_screener_fields_report(mcp_multi: Multi, alice_token: str) -> None:
    out = data(run(mcp_multi, alice_token, "screener_fields"))
    assert {"price", "technical", "performance"} <= set(out["categories"])
    lines = [line for ls in out["categories"].values() for line in ls]
    assert out["count"] == len(lines) and out["truncated"] is False
    rsi = next(line for line in lines if line.startswith("rsi14 "))
    assert re.fullmatch(r"rsi14 \(number\) ops [^;]+", rsi), rsi
    assert any(re.fullmatch(r"\w+ \(enum\) ops [^;]+; values [^ ]+", line) for line in lines)
    only = data(run(mcp_multi, alice_token, "screener_fields", category="price"))
    assert list(only["categories"]) == ["price"]
    none = data(run(mcp_multi, alice_token, "screener_fields", category="nope"))
    assert none["categories"] == {} and "categories:" in none["note"]


def test_screener_scan(mcp_multi: Multi, alice_token: str, monkeypatch: pytest.MonkeyPatch) -> None:
    seed_screener(mcp_multi, monkeypatch)
    out = data(
        run(
            mcp_multi,
            alice_token,
            "screener_scan",
            universe={"kind": "symbols", "symbols": ["AAA", "BBB", "CCC"]},
            filter={"op": "and", "rules": [{"field": "rsi14", "op": ">", "value": 50}]},
            sort={"field": "rsi14", "dir": "desc"},
            fields=["last", "rsi14"],
        )
    )
    assert out["total"] == 1 and [r["symbol"] for r in out["rows"]] == ["AAA"]
    assert out["rows"][0]["values"]["rsi14"] == 72.0 and out["truncated"] is False
    # Limit and truncation.
    page = data(
        run(
            mcp_multi,
            alice_token,
            "screener_scan",
            universe={"kind": "symbols", "symbols": ["AAA", "BBB", "CCC"]},
            sort={"field": "last", "dir": "desc"},
            limit=2,
        )
    )
    assert page["total"] == 3 and len(page["rows"]) == 2 and page["truncated"] is True
    assert "limit" in error_text(
        run(
            mcp_multi,
            alice_token,
            "screener_scan",
            universe={"kind": "class", "cls": "stocks"},
            limit=51,
        )
    )


def test_screener_scan_errors_are_the_apps_422_text(
    mcp_multi: Multi, alice_token: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    seed_screener(mcp_multi, monkeypatch)
    universe = {"kind": "symbols", "symbols": ["AAA"]}
    bad_field = {"op": "and", "rules": [{"field": "nope", "op": ">", "value": 1}]}
    text = error_text(
        run(mcp_multi, alice_token, "screener_scan", universe=universe, filter=bad_field)
    )
    assert text.startswith("unknown_field:") and "filter.rules[0]" in text
    # The same words the HTTP route gives.
    http = mcp_multi.alice.post(
        "/api/screener/scan", json={"universe": universe, "filter": bad_field}
    )
    assert http.status_code == 422 and http.json()["detail"]["message"] in text
    bad_op = {"op": "and", "rules": [{"field": "rsi14", "op": "contains", "value": 1}]}
    assert error_text(
        run(mcp_multi, alice_token, "screener_scan", universe=universe, filter=bad_op)
    ).startswith("bad_op")
    # A shape the model validation refuses.
    shape = error_text(run(mcp_multi, alice_token, "screener_scan", universe={"kind": "mars"}))
    assert shape.startswith("invalid arguments") and "universe" in shape
    missing = error_text(
        run(mcp_multi, alice_token, "screener_scan", universe={"kind": "watchlist", "id": "nope"})
    )
    assert "unknown_watchlist" in missing


def test_screener_watchlist_universe_is_per_user(
    mcp_multi: Multi, alice_token: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    seed_screener(mcp_multi, monkeypatch)
    made = mcp_multi.alice.post(
        "/api/watchlists",
        json={"name": "mine", "items": [{"type": "symbol", "symbol": "AAA"}]},
    )
    assert made.status_code == 201, made.text
    wid = made.json()["id"]
    mine = data(
        run(mcp_multi, alice_token, "screener_scan", universe={"kind": "watchlist", "id": wid})
    )
    assert [r["symbol"] for r in mine["rows"]] == ["AAA"]
    bob_token = new_token(mcp_multi.bob)
    text = error_text(
        run(mcp_multi, bob_token, "screener_scan", universe={"kind": "watchlist", "id": wid})
    )
    assert "unknown_watchlist" in text


# ---------------------------------------------------------------- user data


def make_user_data(client: TestClient) -> dict[str, Any]:
    """A watchlist, two alerts (one with a secret webhook), notes and a portfolio."""
    made: dict[str, Any] = {}
    wl = client.post(
        "/api/watchlists",
        json={
            "name": "Core",
            "items": [
                {"type": "symbol", "symbol": "AAPL"},
                {"type": "section", "id": "s1", "title": "Crypto"},
                {"type": "symbol", "symbol": "BTC-USD"},
            ],
        },
    )
    assert wl.status_code == 201, wl.text
    made["watchlist"] = wl.json()
    made["alert"] = create_alert(
        client,
        name="AAPL cross",
        notify={"webhook": True, "webhookUrl": "https://hooks.example/SECRET-PATH"},
    )
    made["paused"] = create_alert(client, name="Paused one", symbol="MSFT", status="paused")
    for i in range(3):
        assert (
            client.post("/api/notes", json={"text": f"note {i}", "symbol": "AAPL"}).status_code
            == 201
        )
    assert (
        client.post("/api/notes", json={"text": "long " * 1000, "kind": "journal"}).status_code
        == 201
    )
    pf = mk_portfolio(client)
    made["portfolio"] = pf
    for i in range(5):
        post_tx(client, pf["id"], time=f"2026-01-0{i + 1}T15:00:00Z", quantity=i + 1)
    return made


def test_list_watchlists(mcp_multi: Multi, alice_token: str) -> None:
    made = make_user_data(mcp_multi.alice)
    out = data(run(mcp_multi, alice_token, "list_watchlists"))
    (wl,) = out["watchlists"]
    assert wl["id"] == made["watchlist"]["id"] and wl["name"] == "Core"
    assert [i.get("symbol") or i["title"] for i in wl["items"]] == ["AAPL", "Crypto", "BTC-USD"]
    assert out["truncated"] is False


def test_list_alerts(mcp_multi: Multi, alice_token: str) -> None:
    make_user_data(mcp_multi.alice)
    out = data(run(mcp_multi, alice_token, "list_alerts"))
    assert {a["name"] for a in out["alerts"]} == {"AAPL cross", "Paused one"}
    first = next(a for a in out["alerts"] if a["name"] == "AAPL cross")
    assert first["status"] == "active" and first["condition"]["condition"]["op"] == "crossing"
    assert set(first) == {
        "id",
        "name",
        "symbol",
        "interval",
        "status",
        "statusReason",
        "message",
        "condition",
        "expiresAt",
        "fireCount",
        "lastFiredAt",
        "createdAt",
    }
    # No delivery settings, no webhook address, no owner id leave the server.
    raw = json.dumps(out)
    assert "SECRET-PATH" not in raw and "webhook" not in raw.lower()
    assert mcp_multi.ids["alice"] not in raw
    paused = data(run(mcp_multi, alice_token, "list_alerts", status="paused"))
    assert [a["name"] for a in paused["alerts"]] == ["Paused one"]
    msft = data(run(mcp_multi, alice_token, "list_alerts", symbol="MSFT"))
    assert [a["name"] for a in msft["alerts"]] == ["Paused one"]
    assert "status" in error_text(run(mcp_multi, alice_token, "list_alerts", status="boom"))


def test_list_alerts_expiry_and_recent_fires(mcp_multi: Multi, alice_token: str) -> None:
    alice = mcp_multi.alice
    soon = create_alert(
        alice, name="Soon", expiresAt=(datetime.now(UTC) + timedelta(days=1)).isoformat()
    )
    engine = mcp_multi.root.app.state.engine  # type: ignore[attr-defined]
    with system_session(engine) as s:
        s.execute(
            update(m.Alert)
            .where(m.Alert.id == soon["id"])
            .values(expires_at=datetime.now(UTC) - timedelta(minutes=1))
        )
        for i in range(12):
            s.add(
                m.AlertLog(
                    owner_id=mcp_multi.ids["alice"],
                    fire_id=f"fire-{i}",
                    kind="fire",
                    alert_id=soon["id"],
                    alert_name="Soon",
                    symbol="AAPL",
                    interval="1D",
                    fired_at=datetime.now(UTC),
                    bar_time=i,
                    message=f"fire {i}",
                    values={"close": i},
                    delayed=False,
                    final=False,
                    read=False,
                )
            )
        s.commit()
    out = data(run(mcp_multi, alice_token, "list_alerts"))
    # Stored as active until the app next sweeps; reported as what it is.
    assert out["alerts"][0]["status"] == "expired"
    assert len(out["recentFires"]) == 10 and out["recentFires"][0]["message"] == "fire 11"
    assert "deliveries" not in out["recentFires"][0]
    assert len(data(run(mcp_multi, alice_token, "list_alerts", logLimit=3))["recentFires"]) == 3
    assert data(run(mcp_multi, alice_token, "list_alerts", logLimit=0))["recentFires"] == []
    assert "logLimit" in error_text(run(mcp_multi, alice_token, "list_alerts", logLimit=51))


def test_list_notes(mcp_multi: Multi, alice_token: str) -> None:
    make_user_data(mcp_multi.alice)
    notes = data(run(mcp_multi, alice_token, "list_notes"))["notes"]
    assert [n["text"] for n in notes] == ["note 2", "note 1", "note 0"]  # newest first
    assert all(n["kind"] == "note" and n["symbol"] == "AAPL" for n in notes)
    journal = data(run(mcp_multi, alice_token, "list_notes", kind="journal"))["notes"]
    assert len(journal) == 1 and journal[0]["kind"] == "journal"
    assert journal[0]["textTruncated"] is True and len(journal[0]["text"]) == 2000
    everything = data(run(mcp_multi, alice_token, "list_notes", kind="all"))
    assert len(everything["notes"]) == 4
    capped = data(run(mcp_multi, alice_token, "list_notes", kind="all", limit=2))
    assert len(capped["notes"]) == 2 and capped["truncated"] is True
    only = data(run(mcp_multi, alice_token, "list_notes", symbol="aapl", kind="all"))
    assert len(only["notes"]) == 3
    assert "limit" in error_text(run(mcp_multi, alice_token, "list_notes", limit=101))


def test_list_portfolios(mcp_multi: Multi, alice_token: str) -> None:
    made = make_user_data(mcp_multi.alice)
    out = data(run(mcp_multi, alice_token, "list_portfolios"))
    (pf,) = out["portfolios"]
    assert pf["id"] == made["portfolio"]["id"] and pf["baseCurrency"] == "USD"
    assert pf["transactionCount"] == 5 and len(pf["transactions"]) == 5
    assert [t["quantity"] for t in pf["transactions"]] == [1, 2, 3, 4, 5]  # oldest first
    assert pf["transactionsTruncated"] is False and out["truncated"] is False
    assert set(pf["transactions"][0]) == {
        "id",
        "kind",
        "time",
        "symbol",
        "quantity",
        "price",
        "amount",
        "fee",
        "currency",
        "note",
    }
    capped = data(run(mcp_multi, alice_token, "list_portfolios", txLimit=2))
    (pf2,) = capped["portfolios"]
    assert [t["quantity"] for t in pf2["transactions"]] == [4, 5]  # the newest two
    assert pf2["transactionsTruncated"] is True and capped["truncated"] is True
    none = data(run(mcp_multi, alice_token, "list_portfolios", txLimit=0))
    assert none["portfolios"][0]["transactions"] == []
    assert "txLimit" in error_text(run(mcp_multi, alice_token, "list_portfolios", txLimit=501))


def test_two_users_never_see_each_other(mcp_multi: Multi, alice_token: str) -> None:
    make_user_data(mcp_multi.alice)
    bob = mcp_multi.bob
    bob_made = bob.post("/api/watchlists", json={"name": "Bob only"}).json()
    bob.post("/api/notes", json={"text": "bob's secret thought"})
    create_alert(bob, name="Bob's alert", symbol="NVDA")
    bob_pf = mk_portfolio(bob, name="Bob's money")
    post_tx(bob, bob_pf["id"], symbol="TSLA")
    bob_token = new_token(bob, "bob")

    for tool in ("list_watchlists", "list_alerts", "list_notes", "list_portfolios"):
        mine = json.dumps(
            data(
                run(
                    mcp_multi,
                    alice_token,
                    tool,
                    **({"kind": "all"} if tool == "list_notes" else {}),
                )
            )
        )
        theirs = json.dumps(
            data(
                run(mcp_multi, bob_token, tool, **({"kind": "all"} if tool == "list_notes" else {}))
            )
        )
        for secret in (
            "Bob only",
            "bob's secret",
            "Bob's alert",
            "Bob's money",
            "TSLA",
            bob_made["id"],
        ):
            assert secret not in mine, (tool, secret)
        for secret in ("Core", "AAPL cross", "note 1", "Main"):
            assert secret not in theirs, (tool, secret)
    assert [
        w["name"] for w in data(run(mcp_multi, bob_token, "list_watchlists"))["watchlists"]
    ] == ["Bob only"]


def test_interleaved_requests_keep_their_own_user(mcp_multi: Multi, alice_token: str) -> None:
    mcp_multi.alice.post("/api/watchlists", json={"name": "alice-list"})
    mcp_multi.bob.post("/api/watchlists", json={"name": "bob-list"})
    bob_token = new_token(mcp_multi.bob)
    # Each thread has its own client (cookie jar and portal); they all hit the one app.
    clients = {
        "alice": (TestClient(mcp_multi.root.app), alice_token),
        "bob": (TestClient(mcp_multi.root.app), bob_token),
    }
    seen: dict[str, set[str]] = {"alice": set(), "bob": set()}
    failures: list[str] = []

    def worker(who: str) -> None:
        client, token = clients[who]
        for _ in range(15):
            res = rpc(
                client, "tools/call", {"name": "list_watchlists", "arguments": {}}, token=token
            )
            if res.status_code != 200:
                failures.append(f"{who}: {res.status_code}")
                continue
            names = {w["name"] for w in res.json()["result"]["structuredContent"]["watchlists"]}
            seen[who] |= names

    threads = [threading.Thread(target=worker, args=(w,)) for w in ("alice", "bob")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert failures == []
    assert seen == {"alice": {"alice-list"}, "bob": {"bob-list"}}


def test_economic_values_come_with_their_source(
    mcp_multi: Multi, alice_token: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    plain = data(run(mcp_multi, alice_token, "get_bars", symbol="GLSS", count=5))
    assert "sources" not in plain
    monkeypatch.setattr(
        "tickerglass_api.services.official.service.OfficialService.credits",
        lambda _, texts: [{"symbol": texts[0], "source": "Some agency"}],
    )
    for name, args in (("get_bars", {"symbol": "GLSS"}), ("get_quotes", {"symbols": ["GLSS"]})):
        out = data(run(mcp_multi, alice_token, name, **args))
        assert out["sources"] == [{"symbol": "GLSS", "source": "Some agency"}]
