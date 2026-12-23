"""MCP tokens and the guard of `/api/mcp` (docs/design/mcp-server.md §3, §5): creating, listing and
revoking tokens, what a bearer token may and may not reach, lockout, rate limit and `Origin`."""

import hashlib
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcpkit import (
    MCP,
    SERVICE_TOKEN,
    TOKENS,
    bearer,
    make_demo_app,
    new_token,
    rpc,
)
from multiuser import USER_PASSWORD, Multi, _build, system_session
from pydantic import ValidationError
from sqlalchemy import select, text, update
from sqlalchemy.engine import Engine

from tickerglass_api import models as m
from tickerglass_api.db import migration_chain, run_migrations
from tickerglass_api.mcp import tokens
from tickerglass_api.settings import Settings


def engine_of(client: TestClient) -> Engine:
    engine: Engine = client.app.state.engine  # type: ignore[attr-defined]
    return engine


def list_ok(client: TestClient, token: str) -> int:
    status: int = rpc(client, "tools/list", token=token).status_code
    return status


# --------------------------------------------------------------------- routes


def test_create_list_and_revoke(mcp_multi: Multi) -> None:
    alice = mcp_multi.alice
    created = alice.post(TOKENS, json={"name": "  Claude Code  ", "expiresInDays": 30})
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["token"].startswith("tg_mcp_") and len(body["token"]) >= 40
    assert body["name"] == "Claude Code"
    assert body["lastUsedAt"] is None and body["revokedAt"] is None
    created_at = datetime.fromisoformat(body["createdAt"])
    assert datetime.fromisoformat(body["expiresAt"]) - created_at == timedelta(days=30)
    assert created.headers["cache-control"] == "no-store"

    listing = alice.get(TOKENS)
    assert listing.status_code == 200
    (row,) = listing.json()
    assert row["id"] == body["id"] and row["name"] == "Claude Code"
    assert "token" not in row and "tokenHash" not in row
    assert body["token"] not in listing.text

    assert alice.delete(f"{TOKENS}/{body['id']}").status_code == 204
    first = alice.get(TOKENS).json()[0]["revokedAt"]
    assert first is not None
    # Revoking again is fine and keeps the first revocation time.
    assert alice.delete(f"{TOKENS}/{body['id']}").status_code == 204
    assert alice.get(TOKENS).json()[0]["revokedAt"] == first
    assert alice.delete(f"{TOKENS}/does-not-exist").status_code == 404


