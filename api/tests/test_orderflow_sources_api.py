"""`/api/orderflow/sources`: who may do what, secrets that never come back, the browser login,
restarts, and one stream all the way to `/ws/flow`.

The services are fakes encoding our reading of their documentation
(`orderflow_sources_fake`); nothing here was checked against a live account."""

import logging
import time
import urllib.parse
from collections.abc import Callable, Iterator
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from multiuser import Multi
from orderflow_fake import FakeRest, VenueNet
from orderflow_sources_fake import (
    ACCESS,
    ALL_SECRETS,
    CODE,
    DB_KEY,
    SECRETS,
    Brokers,
    Gateway,
    fake_transports,
)
from sqlalchemy import text
from test_alerts import NullProvider
from test_orderflow_api import read

import tickerglass_api.app as app_module
from tickerglass_api.services.orderflow.hub import FlowHub
from tickerglass_api.services.orderflow.recorder import Minute
from tickerglass_api.services.orderflow.sources import common
from tickerglass_api.services.orderflow.sources.service import SourceService

BASE = "/api/orderflow/sources"


class World:
    def __init__(self) -> None:
        self.gateway = Gateway()
        self.brokers = Brokers()
        #: Seconds added to the clocks of the sources.
        self.later = 0.0

    def transports(self) -> Any:
        return fake_transports(
            self.gateway,
            self.brokers,
            now=lambda: time.time() + self.later,
            clock=lambda: time.monotonic() + self.later,
        )


@pytest.fixture
def world(monkeypatch: pytest.MonkeyPatch) -> World:
    out = World()
    monkeypatch.setattr(
        app_module, "FlowHub", partial(FlowHub, connect=VenueNet(), send=FakeRest())
    )
    monkeypatch.setattr(
        app_module,
        "SourceService",
        lambda engine, box, hub, accounts: SourceService(
            engine, box, hub, accounts, out.transports()
        ),
    )
    return out


@pytest.fixture
def api(world: World, client: TestClient) -> Iterator[TestClient]:
    yield client


def source(client: TestClient, source_id: str) -> dict[str, Any]:
    res = client.get(BASE)
    assert res.status_code == 200, res.text
    return next(s for s in res.json()["sources"] if s["id"] == source_id)


def field(client: TestClient, source_id: str, name: str) -> dict[str, Any]:
    return next(f for f in source(client, source_id)["fields"] if f["name"] == name)


def save(client: TestClient, source_id: str, **values: Any) -> Any:
    return client.put(f"{BASE}/{source_id}/config", json={"values": values})


def activate(client: TestClient, source_id: str | None) -> Any:
    return client.put(f"{BASE}/active", json={"id": source_id})


def stored(client: TestClient) -> str:
    engine = client.app.state.engine  # type: ignore[attr-defined]
    with engine.connect() as conn:
        return str(conn.execute(text("select key, value from app_meta")).all())


def no_secrets(*texts: str) -> None:
    for body in texts:
        for secret in ALL_SECRETS:
            assert secret not in body, secret


