"""Desktop mode (desktop_guard.py, TG_DESKTOP=1): Host allowlist, per-launch token, boot cookie,
WebSocket Origin, and that nothing changes when it is off."""

import logging
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from starlette.websockets import WebSocketDisconnect
from test_alerts import NullProvider

from tickerglass_api.app import create_app
from tickerglass_api.logredact import RedactAuthToken, redact
from tickerglass_api.settings import Settings
from tickerglass_api.static_web import DESKTOP_DOCUMENT_CSP, SANDBOX_WORKER_CSP

PORT = 47821
TOKEN = "d" * 40
ALERTS_TOKEN = "a" * 40
BASE = f"http://127.0.0.1:{PORT}"
HOST = {"Host": f"127.0.0.1:{PORT}"}  # TestClient websockets ignore base_url
INDEX = "<!doctype html><title>TickerGlass</title>"


@pytest.fixture
def make_desktop(tmp_path: Path) -> Iterator[Callable[..., TestClient]]:
    clients: list[TestClient] = []

    def make(base_url: str = BASE, **settings: Any) -> TestClient:
        settings = {
            "desktop_mode": True,
            "desktop_token": TOKEN,
            "api_port": PORT,
            **settings,
        }
        app = create_app(
            provider=NullProvider(),
            database_url=f"sqlite:///{tmp_path}/d{len(clients)}.db",
            settings_override=Settings(_env_file=None, **settings),  # type: ignore[call-arg]
        )
        client = TestClient(app, base_url=base_url, follow_redirects=False)
        client.__enter__()
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.__exit__(None, None, None)


@pytest.fixture
def desktop(make_desktop: Callable[..., TestClient]) -> TestClient:
    return make_desktop()


def boot(client: TestClient, token: str = TOKEN) -> Any:
    return client.get("/__desktop_boot", params={"t": token})


# --- settings ---------------------------------------------------------------------------------


def test_settings_need_a_strong_token() -> None:
    with pytest.raises(ValidationError, match="TG_DESKTOP_TOKEN"):
        Settings(_env_file=None, desktop_mode=True)  # type: ignore[call-arg]
    with pytest.raises(ValidationError, match="at least 32"):
        Settings(_env_file=None, desktop_mode=True, desktop_token="short")  # type: ignore[call-arg]
    with pytest.raises(ValidationError, match="may only contain"):
        Settings(_env_file=None, desktop_mode=True, desktop_token="a b;" * 12)  # type: ignore[call-arg]


def test_settings_force_loopback() -> None:
    with pytest.raises(ValidationError, match="127.0.0.1"):
        Settings(_env_file=None, desktop_mode=True, desktop_token=TOKEN, api_host="0.0.0.0")  # type: ignore[call-arg]  # noqa: S104
    pinned = Settings(_env_file=None, desktop_mode=True, desktop_token=TOKEN, api_host="localhost")  # type: ignore[call-arg]
    assert pinned.api_host == "127.0.0.1"


def test_settings_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TG_DESKTOP", "1")
    monkeypatch.setenv("TG_DESKTOP_TOKEN", TOKEN)
    monkeypatch.setenv("WEB_DIST_DIR", "/x/dist")
    settings = Settings(_env_file=None)  # type: ignore[call-arg]
    assert settings.desktop_mode and settings.desktop_token == TOKEN
    assert settings.web_dist_dir == "/x/dist"
    assert TOKEN not in repr(settings)


