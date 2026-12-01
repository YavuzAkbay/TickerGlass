"""Test helpers for the MCP endpoint (docs/design/mcp-server.md): an app on the demo provider with
password sign-in and MCP on, two plain users (alice, bob) plus the owner, token and JSON-RPC
helpers. Named `mcpkit` so it never shadows the SDK's top-level `mcp` package."""

import json
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from multiuser import Multi, _build

from tickerglass_api.app import create_app
from tickerglass_api.providers.demo import DemoProvider
from tickerglass_api.settings import Settings

MCP = "/api/mcp"
TOKENS = "/api/me/mcp-tokens"
SERVICE_TOKEN = "svc-token-0123456789abcdef0123456789abcdef"
JSON_HEADERS = {"content-type": "application/json", "accept": "application/json, text/event-stream"}


def make_demo_app(tmp_path: Path, name: str = "m", **settings: Any) -> TestClient:
    app = create_app(
        provider=DemoProvider(),
        database_url=f"sqlite:///{tmp_path}/{name}.db",
        settings_override=Settings(_env_file=None, **settings),  # type: ignore[call-arg]
    )
    client = TestClient(app)
    client.__enter__()
    return client


@pytest.fixture
def mcp_multi(tmp_path: Path) -> Iterator[Multi]:
    """Password sign-in, MCP on, the demo provider; the owner (admin), alice and bob."""
    started: list[TestClient] = []

    def make(**settings: Any) -> TestClient:
        c = make_demo_app(tmp_path, **settings)
        started.append(c)
        return c

    yield _build(make, mcp_enabled=True, alerts_internal_token=SERVICE_TOKEN)
    for c in started:
        c.__exit__(None, None, None)


@pytest.fixture
def mcp_factory(tmp_path: Path) -> Iterator[Callable[..., TestClient]]:
    """Apps with arbitrary settings (open mode, MCP off, limits)."""
    started: list[TestClient] = []

    def make(**settings: Any) -> TestClient:
        c = make_demo_app(tmp_path, f"f{len(started)}", **settings)
        started.append(c)
        return c

    yield make
    for c in started:
        c.__exit__(None, None, None)


def new_token(client: TestClient, name: str = "t", **body: Any) -> str:
    """Create a token as the signed-in `client` and return the plaintext."""
    res = client.post(TOKENS, json={"name": name, **body})
    assert res.status_code == 201, res.text
    token: str = res.json()["token"]
    return token


def bearer(token: str) -> dict[str, str]:
    return {"authorization": f"Bearer {token}"}


def rpc(
    client: TestClient,
    method: str,
    params: dict[str, Any] | None = None,
    *,
    token: str | None = None,
    headers: dict[str, str] | None = None,
    id: int = 1,
) -> Any:
    """One JSON-RPC request to the endpoint (stateless: no handshake needed)."""
    body: dict[str, Any] = {"jsonrpc": "2.0", "id": id, "method": method}
    if params is not None:
        body["params"] = params
    return client.post(
        MCP,
        content=json.dumps(body),
        headers={**JSON_HEADERS, **(bearer(token) if token else {}), **(headers or {})},
    )


def call(client: TestClient, token: str, tool: str, **arguments: Any) -> dict[str, Any]:
    """`tools/call`; returns the JSON-RPC `result` (asserts the HTTP and protocol level is fine)."""
    res = rpc(client, "tools/call", {"name": tool, "arguments": arguments}, token=token)
    assert res.status_code == 200, res.text
    body = res.json()
    assert "error" not in body, body
    result: dict[str, Any] = body["result"]
    return result


def data(result: dict[str, Any]) -> Any:
    """The structured content of a successful tool result (checked against its text copy)."""
    assert result["isError"] is False, result
    text = json.loads(result["content"][0]["text"])
    assert text == result["structuredContent"]
    return result["structuredContent"]


def error_text(result: dict[str, Any]) -> str:
    assert result["isError"] is True, result
    return str(result["content"][0]["text"])