def test_listing_and_settings(world: World, api: TestClient) -> None:
    body = api.get(BASE).json()
    assert body["active"] is None
    assert [s["id"] for s in body["sources"]] == ["databento", "ibkr", "schwab", "tradestation"]
    assert not any(s["configured"] or s["shared"] or s["tested"] for s in body["sources"])
    assert field(api, "ibkr", "trust_self_signed")["value"] is False
    assert field(api, "ibkr", "take_over")["value"] is False
    assert field(api, "databento", "api_key")["value"] is None
    assert source(api, "schwab")["login"] == {"state": "needed", "url": None, "expiresAt": None}
    assert source(api, "databento")["login"] is None

    assert save(api, "databento", dataset="XNYS.PILLAR").json()["code"] == "missing"
    assert save(api, "databento", nope="1").status_code == 400
    assert save(api, "nope", api_key=DB_KEY).status_code == 404
    assert activate(api, "databento").json()["code"] == "not_configured"
    assert api.post(f"{BASE}/databento/test").json()["code"] == "not_configured"

    res = save(api, "databento", api_key=DB_KEY, dataset="xnys.pillar")
    assert res.status_code == 200, res.text
    assert field(api, "databento", "dataset")["value"] == "XNYS.PILLAR"
    key = field(api, "databento", "api_key")
    assert key["set"] and key["value"] is None
    # Omitted keys are kept, null removes.
    assert save(api, "databento", dataset=None).status_code == 200
    assert field(api, "databento", "dataset")["value"] == "XNAS.ITCH"
    assert field(api, "databento", "api_key")["set"]
    assert api.post(f"{BASE}/databento/test").json() == {"ok": True, "symbol": "AAPL"}
    # `shared` alone.
    res = api.put(f"{BASE}/databento/config", json={"values": {}, "shared": True})
    assert res.status_code == 200 and source(api, "databento")["shared"]
    assert activate(api, "databento").json()["active"] == "databento"
    no_secrets(api.get(BASE).text, stored(api), res.text)

    assert api.delete(f"{BASE}/databento/config").json()["active"] is None
    assert not source(api, "databento")["configured"]
    assert api.app.state.orderflow.sources.active is None  # type: ignore[attr-defined]


def test_rejected_input_is_never_echoed(world: World, api: TestClient) -> None:
    for body in (
        {"values": {}, DB_KEY[:10]: DB_KEY},
        {"values": DB_KEY},
        {"values": {"api_key": [DB_KEY]}},
    ):
        res = api.put(f"{BASE}/databento/config", json=body)
        assert res.status_code == 422 and DB_KEY not in res.text.replace(DB_KEY[:10] + '"', "")
    res = save(api, "databento", api_key="bad key " + DB_KEY)
    assert res.status_code == 400
    no_secrets(res.text)
    res = api.post(f"{BASE}/schwab/login", json={"redirect": CODE, "x": CODE})
    assert res.status_code == 422
    no_secrets(res.text)