def test_settings_unset_is_off(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("TG_DESKTOP", "TG_DESKTOP_TOKEN", "WEB_DIST_DIR"):
        monkeypatch.delenv(name, raising=False)
    settings = Settings(_env_file=None)  # type: ignore[call-arg]
    assert (settings.desktop_mode, settings.desktop_token, settings.web_dist_dir) == (
        False,
        None,
        None,
    )
    # A token without the mode is inert (and unvalidated, like any unused setting).
    Settings(_env_file=None, desktop_token="x")  # type: ignore[call-arg]


def test_guard_needs_a_concrete_port(make_desktop: Callable[..., TestClient]) -> None:
    with pytest.raises(ValueError, match="bound port"):
        make_desktop(api_port=0).get("/api/health")


# --- Host -------------------------------------------------------------------------------------


def test_wrong_host_is_403_everywhere(desktop: TestClient) -> None:
    for host in ("evil.example", f"evil.example:{PORT}", "127.0.0.1", f"127.0.0.1:{PORT + 1}"):
        for path in ("/api/health", "/__desktop_boot", "/api/layouts", "/"):
            res = desktop.get(path, headers={"Host": host, "X-TG-Desktop-Token": TOKEN})
            assert res.status_code == 403, (host, path)


def test_localhost_host_is_allowed(make_desktop: Callable[..., TestClient]) -> None:
    client = make_desktop(base_url=f"http://localhost:{PORT}")
    assert client.get("/api/health").status_code == 200


def test_health_bypass_is_get_and_head_only(desktop: TestClient) -> None:
    assert desktop.head("/api/health").status_code != 403
    assert desktop.post("/api/health").status_code == 403
    assert desktop.delete("/api/health").status_code == 403
    assert desktop.post("/api/health", headers={"X-TG-Desktop-Token": TOKEN}).status_code != 403


def test_health_is_open_after_the_host_check(desktop: TestClient) -> None:
    res = desktop.get("/api/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"


# --- token ------------------------------------------------------------------------------------


def test_missing_token_is_403(desktop: TestClient) -> None:
    assert desktop.get("/api/layouts").status_code == 403
    assert desktop.get("/api/layouts", headers={"X-TG-Desktop-Token": "x" * 40}).status_code == 403
    assert desktop.get("/api/layouts", headers={"Cookie": "tg_desktop=nope"}).status_code == 403


def test_boot_sets_the_cookie_and_redirects(desktop: TestClient) -> None:
    res = boot(desktop)
    assert res.status_code == 302
    assert res.headers["location"] == "/"
    cookie = res.headers["set-cookie"]
    assert cookie.startswith(f"tg_desktop={TOKEN}")
    assert "HttpOnly" in cookie
    assert "SameSite=strict" in cookie or "SameSite=Strict" in cookie
    assert "Path=/" in cookie
    assert "Secure" not in cookie
    # The cookie now opens the API.
    assert desktop.get("/api/layouts").status_code == 200


@pytest.mark.parametrize("token", ["", "wrong", "d" * 39, "d" * 41])
def test_boot_with_a_bad_token_is_403(desktop: TestClient, token: str) -> None:
    res = boot(desktop, token)
    assert res.status_code == 403
    assert "set-cookie" not in res.headers
    assert desktop.get("/api/layouts").status_code == 403


def test_boot_without_a_token_is_403(desktop: TestClient) -> None:
    assert desktop.get("/__desktop_boot").status_code == 403


def test_boot_only_takes_get(desktop: TestClient) -> None:
    assert desktop.post("/__desktop_boot", params={"t": TOKEN}).status_code == 405


def test_cookie_and_header_are_both_accepted(desktop: TestClient) -> None:
    assert desktop.get("/api/layouts", headers={"Cookie": f"tg_desktop={TOKEN}"}).status_code == 200
    assert desktop.get("/api/layouts", headers={"X-TG-Desktop-Token": TOKEN}).status_code == 200


def test_boot_token_is_redacted_in_logs() -> None:
    line = f'GET /__desktop_boot?t={TOKEN} HTTP/1.1" 302'
    assert TOKEN not in redact(line)
    assert TOKEN not in redact(f"GET /__desktop_boot?x=1&t={TOKEN}&y=2")
    assert redact("GET /__desktop_boot?x=1&t=abc&y=2") == "GET /__desktop_boot?[redacted]"
    # Whatever the key looks like, e.g. percent-encoded.
    assert redact('GET /__desktop_boot?%74=abc HTTP/1.1" 302') == (
        'GET /__desktop_boot?[redacted] HTTP/1.1" 302'
    )
    assert "abc" not in redact("GET /__desktop_boot?%74=abc&x=1")
    assert redact("GET /api/other?t=abc") == "GET /api/other?t=abc"


# --- coexistence with the app's own auth and the alerts service -------------------------------


def test_app_auth_still_applies_after_the_guard(make_desktop: Callable[..., TestClient]) -> None:
    client = make_desktop(auth_password="sesame")
    # Past the guard, but not signed in.
    assert client.get("/api/layouts", headers={"X-TG-Desktop-Token": TOKEN}).status_code == 401
    assert client.get("/api/layouts").status_code == 403  # the guard answers first


def test_alerts_service_passes_with_both_headers(make_desktop: Callable[..., TestClient]) -> None:
    client = make_desktop(auth_password="sesame", alerts_internal_token=ALERTS_TOKEN)
    both = {"X-TG-Desktop-Token": TOKEN, "X-Alerts-Token": ALERTS_TOKEN}
    ws_headers = {**HOST, **both}
    assert client.get("/api/alerts", headers=both).status_code == 200
    # The alerts token alone is not a desktop credential.
    assert client.get("/api/alerts", headers={"X-Alerts-Token": ALERTS_TOKEN}).status_code == 403
    with client.websocket_connect("/ws", headers=ws_headers) as ws:  # no Origin: not a browser
        ws.send_json({"op": "events", "topics": []})
        assert ws.receive_json() == {"type": "events", "topics": []}


# --- WebSocket --------------------------------------------------------------------------------


def test_ws_without_credentials_is_rejected(desktop: TestClient) -> None:
    with (
        pytest.raises(WebSocketDisconnect),
        desktop.websocket_connect("/ws", headers={**HOST, "Origin": BASE}),
    ):
        pass


@pytest.mark.parametrize("origin", ["http://evil.example", f"http://127.0.0.1:{PORT + 1}", None])
def test_ws_cookie_with_a_bad_or_missing_origin_is_rejected(
    desktop: TestClient, origin: str | None
) -> None:
    headers = {**HOST, "Cookie": f"tg_desktop={TOKEN}"}
    if origin is not None:
        headers["Origin"] = origin
    with pytest.raises(WebSocketDisconnect), desktop.websocket_connect("/ws", headers=headers):
        pass


@pytest.mark.parametrize("origin", [BASE, f"http://localhost:{PORT}"])
def test_ws_good_origin_and_cookie_is_accepted(desktop: TestClient, origin: str) -> None:
    with desktop.websocket_connect(
        "/ws", headers={**HOST, "Origin": origin, "Cookie": f"tg_desktop={TOKEN}"}
    ) as ws:
        ws.send_json({"op": "events", "topics": []})
        assert ws.receive_json() == {"type": "events", "topics": []}


def test_ws_wrong_host_is_rejected(desktop: TestClient) -> None:
    headers = {"Host": "evil.example", "Origin": BASE, "Cookie": f"tg_desktop={TOKEN}"}
    with pytest.raises(WebSocketDisconnect), desktop.websocket_connect("/ws", headers=headers):
        pass


# --- with the static web app ------------------------------------------------------------------


def test_static_app_is_behind_the_guard(
    make_desktop: Callable[..., TestClient], tmp_path: Path
) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text(INDEX)
    client = make_desktop(web_dist_dir=str(dist))
    assert client.get("/").status_code == 403
    assert boot(client).status_code == 302
    assert client.get("/").text == INDEX
    assert client.get("/chart/AAPL").text == INDEX
    assert client.get("/", headers={"Host": "evil.example"}).status_code == 403
    # The boot path is never the SPA: a wrong token stays a 403.
    assert boot(client, "wrong").status_code == 403


def test_html_documents_forbid_framing_in_desktop_mode(
    make_desktop: Callable[..., TestClient], tmp_path: Path
) -> None:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(INDEX)
    (dist / "assets" / "index-abc.js").write_text("export {};")
    (dist / "assets" / "sandbox-worker-abc.js").write_text("self.onmessage = () => {};")
    client = make_desktop(web_dist_dir=str(dist))
    boot(client)
    for path in ("/", "/chart/AAPL", "/index.html"):
        csp = client.get(path).headers["content-security-policy"]
        assert csp == DESKTOP_DOCUMENT_CSP, path
        assert "frame-ancestors 'none'" in csp and "frame-src 'none'" in csp
    # Scripts keep no CSP of their own, and the sandbox worker keeps its own, unchanged.
    assert "content-security-policy" not in client.get("/assets/index-abc.js").headers
    worker = client.get("/assets/sandbox-worker-abc.js")
    assert worker.headers["content-security-policy"] == SANDBOX_WORKER_CSP
    # The framing CSP does not restrict anything but frames.
    assert not any(d in DESKTOP_DOCUMENT_CSP for d in ("default-src", "script-src", "worker-src"))


# --- off ---------------------------------------------------------------------------------------


def test_off_means_no_guard(tmp_path: Path) -> None:
    app = create_app(
        provider=NullProvider(),
        database_url=f"sqlite:///{tmp_path}/off.db",
        settings_override=Settings(_env_file=None),  # type: ignore[call-arg]
    )
    with TestClient(app, base_url="http://anything.example:1") as client:
        assert client.get("/api/health").status_code == 200
        assert client.get("/api/layouts").status_code == 200
        assert client.get("/__desktop_boot", params={"t": TOKEN}).status_code == 404


def test_log_redaction_keeps_the_access_log_args_a_tuple() -> None:
    """uvicorn's access formatter unpacks `record.args`; redacting must not replace it."""
    record = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        '%s - "%s %s HTTP/%s" %d',
        ("1.2.3.4:5", "GET", f"/__desktop_boot?t={TOKEN}", "1.1", 302),
        None,
    )
    RedactAuthToken().filter(record)
    assert record.args is not None and len(record.args) == 5
    assert TOKEN not in record.getMessage()


def test_mcp_clients_need_a_token_not_the_cookie(desktop: TestClient) -> None:
    call = {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}
    accept = {"accept": "application/json, text/event-stream"}
    assert boot(desktop).status_code == 302
    assert desktop.put("/api/server/mcp", json={"enabled": True}).json() == {"enabled": True}
    token = desktop.post("/api/me/mcp-tokens", json={"name": "t"}).json()["token"]
    desktop.cookies.clear()  # another program on this computer

    def status(headers: dict[str, str], path: str = "/api/mcp") -> int:
        return desktop.post(path, json=call, headers={**accept, **headers}).status_code

    good = {"authorization": f"Bearer {token}"}
    assert status(good) == 200
    assert status({}) == 403  # there is no sign-in here: never the owner without a token
    assert status({"authorization": ""}) == 401
    assert status({"authorization": "Bearer tg_mcp_nope"}) == 401
    assert status({**good, "host": "evil.example"}) == 403
    assert status({**good, "origin": "https://evil.example"}) == 403
    # The token opens nothing else.
    assert desktop.get("/api/watchlists", headers=good).status_code == 403