def test_only_the_hash_is_stored(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    with system_session(engine_of(mcp_multi.root)) as s:
        (row,) = s.scalars(select(m.ApiToken)).all()
        assert row.token_hash == hashlib.sha256(token.encode()).hexdigest()
        assert row.owner_id == mcp_multi.ids["alice"]
        stored = [str(v) for v in (row.id, row.name, row.token_hash, row.owner_id)]
        assert all(token not in v and token.removeprefix("tg_mcp_") not in v for v in stored)
        # Not anywhere in the table, whatever the column.
        dump = s.execute(text("SELECT * FROM api_tokens")).all()
        assert token not in repr(dump)


def test_token_format_and_uniqueness() -> None:
    a, b = tokens.new_token(), tokens.new_token()
    assert a != b and a.startswith("tg_mcp_")
    assert len(a) == len("tg_mcp_") + 43  # 32 random bytes, urlsafe base64 without padding


@pytest.mark.parametrize(
    "body",
    [
        {"name": ""},
        {"name": "   "},
        {"name": "x" * 81},
        {"name": "bad\nname"},
        {"name": "ok", "expiresInDays": 0},
        {"name": "ok", "expiresInDays": 366},
        {"name": "ok", "expiresInDays": "soon"},
        {"name": "ok", "unknown": 1},
        {},
    ],
)
def test_create_validates_the_body(mcp_multi: Multi, body: dict[str, Any]) -> None:
    assert mcp_multi.alice.post(TOKENS, json=body).status_code == 422
    assert mcp_multi.alice.get(TOKENS).json() == []


def test_name_and_expiry_limits_are_accepted(mcp_multi: Multi) -> None:
    alice = mcp_multi.alice
    assert alice.post(TOKENS, json={"name": "x" * 80, "expiresInDays": 365}).status_code == 201
    assert alice.post(TOKENS, json={"name": "y", "expiresInDays": 1}).status_code == 201


def test_at_most_twenty_active_tokens(mcp_multi: Multi) -> None:
    alice, bob = mcp_multi.alice, mcp_multi.bob
    ids = [alice.post(TOKENS, json={"name": f"t{i}"}).json()["id"] for i in range(20)]
    over = alice.post(TOKENS, json={"name": "one too many"})
    assert over.status_code == 409 and "20" in over.json()["detail"]
    # The limit is per user.
    assert bob.post(TOKENS, json={"name": "mine"}).status_code == 201
    # A revoked token frees a slot ...
    assert alice.delete(f"{TOKENS}/{ids[0]}").status_code == 204
    assert alice.post(TOKENS, json={"name": "again"}).status_code == 201
    assert alice.post(TOKENS, json={"name": "full"}).status_code == 409
    # ... and so does an expired one.
    with system_session(engine_of(mcp_multi.root)) as s:
        s.execute(
            update(m.ApiToken)
            .where(m.ApiToken.id == ids[1])
            .values(expires_at=datetime.now(UTC) - timedelta(days=1))
        )
        s.commit()
    assert alice.post(TOKENS, json={"name": "after expiry"}).status_code == 201


def test_the_cap_holds_when_two_creates_race(
    mcp_multi: Multi, monkeypatch: pytest.MonkeyPatch
) -> None:
    alice = mcp_multi.alice
    for i in range(20):
        assert alice.post(TOKENS, json={"name": f"t{i}"}).status_code == 201
    # The pre-check of the losing request ran before the winner's row was stored: it saw room.
    real = tokens.active_count
    calls: list[int] = []

    def stale_first(session: Any, now: datetime) -> int:
        calls.append(1)
        return 0 if len(calls) == 1 else real(session, now)

    monkeypatch.setattr(tokens, "active_count", stale_first)
    over = alice.post(TOKENS, json={"name": "loser"})
    assert over.status_code == 409 and "20" in over.json()["detail"]
    assert len(calls) == 2  # the post-insert count is what refused it
    monkeypatch.undo()
    names = [r["name"] for r in alice.get(TOKENS).json()]
    assert len(names) == 20 and "loser" not in names  # the insert was taken back


def test_tokens_belong_to_their_user(mcp_multi: Multi) -> None:
    alice, bob = mcp_multi.alice, mcp_multi.bob
    made = alice.post(TOKENS, json={"name": "alice's"}).json()
    assert bob.get(TOKENS).json() == []
    assert bob.delete(f"{TOKENS}/{made['id']}").status_code == 404
    assert alice.get(TOKENS).json()[0]["revokedAt"] is None
    assert list_ok(mcp_multi.root, made["token"]) == 200  # still works: bob could not revoke it


def test_token_routes_need_a_session_not_a_token(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    anon = mcp_multi.new_client()
    assert anon.get(TOKENS).status_code == 401
    assert anon.post(TOKENS, json={"name": "x"}).status_code == 401
    # A bearer token cannot manage tokens (nor read or write anything else).
    assert anon.get(TOKENS, headers=bearer(token)).status_code == 401
    assert anon.post(TOKENS, json={"name": "x"}, headers=bearer(token)).status_code == 401
    assert anon.delete(f"{TOKENS}/whatever", headers=bearer(token)).status_code == 401
    for path in ("/api/alerts", "/api/watchlists", "/api/notes", "/api/portfolios", "/api/me"):
        assert anon.get(path, headers=bearer(token)).status_code == 401, path
    # With a session the bearer header is ignored: bob stays bob.
    assert mcp_multi.bob.get(TOKENS, headers=bearer(token)).json() == []
    assert mcp_multi.bob.get("/api/me", headers=bearer(token)).json()["name"] == "Bob"


def test_token_routes_work_with_mcp_off(mcp_factory: Callable[..., TestClient]) -> None:
    client = mcp_factory()  # open mode, MCP_ENABLED unset
    token = new_token(client)
    assert client.get(TOKENS).status_code == 200
    # Off means gone: 404, whatever the credentials (and nothing about them is checked).
    for headers in ({}, bearer(token), bearer("tg_mcp_nope")):
        assert rpc(client, "tools/list", headers=headers).status_code == 404
    assert client.get(MCP).status_code == 404


def test_switched_on_and_off_in_the_app(mcp_factory: Callable[..., TestClient]) -> None:
    client = mcp_factory()
    token = new_token(client)
    for _ in range(2):  # also again after off: each start is a fresh runtime
        assert client.get("/api/server/mcp").json() == {"enabled": False}
        assert client.put("/api/server/mcp", json={"enabled": True}).json() == {"enabled": True}
        assert client.put("/api/server/mcp", json={"enabled": True}).status_code == 200
        assert rpc(client, "tools/list", token=token).status_code == 200
        assert rpc(client, "tools/list", token="tg_mcp_nope").status_code == 401
        assert client.put("/api/server/mcp", json={"enabled": False}).json() == {"enabled": False}
        assert rpc(client, "tools/list", token=token).status_code == 404


def test_the_choice_in_the_app_wins_and_outlives_a_restart(tmp_path: Path) -> None:
    for env, chosen in ((False, True), (True, False)):
        first = make_demo_app(tmp_path, f"r{env}", mcp_enabled=env)
        assert first.get("/api/server/mcp").json() == {"enabled": env}
        first.put("/api/server/mcp", json={"enabled": chosen})
        first.__exit__(None, None, None)
        again = make_demo_app(tmp_path, f"r{env}", mcp_enabled=env)
        assert again.get("/api/server/mcp").json() == {"enabled": chosen}
        again.__exit__(None, None, None)


def test_only_admins_switch_it(mcp_multi: Multi) -> None:
    assert mcp_multi.alice.get("/api/server/mcp").json() == {"enabled": True}
    assert mcp_multi.alice.put("/api/server/mcp", json={"enabled": False}).status_code == 403
    assert mcp_multi.alice.get("/api/server/mcp").json() == {"enabled": True}


def test_deleting_a_user_deletes_their_tokens(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    assert list_ok(mcp_multi.root, token) == 200
    assert mcp_multi.owner.delete(f"/api/users/{mcp_multi.ids['alice']}").status_code == 204
    with system_session(engine_of(mcp_multi.root)) as s:
        assert s.scalars(select(m.ApiToken)).all() == []
    assert list_ok(mcp_multi.root, token) == 401


# ------------------------------------------------------ the guard of /api/mcp


def test_bearer_token_reaches_mcp(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    res = rpc(mcp_multi.root, "tools/list", token=token)
    assert res.status_code == 200 and len(res.json()["result"]["tools"]) == 15
    # The scheme is case-insensitive; the token is exact.
    low = rpc(mcp_multi.root, "tools/list", headers={"authorization": f"bearer {token}"})
    assert low.status_code == 200
    for bad in (token + "x", token[:-1], token.upper(), "tg_mcp_", ""):
        assert list_ok(mcp_multi.root, bad) == 401


def test_refusals_say_how_to_authenticate(mcp_multi: Multi) -> None:
    res = rpc(mcp_multi.root, "tools/list", token="tg_mcp_unknown")
    assert res.status_code == 401
    assert res.headers["www-authenticate"] == "Bearer"
    assert res.json() == {"detail": "unauthorized"}
    assert rpc(mcp_multi.root, "tools/list").headers["www-authenticate"] == "Bearer"


@pytest.mark.parametrize(
    "header",
    ["Basic dXNlcjpwdw==", "Bearer", "Bearer  ", "Token abc", "Bearer a b", "tg_mcp_abc"],
)
def test_malformed_authorization_is_refused(mcp_multi: Multi, header: str) -> None:
    res = rpc(mcp_multi.root, "tools/list", headers={"authorization": header})
    assert res.status_code == 401


def test_two_authorization_headers_are_refused(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    res = mcp_multi.root.post(
        MCP,
        content='{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
        headers=[  # type: ignore[arg-type]
            ("content-type", "application/json"),
            ("accept", "application/json"),
            ("authorization", f"Bearer {token}"),
            ("authorization", f"Bearer {token}"),
        ],
    )
    assert res.status_code == 401


def test_expired_and_revoked_tokens_are_refused(mcp_multi: Multi) -> None:
    alice = mcp_multi.alice
    expiring = alice.post(TOKENS, json={"name": "short", "expiresInDays": 1}).json()
    revoked = alice.post(TOKENS, json={"name": "gone"}).json()
    assert list_ok(mcp_multi.root, expiring["token"]) == 200
    assert list_ok(mcp_multi.root, revoked["token"]) == 200
    assert alice.delete(f"{TOKENS}/{revoked['id']}").status_code == 204
    with system_session(engine_of(mcp_multi.root)) as s:
        s.execute(
            update(m.ApiToken)
            .where(m.ApiToken.id == expiring["id"])
            .values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
        )
        s.commit()
    assert list_ok(mcp_multi.root, revoked["token"]) == 401
    assert list_ok(mcp_multi.root, expiring["token"]) == 401


def test_disabled_user_cannot_use_tokens(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    assert list_ok(mcp_multi.root, token) == 200
    patch = mcp_multi.owner.patch(f"/api/users/{mcp_multi.ids['alice']}", json={"disabled": True})
    assert patch.status_code == 200
    res = rpc(mcp_multi.root, "tools/list", token=token)
    assert res.status_code == 401 and res.headers["www-authenticate"] == "Bearer"
    mcp_multi.owner.patch(f"/api/users/{mcp_multi.ids['alice']}", json={"disabled": False})
    assert list_ok(mcp_multi.root, token) == 200


def test_disabling_a_user_stops_tokens_without_revoking_them(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    alice = mcp_multi.ids["alice"]
    assert mcp_multi.owner.patch(f"/api/users/{alice}", json={"disabled": True}).status_code == 200
    assert list_ok(mcp_multi.root, token) == 401
    with system_session(engine_of(mcp_multi.root)) as s:
        (row,) = s.scalars(select(m.ApiToken).where(m.ApiToken.owner_id == alice)).all()
        assert row.revoked_at is None  # stopped by the account, not revoked


def revoked_ids(multi: Multi, user: str) -> list[bool]:
    with system_session(engine_of(multi.root)) as s:
        rows = s.scalars(select(m.ApiToken).where(m.ApiToken.owner_id == multi.ids[user])).all()
        return [r.revoked_at is not None for r in rows]


def test_changing_your_own_password_revokes_your_tokens(mcp_multi: Multi) -> None:
    a1, a2 = new_token(mcp_multi.alice, "1"), new_token(mcp_multi.alice, "2")
    b = new_token(mcp_multi.bob)
    assert list_ok(mcp_multi.root, a1) == 200
    res = mcp_multi.alice.put(
        "/api/me/password", json={"current": USER_PASSWORD, "new": "another long passphrase"}
    )
    assert res.status_code == 204, res.text
    assert list_ok(mcp_multi.root, a1) == 401 and list_ok(mcp_multi.root, a2) == 401
    assert revoked_ids(mcp_multi, "alice") == [True, True]
    assert list_ok(mcp_multi.root, b) == 200 and revoked_ids(mcp_multi, "bob") == [False]
    assert all(row["revokedAt"] for row in mcp_multi.alice.get(TOKENS).json())
    # A token made after the change works.
    assert list_ok(mcp_multi.root, new_token(mcp_multi.alice, "fresh")) == 200


def test_a_wrong_current_password_revokes_nothing(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    res = mcp_multi.alice.put(
        "/api/me/password", json={"current": "not the password", "new": "another long passphrase"}
    )
    assert res.status_code == 401
    assert list_ok(mcp_multi.root, token) == 200


def test_an_admin_password_reset_revokes_that_users_tokens(mcp_multi: Multi) -> None:
    a1, a2 = new_token(mcp_multi.alice, "1"), new_token(mcp_multi.alice, "2")
    b = new_token(mcp_multi.bob)
    owner_token = new_token(mcp_multi.owner)
    res = mcp_multi.owner.put(
        f"/api/users/{mcp_multi.ids['alice']}/password", json={"new": "reset by the admin 1"}
    )
    assert res.status_code == 204, res.text
    assert list_ok(mcp_multi.root, a1) == 401 and list_ok(mcp_multi.root, a2) == 401
    assert revoked_ids(mcp_multi, "alice") == [True, True]
    # Neither another user's tokens nor the acting admin's own are touched.
    assert list_ok(mcp_multi.root, b) == 200
    assert list_ok(mcp_multi.root, owner_token) == 200
    assert mcp_multi.owner.get(TOKENS).json()[0]["revokedAt"] is None


def test_a_failed_password_reset_revokes_nothing(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    res = mcp_multi.owner.put(f"/api/users/{mcp_multi.ids['alice']}/password", json={"new": "x"})
    assert res.status_code == 422
    assert list_ok(mcp_multi.root, token) == 200


def test_session_cookie_and_service_token_do_not_open_mcp(mcp_multi: Multi) -> None:
    # alice is signed in (cookie jar) but sends no bearer token.
    assert rpc(mcp_multi.alice, "tools/list").status_code == 401
    assert rpc(mcp_multi.owner, "tools/list").status_code == 401
    # The alerts service token reads every user's data: never a credential here.
    res = rpc(mcp_multi.root, "tools/list", headers={"x-alerts-token": SERVICE_TOKEN})
    assert res.status_code == 401
    res = rpc(mcp_multi.owner, "tools/list", headers={"x-alerts-token": SERVICE_TOKEN})
    assert res.status_code == 401
    # A cookie does not rescue a bad token either, and a good token needs no cookie.
    assert rpc(mcp_multi.alice, "tools/list", token="tg_mcp_bad").status_code == 401
    token = new_token(mcp_multi.bob)
    assert rpc(mcp_multi.new_client(), "tools/list", token=token).status_code == 200


def test_token_acts_as_its_owner_not_the_cookie_user(mcp_multi: Multi) -> None:
    assert mcp_multi.bob.post("/api/watchlists", json={"name": "Bob's list"}).status_code == 201
    assert mcp_multi.alice.post("/api/watchlists", json={"name": "Alice's list"}).status_code == 201
    alice_token = new_token(mcp_multi.alice)
    # bob's cookie is on the client, alice's token in the header: the token decides on /api/mcp.
    res = rpc(
        mcp_multi.bob,
        "tools/call",
        {"name": "list_watchlists", "arguments": {}},
        token=alice_token,
    )
    lists = res.json()["result"]["structuredContent"]["watchlists"]
    assert [w["name"] for w in lists] == ["Alice's list"]


def test_last_used_is_recorded_at_most_once_a_minute(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)

    def last_used() -> datetime | None:
        with system_session(engine_of(mcp_multi.root)) as s:
            row = s.scalars(select(m.ApiToken)).one()
            return row.last_used_at

    assert last_used() is None
    assert list_ok(mcp_multi.root, token) == 200
    first = last_used()
    assert first is not None
    assert list_ok(mcp_multi.root, token) == 200
    assert last_used() == first  # not rewritten within the minute
    listing = mcp_multi.alice.get(TOKENS).json()
    assert listing[0]["lastUsedAt"] is not None


def test_touch_token_rewrites_only_after_a_minute(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    maker = mcp_multi.root.app.state.sessionmaker  # type: ignore[attr-defined]
    t0 = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)

    def stored() -> datetime:
        with system_session(engine_of(mcp_multi.root)) as s:
            value = s.scalars(select(m.ApiToken.last_used_at)).one()
        assert value is not None
        return value.replace(tzinfo=UTC)

    unused = tokens.verify_token(maker, token)
    assert unused is not None and unused.last_used_at is None
    tokens.touch_token(maker, unused, t0)
    assert stored() == t0
    used = tokens.verify_token(maker, token)
    assert used is not None and used.last_used_at == t0
    tokens.touch_token(maker, used, t0 + timedelta(seconds=30))
    assert stored() == t0
    # A lookup that read the old (empty) value, racing a newer write, does not overwrite it.
    tokens.touch_token(maker, unused, t0 + timedelta(seconds=30))
    assert stored() == t0
    tokens.touch_token(maker, used, t0 + timedelta(seconds=61))
    assert stored() == t0 + timedelta(seconds=61)


# --------------------------------------------------------------- open mode


def test_open_mode_serves_the_owner_without_a_token(mcp_factory: Callable[..., TestClient]) -> None:
    client = mcp_factory(mcp_enabled=True)  # no sign-in configured
    assert rpc(client, "tools/list").status_code == 200
    # An invalid bearer header is still refused (it names a credential that does not exist).
    assert rpc(client, "tools/list", token="tg_mcp_nope").status_code == 401
    assert rpc(client, "tools/list", headers={"authorization": "Basic eDp5"}).status_code == 401
    # A real token works and is its owner's.
    token = new_token(client)
    assert rpc(client, "tools/list", token=token).status_code == 200


def test_open_mode_ignores_the_alerts_service_token(
    mcp_factory: Callable[..., TestClient],
) -> None:
    client = mcp_factory(mcp_enabled=True, alerts_internal_token=SERVICE_TOKEN)
    res = rpc(
        client,
        "tools/call",
        {"name": "list_alerts", "arguments": {}},
        headers={"x-alerts-token": SERVICE_TOKEN},
    )
    # Served as the owner user (open mode), not as the service principal.
    assert res.status_code == 200 and res.json()["result"]["isError"] is False


# ----------------------------------------------------- lockout, rate, origin


def test_guessing_tokens_locks_the_client_out(mcp_multi: Multi) -> None:
    good = new_token(mcp_multi.alice)
    client = mcp_multi.root
    codes = [list_ok(client, f"tg_mcp_guess{i}") for i in range(5)]
    assert codes == [401, 401, 401, 401, 429]
    # A locked address is refused for a token that does not verify ...
    still = rpc(client, "tools/list", token="tg_mcp_guess_again")
    assert still.status_code == 429 and int(still.headers["retry-after"]) >= 1
    # ... and for no credential at all (not counted, but the address is still locked) ...
    assert rpc(client, "tools/list").status_code == 429
    # ... but a VALID token still works (changed on purpose: otherwise anyone who shares the
    # address, behind a proxy that hides clients, could shut the owner out with five guesses).
    assert list_ok(client, good) == 200


def test_valid_token_works_from_a_locked_address(mcp_multi: Multi) -> None:
    good = new_token(mcp_multi.alice)
    client = mcp_multi.root
    assert [list_ok(client, f"tg_mcp_guess{i}") for i in range(5)] == [401] * 4 + [429]
    assert [list_ok(client, good) for _ in range(3)] == [200, 200, 200]
    # The lockout is intact and a revoked token is not a valid one.
    assert list_ok(client, "tg_mcp_other") == 429
    token_id = mcp_multi.alice.get(TOKENS).json()[0]["id"]
    assert mcp_multi.alice.delete(f"{TOKENS}/{token_id}").status_code == 204
    assert list_ok(client, good) == 429


def test_invalid_tokens_are_counted_up_to_the_limit(mcp_multi: Multi) -> None:
    good = new_token(mcp_multi.alice)
    client = mcp_multi.root
    assert [list_ok(client, f"tg_mcp_bad{i}") for i in range(4)] == [401] * 4
    assert list_ok(client, good) == 200  # not locked yet, and a hit does not reset the count
    assert list_ok(client, "tg_mcp_bad4") == 429  # the fifth miss locks the address
    assert list_ok(client, "tg_mcp_bad5") == 429


def test_missing_credentials_are_not_counted_as_guesses(mcp_multi: Multi) -> None:
    good = new_token(mcp_multi.alice)
    for _ in range(10):
        assert rpc(mcp_multi.root, "tools/list").status_code == 401
    assert list_ok(mcp_multi.root, good) == 200


def test_the_mcp_lockout_is_separate_from_sign_in(mcp_multi: Multi) -> None:
    good = new_token(mcp_multi.alice)
    for i in range(5):
        list_ok(mcp_multi.root, f"tg_mcp_guess{i}")
    # A locked MCP client can still sign in to the app (its own limiters).
    login = mcp_multi.new_client().post(
        "/api/auth/login", json={"username": "alice", "password": "correct horse battery"}
    )
    assert login.status_code == 204
    # (A locked address still serves a valid token: see the lockout tests above.)
    assert rpc(mcp_multi.root, "tools/list").status_code == 429
    assert list_ok(mcp_multi.root, good) == 200


def test_rate_limit_per_user(mcp_factory: Callable[..., TestClient]) -> None:
    client = mcp_factory(mcp_enabled=True, mcp_rate_per_min=3)
    a, b = new_token(client, "a"), new_token(client, "b")
    assert [list_ok(client, a) for _ in range(3)] == [200, 200, 200]
    over = rpc(client, "tools/list", token=a)
    assert over.status_code == 429 and 1 <= int(over.headers["retry-after"]) <= 61
    assert over.json()["detail"] == "rate limit exceeded"
    # Changed on purpose (was per token): a second token of the same user shares the budget.
    assert list_ok(client, b) == 429
    assert list_ok(client, a) == 429


def test_rate_limit_budgets_are_per_user_not_shared(tmp_path: Path) -> None:
    started: list[TestClient] = []

    def make(**settings: Any) -> TestClient:
        c = make_demo_app(tmp_path, **settings)
        started.append(c)
        return c

    try:
        multi = _build(make, mcp_enabled=True, mcp_rate_per_min=2)
        root = multi.root
        a1, a2 = new_token(multi.alice, "1"), new_token(multi.alice, "2")
        b = new_token(multi.bob)
        assert [list_ok(root, t) for t in (a1, a2)] == [200, 200]
        assert list_ok(root, a1) == 429 and list_ok(root, a2) == 429
        assert [list_ok(root, b) for _ in range(2)] == [200, 200]  # bob has a budget of his own
        assert list_ok(root, b) == 429
    finally:
        for c in started:
            c.__exit__(None, None, None)


def test_rate_limit_can_be_turned_off(mcp_factory: Callable[..., TestClient]) -> None:
    client = mcp_factory(mcp_enabled=True, mcp_rate_per_min=0)
    token = new_token(client)
    assert all(list_ok(client, token) == 200 for _ in range(30))


def test_rate_limited_requests_do_not_lock_the_client(
    mcp_factory: Callable[..., TestClient],
) -> None:
    client = mcp_factory(mcp_enabled=True, mcp_rate_per_min=1)
    token = new_token(client)
    assert list_ok(client, token) == 200
    assert [list_ok(client, token) for _ in range(8)] == [429] * 8


def test_origin_is_checked_when_present(mcp_factory: Callable[..., TestClient]) -> None:
    client = mcp_factory(
        mcp_enabled=True, mcp_allowed_origins="https://App.Example.com, http://localhost:3000/"
    )
    token = new_token(client)
    assert list_ok(client, token) == 200  # no Origin: a CLI or desktop client
    for origin in ("https://app.example.com", "HTTPS://APP.EXAMPLE.COM", "http://localhost:3000"):
        res = rpc(client, "tools/list", token=token, headers={"origin": origin})
        assert res.status_code == 200, origin
    for origin in (
        "https://evil.example",
        "https://app.example.com:8443",
        "http://app.example.com",
        "https://app.example.com.evil.example",
        "null",
        "",
    ):
        res = rpc(client, "tools/list", token=token, headers={"origin": origin})
        assert res.status_code == 403, origin
    # A browser page is refused before its credentials are even looked at.
    assert rpc(client, "tools/list", headers={"origin": "https://evil.example"}).status_code == 403


def test_origin_refused_by_default(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    res = rpc(mcp_multi.root, "tools/list", token=token, headers={"origin": "https://x.example"})
    assert res.status_code == 403 and res.json() == {"detail": "origin not allowed"}


def test_only_post_is_served(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    client = mcp_multi.root
    for method in ("GET", "DELETE", "PUT", "PATCH"):
        res = client.request(method, MCP, headers=bearer(token))
        assert res.status_code == 405 and res.headers["allow"] == "POST", method
    assert client.get(MCP).status_code == 401  # unauthenticated: not even told which methods


def test_content_type_must_be_json(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    res = mcp_multi.root.post(
        MCP, content="{}", headers={**bearer(token), "content-type": "text/plain"}
    )
    assert res.status_code == 400


def test_only_exact_mcp_paths_reach_the_endpoint(mcp_multi: Multi) -> None:
    token = new_token(mcp_multi.alice)
    other = mcp_multi.root.post(
        "/api/mcpx", content="{}", headers={**bearer(token), "content-type": "application/json"}
    )
    assert other.status_code == 401  # not an MCP path: bearer tokens mean nothing there
    deeper = mcp_multi.root.post(
        f"{MCP}/extra", content="{}", headers={**bearer(token), "content-type": "application/json"}
    )
    assert deeper.status_code == 404


# ----------------------------------------------------------------- settings


def test_settings_defaults_and_blank_values() -> None:
    off = Settings(_env_file=None)  # type: ignore[call-arg]
    assert (off.mcp_enabled, off.mcp_rate_per_min, off.mcp_allowed_origins) == (False, 120, [])
    # docker-compose passes `${VAR:-}`: blank strings mean the defaults.
    blank = Settings(  # type: ignore[call-arg]
        _env_file=None, mcp_enabled="", mcp_rate_per_min=" ", mcp_allowed_origins=""
    )
    assert (blank.mcp_enabled, blank.mcp_rate_per_min, blank.mcp_allowed_origins) == (
        False,
        120,
        [],
    )


def test_settings_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MCP_ENABLED", "true")
    monkeypatch.setenv("MCP_RATE_PER_MIN", "0")
    monkeypatch.setenv("MCP_ALLOWED_ORIGINS", "https://a.example, HTTP://B.example:8080/ ,,")
    s = Settings(_env_file=None)  # type: ignore[call-arg]
    assert s.mcp_enabled is True and s.mcp_rate_per_min == 0
    assert s.mcp_allowed_origins == ["https://a.example", "http://b.example:8080"]


@pytest.mark.parametrize(
    "origin", ["ftp://x.example", "x.example", "https://x.example/path", "https://", "*"]
)
def test_settings_reject_bad_origins(origin: str) -> None:
    with pytest.raises(ValidationError):
        Settings(_env_file=None, mcp_allowed_origins=origin)  # type: ignore[call-arg]


def test_settings_reject_a_negative_rate() -> None:
    with pytest.raises(ValidationError):
        Settings(_env_file=None, mcp_rate_per_min=-1)  # type: ignore[call-arg]


# ---------------------------------------------------------------- migration


def test_migration_creates_and_drops_the_table(tmp_path: Path) -> None:
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, inspect

    url = f"sqlite:///{tmp_path}/mig.db"
    run_migrations(url)
    assert "d3a8f6b1c492" in migration_chain()
    engine = create_engine(url)
    cols = {c["name"] for c in inspect(engine).get_columns("api_tokens")}
    assert cols == {
        "owner_id",
        "id",
        "name",
        "token_hash",
        "created_at",
        "last_used_at",
        "expires_at",
        "revoked_at",
    }
    cfg = Config()
    cfg.set_main_option("script_location", str(Path(m.__file__).parent / "migrations"))
    cfg.set_main_option("sqlalchemy.url", url)
    command.downgrade(cfg, "b5e2f19c7a31")
    assert "api_tokens" not in inspect(engine).get_table_names()
    command.upgrade(cfg, "head")
    assert "api_tokens" in inspect(engine).get_table_names()
    engine.dispose()
