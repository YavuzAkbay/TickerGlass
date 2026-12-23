# ruff: noqa: E501
"""Saved Ask AI conversations (docs/design/roadmap-v4.md D6a)."""

from typing import Any

from fastapi.testclient import TestClient
from multiuser import Multi
from sqlalchemy import func, select

from tickerglass_api import models as m
from tickerglass_api.ownership import engine_system_session

URL = "/api/ai/conversations"


def msgs(n: int = 2) -> list[dict[str, Any]]:
    return [
        {"id": f"m{i}", "role": "user" if i % 2 == 0 else "assistant", "text": "hi"}
        for i in range(n)
    ]


def put(c: TestClient, cid: str, **kw: Any) -> Any:
    body = {"symbol": "aapl", "title": "  First  ", "messages": msgs(), **kw}
    return c.put(f"{URL}/{cid}", json=body)


def test_crud_roundtrip(client: TestClient) -> None:
    res = put(client, "c1", model="llama")
    assert res.status_code == 200
    b = res.json()
    assert b["id"] == "c1" and b["symbol"] == "AAPL" and b["title"] == "First"
    assert b["model"] == "llama" and b["messageCount"] == 2 and "messages" not in b
    got = client.get(f"{URL}/c1").json()
    assert got["messages"] == msgs() and got["createdAt"] == b["createdAt"]
    # update keeps createdAt, bumps updatedAt and the count
    up = put(client, "c1", messages=msgs(4), title="Second").json()
    assert up["createdAt"] == b["createdAt"] and up["messageCount"] == 4
    assert up["updatedAt"] >= b["updatedAt"] and up["title"] == "Second"
    # rename
    assert client.patch(f"{URL}/c1", json={"title": " New "}).json()["title"] == "New"
    assert client.patch(f"{URL}/c1", json={"title": "  "}).status_code == 422
    assert client.patch(f"{URL}/nope", json={"title": "x"}).status_code == 404
    items = client.get(URL).json()["items"]
    assert [i["id"] for i in items] == ["c1"] and "messages" not in items[0]
    assert client.delete(f"{URL}/c1").status_code == 204
    assert client.get(f"{URL}/c1").status_code == 404
    assert client.delete(f"{URL}/c1").status_code == 404


def test_empty_title_422(client: TestClient) -> None:
    assert put(client, "c1", title="   ").status_code == 422
    assert put(client, "c1", symbol=" ").status_code == 422


def test_list_order_filter_limit(client: TestClient) -> None:
    put(client, "a", symbol="AAPL")
    put(client, "b", symbol="msft")
    put(client, "c", symbol="AAPL")
    assert [i["id"] for i in client.get(URL).json()["items"]] == ["c", "b", "a"]
    assert [i["id"] for i in client.get(URL, params={"symbol": "aapl"}).json()["items"]] == [
        "c",
        "a",
    ]
    assert len(client.get(URL, params={"limit": 1}).json()["items"]) == 1
    assert client.get(URL, params={"limit": 301}).status_code == 422
    assert client.get(URL, params={"limit": 0}).status_code == 422


def test_delete_by_symbol(client: TestClient) -> None:
    put(client, "a", symbol="AAPL")
    put(client, "b", symbol="MSFT")
    put(client, "c", symbol="AAPL")
    assert client.delete(URL, params={"symbol": "aapl"}).status_code == 204
    assert [i["id"] for i in client.get(URL).json()["items"]] == ["b"]
    assert client.delete(URL).status_code == 422


def test_strip(client: TestClient) -> None:
    raw = {
        "id": "m1",
        "role": "assistant",
        "text": "t",
        "content": "c",
        "context": {
            "label": "AAPL 1D",
            "tokens": 5,
            "trimmed": False,
            "images": 1,
            "text": "BRIEF",
        },
        "thinking": "x" * 25_000,
        "status": "done",
        "error": None,
        "model": "m",
        "stats": {"a": 1},
        "toolCalls": [{"name": "n"}],
        "toolName": "n",
        "ok": True,
        "images": ["AAAA"],
        "changes": [1],
        "changesUndone": True,
        "screenerSpec": {},
        "alertForm": {},
        "junk": 1,
    }
    put(
        client,
        "c1",
        messages=[raw, {"id": "m2", "role": "user", "context": {"images": ["a", "b"]}}],
    )
    out = client.get(f"{URL}/c1").json()["messages"]
    assert set(out[0]) == {
        "id", "role", "text", "content", "context", "thinking", "status", "error", "model",
        "stats", "toolCalls", "toolName", "ok",
    }  # fmt: skip
    assert out[0]["context"] == {"label": "AAPL 1D", "tokens": 5, "trimmed": False, "images": 1}
    assert len(out[0]["thinking"]) == 20_000
    assert out[1]["context"] == {"images": 2}


def test_limits(client: TestClient) -> None:
    assert put(client, "ok", messages=msgs(400)).status_code == 200
    assert put(client, "big", messages=msgs(401)).status_code == 413
    huge = [{"id": f"m{i}", "role": "user", "text": "x" * 100_000} for i in range(21)]
    assert put(client, "huge", messages=huge).status_code == 413
    assert client.get(f"{URL}/huge").status_code == 404


def test_cap_prunes_oldest(client: TestClient) -> None:
    app = client.app
    for i in range(300):
        assert put(client, f"c{i}", messages=[]).status_code == 200
    with engine_system_session(app.state.engine) as session:  # type: ignore[attr-defined]
        assert session.scalar(select(func.count()).select_from(m.AiConversation)) == 300
    # touching an old one makes it newest; the 301st creation drops the oldest untouched (c1)
    put(client, "c0", messages=[])
    put(client, "new", messages=[])
    ids = {i["id"] for i in client.get(URL, params={"limit": 300}).json()["items"]}
    assert len(ids) == 300 and "new" in ids and "c0" in ids and "c1" not in ids
    # updating an existing one does not prune
    put(client, "c2", messages=[])
    assert len(client.get(URL, params={"limit": 300}).json()["items"]) == 300


def test_isolation(multi: Multi) -> None:
    alice, bob = multi.alice, multi.bob
    assert put(alice, "c1").status_code == 200
    assert bob.get(URL).json()["items"] == []
    assert bob.get(f"{URL}/c1").status_code == 404
    assert bob.patch(f"{URL}/c1", json={"title": "x"}).status_code == 404
    assert bob.delete(f"{URL}/c1").status_code == 404
    assert put(bob, "c1").status_code == 409  # id owned by someone else
    assert bob.delete(URL, params={"symbol": "AAPL"}).status_code == 204
    assert alice.get(f"{URL}/c1").status_code == 200
    # the per-owner cap counts only the caller's rows
    assert put(bob, "b1").status_code == 200
    assert [i["id"] for i in alice.get(URL).json()["items"]] == ["c1"]


def test_requires_sign_in(multi: Multi) -> None:
    assert multi.new_client().get(URL).status_code == 401


def test_works_with_ai_off(client: TestClient) -> None:
    assert client.post("/api/ai/chat", json={"messages": []}).status_code in (404, 422)  # AI off
    assert put(client, "c1").status_code == 200
    assert client.get(URL).status_code == 200