def test_one_stream_reaches_the_chart_and_reasons_come_through(
    world: World, api: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    assert save(api, "databento", api_key=DB_KEY).status_code == 200
    assert activate(api, "databento").status_code == 200
    with api.websocket_connect("/ws/flow") as ws:
        ws.send_json({"op": "subscribe", "symbol": "AAPL"})
        status = read(ws, "status", lambda f: f["venues"][0]["state"] == "live")
        assert (status["kind"], status["source"]) == ("stock", "databento")
        assert status["capabilities"] == {"depth": True, "trades": True}
        book = read(ws, "book", lambda f: f["bids"])
        assert book["bids"][0][0] == pytest.approx(189.99, abs=0.05)  # binned
        assert book["asks"][0][0] == pytest.approx(190.01, abs=0.05)
    # A refusal reaches the status frame in our words.
    world.gateway.auth_error = f"Authentication failed. {DB_KEY}"
    assert save(api, "databento", dataset="XNYS.PILLAR").status_code == 200
    with api.websocket_connect("/ws/flow") as ws:
        ws.send_json({"op": "subscribe", "symbol": "AAPL"})
        status = read(ws, "status", lambda f: f["venues"][0]["state"] == "unavailable")
        assert status["venues"][0]["reason"] == (
            "Databento refused the login. Check the API key and the dataset."
        )
        no_secrets(str(status))
    assert api.post(f"{BASE}/databento/test").json()["code"] == "auth"
    no_secrets(caplog.text, api.get(BASE).text)


def test_only_admins_change_and_only_the_owner_sees(world: World, multi: Multi) -> None:
    alice, owner = multi.alice, multi.owner
    assert save(owner, "databento", api_key=DB_KEY).status_code == 200
    assert activate(owner, "databento").status_code == 200
    for res in (
        alice.get(BASE),
        save(alice, "databento", api_key=DB_KEY),
        alice.delete(f"{BASE}/databento/config"),
        alice.post(f"{BASE}/databento/test"),
        alice.post(f"{BASE}/schwab/login", json={"redirect": "x"}),
        activate(alice, None),
    ):
        assert res.status_code == 403, res.text
    assert multi.new_client().get(BASE).status_code == 401
    headers = multi.cookie_header(alice)
    with multi.root.websocket_connect("/ws/flow", headers=headers) as ws:
        ws.send_json({"op": "subscribe", "symbol": "AAPL"})
        assert read(ws, "status")["reason"] == "not_shared"
    query = {"symbol": "AAPL", "interval": "1m", "from": 0, "to": int(time.time())}
    assert alice.get("/api/orderflow/bars", params=query).status_code == 404

    # Another admin neither sees it nor takes it over by changing an unrelated setting.
    boss = multi.create("boss", role="admin")
    assert save(boss, "databento", dataset="XNYS.PILLAR").status_code == 200
    with multi.root.websocket_connect("/ws/flow", headers=multi.cookie_header(boss)) as ws:
        ws.send_json({"op": "subscribe", "symbol": "AAPL"})
        assert read(ws, "status")["reason"] == "not_shared"
    # With a key of their own it is theirs.
    other = "db-" + "z" * 29
    world.gateway.key = other
    assert save(boss, "databento", api_key=other).status_code == 200
    with multi.root.websocket_connect("/ws/flow", headers=multi.cookie_header(owner)) as ws:
        ws.send_json({"op": "subscribe", "symbol": "AAPL"})
        assert read(ws, "status")["reason"] == "not_shared"
    res = boss.put(f"{BASE}/databento/config", json={"values": {}, "shared": True})
    assert res.status_code == 200
    with multi.root.websocket_connect("/ws/flow", headers=headers) as ws:
        ws.send_json({"op": "subscribe", "symbol": "AAPL"})
        read(ws, "status", lambda f: f["venues"] and f["venues"][0]["state"] == "live")


def landed(client: TestClient, source_id: str, **changes: str) -> str:
    """The address the browser lands on after logging in at the page the app links to."""
    url = source(client, source_id)["login"]["url"]
    query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
    base = changes.pop("base", query["redirect_uri"])
    params = {"code": CODE, "state": query["state"], **changes}
    return f"{base}/?{urllib.parse.urlencode(params)}"


def login(client: TestClient, source_id: str, redirect: str) -> Any:
    return client.post(f"{BASE}/{source_id}/login", json={"redirect": redirect})


def keys(source_id: str) -> dict[str, str]:
    names = ("app_key", "app_secret") if source_id == "schwab" else ("api_key", "api_secret")
    return {n: SECRETS[n] for n in names}


@pytest.mark.parametrize("source_id", ["schwab", "tradestation"])
def test_browser_login(
    world: World, multi: Multi, source_id: str, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    owner = multi.owner
    assert save(owner, source_id, **keys(source_id)).status_code == 200
    url = source(owner, source_id)["login"]["url"]
    assert url.startswith("https://") and "state=" in url
    assert SECRETS["app_secret"] not in url and SECRETS["api_secret"] not in url

    for bad in (
        landed(owner, source_id, base="https://evil.example"),
        landed(owner, source_id, state="made-up"),
        "not an address",
        landed(owner, source_id, error="access_denied"),
    ):
        res = login(owner, source_id, bad)
        assert res.status_code == 400, bad
        no_secrets(res.text)
    # A state belongs to the admin who was given it.
    boss = multi.create("boss", role="admin")
    assert login(boss, source_id, landed(owner, source_id)).json()["code"] == "bad_state"
    old = landed(owner, source_id)
    world.later += 1801
    assert login(owner, source_id, old).json()["code"] == "bad_state"
    assert not world.brokers.requests  # no code was ever exchanged

    address = landed(owner, source_id)
    res = login(owner, source_id, address)
    assert res.status_code == 200, res.text
    assert login(owner, source_id, address).json()["code"] == "bad_state"  # once only
    exchange = world.brokers.requests[0]
    assert urllib.parse.parse_qs(exchange[2])["code"] == [CODE]
    state = source(owner, source_id)["login"]
    assert state["state"] == "ok"
    if source_id == "schwab":
        assert state["expiresAt"] == pytest.approx(time.time() + world.later + 7 * 86400, abs=60)
        world.later += 6 * 86400 + 60
        assert source(owner, source_id)["login"]["state"] == "expiring"
        world.later += 86400
        assert source(owner, source_id)["login"]["state"] == "expired"
        assert not owner.post(f"{BASE}/{source_id}/test").json()["ok"]
        assert login(owner, source_id, landed(owner, source_id)).status_code == 200
    else:
        assert state["expiresAt"] is None
    assert owner.post(f"{BASE}/{source_id}/test").json() == {"ok": True, "symbol": "AAPL"}
    assert activate(owner, source_id).status_code == 200
    with multi.root.websocket_connect("/ws/flow", headers=multi.cookie_header(owner)) as ws:
        ws.send_json({"op": "subscribe", "symbol": "AAPL"})
        book = read(ws, "book", lambda f: f["bids"])
        assert book["bids"][0][0] == pytest.approx(189.99, abs=0.05)
    no_secrets(
        caplog.text,
        owner.get(BASE).text.replace(SECRETS["app_key"], "").replace(SECRETS["api_key"], ""),
        stored(multi.root),
    )  # the client id is part of the login page
    # New keys end the old login.
    changed = "app_secret" if source_id == "schwab" else "api_secret"
    # Through the client that runs the app's loop: the change closes the running stream.
    res = multi.root.put(
        f"{BASE}/{source_id}/config",
        json={"values": {changed: "another"}},
        headers=multi.cookie_header(owner),
    )
    assert res.status_code == 200, res.text
    assert source(owner, source_id)["login"]["state"] == "needed"


def test_login_refused_by_the_service(world: World, api: TestClient) -> None:
    assert save(api, "schwab", **keys("schwab")).status_code == 200
    world.brokers.token_status = 400
    res = login(api, "schwab", landed(api, "schwab"))
    assert res.status_code == 400 and res.json()["code"] == "refused"
    no_secrets(res.text)
    assert source(api, "schwab")["login"]["state"] == "needed"


def test_refreshed_tokens_are_saved(world: World, api: TestClient) -> None:
    assert save(api, "tradestation", **keys("tradestation")).status_code == 200
    assert login(api, "tradestation", landed(api, "tradestation")).status_code == 200
    before = stored(api)
    world.later += 3600
    world.brokers.rotate = True
    assert api.post(f"{BASE}/tradestation/test").json()["ok"]
    assert stored(api) != before
    record = api.app.state.orderflow_sources.records["tradestation"]  # type: ignore[attr-defined]
    assert record["tokens"]["access"] == f"{ACCESS}2"
    no_secrets(stored(api))


def test_settings_survive_a_restart(
    world: World, tmp_path: Path, make_app: Callable[[], TestClient]
) -> None:
    first = make_app()
    assert save(first, "schwab", **keys("schwab")).status_code == 200
    assert login(first, "schwab", landed(first, "schwab")).status_code == 200
    assert save(first, "databento", api_key=DB_KEY).status_code == 200
    assert activate(first, "schwab").status_code == 200
    first.__exit__(None, None, None)

    second = make_app()
    body = second.get(BASE).json()
    assert body["active"] == "schwab"
    assert source(second, "databento")["configured"]
    assert source(second, "schwab")["login"]["state"] == "ok"
    with second.websocket_connect("/ws/flow") as ws:
        ws.send_json({"op": "subscribe", "symbol": "AAPL"})
        read(ws, "book", lambda f: f["bids"])


def share(client: TestClient, source_id: str, on: bool, **values: str) -> Any:
    return client.put(f"{BASE}/{source_id}/config", json={"values": values, "shared": on})


def on_app(multi: Multi, client: TestClient, method: str, path: str, **kwargs: Any) -> Any:
    """A request through the client that runs the app's loop, signed in as `client`."""
    headers = multi.cookie_header(client)
    return multi.root.request(method, path, headers=headers, **kwargs)


def keep_minute(client: TestClient, source_id: str, symbol: str = "AAPL") -> None:
    store = client.app.state.orderflow.store  # type: ignore[attr-defined]
    minute = Minute(int(time.time()) // 60 * 60 - 120, buy=2, sell=1, trades=1, step=1)
    store.write([((source_id, symbol, source_id), minute)], 10**9)


def minutes(client: TestClient, source_id: str) -> int:
    engine = client.app.state.engine  # type: ignore[attr-defined]
    with engine.connect() as conn:
        query = text("select count(*) from flow_minutes where source = :s")
        return int(conn.execute(query, {"s": source_id}).scalar_one())


def eventually(check: Callable[[], bool]) -> None:
    end = time.monotonic() + 3
    while not check():
        assert time.monotonic() < end
        time.sleep(0.02)


def test_only_the_owner_may_share(world: World, multi: Multi) -> None:
    owner, boss = multi.owner, multi.create("boss", role="admin")
    assert save(owner, "databento", api_key=DB_KEY).status_code == 200
    for res in (
        share(boss, "databento", True),
        share(boss, "databento", True, dataset="XNYS.PILLAR"),
    ):
        assert (res.status_code, res.json()["code"]) == (403, "not_owner")
    assert not source(owner, "databento")["shared"]
    assert field(owner, "databento", "dataset")["value"] == "XNAS.ITCH"  # nothing was saved
    assert share(owner, "databento", True).status_code == 200
    assert share(boss, "databento", False).status_code == 200  # turning off stays open
    assert not source(owner, "databento")["shared"]


def test_the_gateway_belongs_to_whoever_points_it(world: World, multi: Multi) -> None:
    owner, boss = multi.owner, multi.create("boss", role="admin")
    assert save(owner, "ibkr", account="U1234567").status_code == 200
    assert share(owner, "ibkr", True).status_code == 200
    service = multi.root.app.state.orderflow_sources  # type: ignore[attr-defined]
    first = service.records["ibkr"]["owner"]
    assert save(boss, "ibkr", trust_self_signed="true").status_code == 200
    assert service.records["ibkr"]["owner"] == first and service.records["ibkr"]["shared"]
    assert share(boss, "ibkr", True, gateway="https://localhost:5001").status_code == 200
    assert service.records["ibkr"]["owner"] == multi.ids["boss"]
    assert not service.records["ibkr"]["shared"]  # even though the same request asked
    assert save(owner, "ibkr", account="U7654321").status_code == 200
    assert service.records["ibkr"]["owner"] == first and not service.records["ibkr"]["shared"]


def test_saved_minutes_do_not_pass_to_the_next_owner(world: World, multi: Multi) -> None:
    owner, boss = multi.owner, multi.create("boss", role="admin")
    assert save(owner, "databento", api_key=DB_KEY).status_code == 200
    keep_minute(multi.root, "databento")
    keep_minute(multi.root, "coinbase")
    assert save(owner, "databento", dataset="XNYS.PILLAR").status_code == 200
    assert save(boss, "databento", dataset="XNAS.ITCH").status_code == 200
    assert minutes(multi.root, "databento") == 1  # same owner throughout
    assert save(boss, "databento", api_key="db-" + "z" * 29).status_code == 200
    assert (minutes(multi.root, "databento"), minutes(multi.root, "coinbase")) == (0, 1)
    keep_minute(multi.root, "databento")
    assert boss.delete(f"{BASE}/databento/config").status_code == 200
    assert minutes(multi.root, "databento") == 0


@pytest.mark.parametrize("gone", [False, True])
def test_a_disabled_or_deleted_owner_stops_the_source(
    world: World, multi: Multi, gone: bool
) -> None:
    owner, boss = multi.owner, multi.create("boss", role="admin")
    assert save(boss, "databento", api_key=DB_KEY).status_code == 200
    assert share(boss, "databento", True).status_code == 200
    assert activate(boss, "databento").status_code == 200
    keep_minute(multi.root, "databento")
    path = f"/api/users/{multi.ids['boss']}"
    with multi.root.websocket_connect("/ws/flow", headers=multi.cookie_header(owner)) as ws:
        ws.send_json({"op": "subscribe", "symbol": "AAPL"})
        read(ws, "status", lambda f: f["venues"] and f["venues"][0]["state"] == "live")
        res = (
            on_app(multi, owner, "DELETE", path)
            if gone
            else on_app(multi, owner, "PATCH", path, json={"disabled": True})
        )
        assert res.status_code in (200, 204), res.text
        read(ws, "status", lambda f: f.get("reason") == "no_source")
    eventually(lambda: owner.get(BASE).json()["active"] is None)
    now_ = source(owner, "databento")
    assert not now_["shared"] and now_["configured"] is not gone
    assert minutes(multi.root, "databento") == (0 if gone else 1)
    if not gone:
        assert activate(owner, "databento").json()["code"] == "owner_disabled"


def test_login_page_is_only_for_who_knows_the_keys(world: World, multi: Multi) -> None:
    owner, boss = multi.owner, multi.create("boss", role="admin")
    assert save(owner, "schwab", **keys("schwab")).status_code == 200
    assert source(owner, "schwab")["login"]["url"]
    assert source(boss, "schwab")["login"]["url"] is None
    assert SECRETS["app_key"] not in boss.get(BASE).text
    assert save(boss, "schwab", **keys("schwab")).status_code == 200  # typed them in
    assert source(boss, "schwab")["login"]["url"]
    assert login(boss, "schwab", landed(boss, "schwab")).status_code == 200
    assert source(boss, "schwab")["login"]["url"]  # theirs now
    assert source(owner, "schwab")["login"]["url"] is None


def test_the_test_button_hides_the_owners_symbol(world: World, multi: Multi) -> None:
    owner, boss = multi.owner, multi.create("boss", role="admin")
    assert save(owner, "ibkr", trust_self_signed="true").status_code == 200
    assert activate(owner, "ibkr").status_code == 200
    with multi.root.websocket_connect("/ws/flow", headers=multi.cookie_header(owner)) as ws:
        ws.send_json({"op": "subscribe", "symbol": "MSFT"})
        read(ws, "book", lambda f: f["bids"])
        mine = on_app(multi, owner, "POST", f"{BASE}/ibkr/test").json()
        theirs = on_app(multi, boss, "POST", f"{BASE}/ibkr/test")
        assert mine == {"ok": True, "symbol": "MSFT"}
        assert theirs.json() == {"ok": True, "symbol": "AAPL"} and "MSFT" not in theirs.text


def test_one_user_cannot_spend_the_source_for_all(
    world: World, api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(common, "NEW_SYMBOLS", 2)
    assert save(api, "databento", api_key=DB_KEY).status_code == 200
    assert activate(api, "databento").status_code == 200
    with api.websocket_connect("/ws/flow") as ws:
        for symbol in ("ZA", "ZB", "ZC"):
            ws.send_json({"op": "subscribe", "symbol": symbol})
            ws.send_json({"op": "unsubscribe", "symbol": symbol})
        frame = read(ws, "error")
        assert (frame["code"], frame["symbol"]) == ("too_many_symbols", "ZC")


@pytest.fixture
def make_app(tmp_path: Path) -> Iterator[Callable[[], TestClient]]:
    clients: list[TestClient] = []

    def make() -> TestClient:
        app = app_module.create_app(
            provider=NullProvider(), database_url=f"sqlite:///{tmp_path}/restart.db"
        )
        c = TestClient(app)
        c.__enter__()
        clients.append(c)
        return c

    yield make
    if clients:
        clients[-1].__exit__(None, None, None)
