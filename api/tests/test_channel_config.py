"""Channels configured in the app (notifications/channel_config.py): storage, precedence over
and under the environment, delivery, the SSRF rule, the routes and the Telegram chat finder."""

# ruff: noqa: F811  (the `net` and `smtp` fixtures are imported)

import io
import json
import logging
import smtplib
import socket
import sqlite3
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from multiuser import Multi, system_maker
from test_alerts import create, fire
from test_notifications import (  # noqa: F401
    T0,
    FakeNet,
    FakeSMTP,
    http_error,
    net,
    run,
    smtp,
)

from tickerglass_api import models as m
from tickerglass_api.app import create_app
from tickerglass_api.notifications import CHANNELS, channel_config
from tickerglass_api.notifications.channel_config import channel_settings
from tickerglass_api.notifications.dispatcher import Dispatcher
from tickerglass_api.settings import Settings

TOKEN = "123456:AAsecret-token_value"
#: Valid app values per channel; every secret contains "s3cret".
CONFIGS: dict[str, dict[str, str]] = {
    "webhook": {
        "alerts_webhook_url": "https://hook.example/s3cret",
        "alerts_webhook_secret": "s3cret-hmac",
    },
    "telegram": {"telegram_bot_token": "1:s3cret", "telegram_chat_id": "-1001"},
    "email": {
        "smtp_host": "smtp.example.com",
        "smtp_port": "2525",
        "smtp_user": "me",
        "smtp_password": "s3cret-pass",
        "smtp_from": "TickerGlass <me@example.com>",
        "smtp_to": "a@example.com, b@example.com",
        "smtp_tls": "none",
    },
    "ntfy": {
        "ntfy_url": "https://ntfy.example/topic",
        "ntfy_token": "s3cret-ntfy",
        "ntfy_priority": "high",
    },
    "gotify": {
        "gotify_url": "https://gotify.example",
        "gotify_token": "s3cret-gotify",
        "gotify_priority": "7",
    },
    "apprise": {
        "apprise_url": "https://apprise.example/s3cret",
        "apprise_urls": "mailto://u:s3cret@example.com",
        "apprise_tag": "ops",
    },
    "slack": {"slack_webhook_url": "https://hooks.slack.com/services/s3cret"},
    "mattermost": {
        "mattermost_webhook_url": "https://mm.example/hooks/s3cret",
        "mattermost_channel": "town-square",
    },
}
MakeClient = Callable[..., TestClient]


def url(channel: str) -> str:
    return f"/api/alerts/channels/{channel}/config"


def put(client: TestClient, channel: str, values: dict[str, Any] | None = None) -> Any:
    return client.put(url(channel), json={"values": CONFIGS[channel] if values is None else values})


def entry(client_json: dict[str, Any], channel: str) -> dict[str, Any]:
    return next(c for c in client_json["channels"] if c["id"] == channel)


def fields(client_json: dict[str, Any], channel: str) -> dict[str, dict[str, Any]]:
    return {f["name"]: f for f in entry(client_json, channel)["fields"]}


def rows(tmp_path: Path, db: str = "a0.db") -> dict[str, str]:
    with sqlite3.connect(tmp_path / db) as conn:
        found = conn.execute(
            "SELECT key, value FROM app_meta WHERE key LIKE 'channel_config:%'"
        ).fetchall()
    return dict(found)


def test_specs_follow_the_channel_order_and_settings_fields() -> None:
    assert tuple(channel_config.SPECS) == CHANNELS
    for spec in channel_config.SPECS.values():
        assert all(f.name in Settings.model_fields for f in spec)


@pytest.mark.parametrize("channel", CHANNELS)
def test_save_read_delete(channel: str, make_client: MakeClient, tmp_path: Path) -> None:
    client = make_client()
    before = client.get("/api/alerts/channels/config").json()
    assert [c["id"] for c in before["channels"]] == list(CHANNELS)
    assert entry(before, channel)["source"] is None and not entry(before, channel)["configured"]

    res = put(client, channel)
    assert res.status_code == 200, res.text
    got = entry(res.json(), channel)
    assert got["configured"] is True and got["source"] == "app"
    assert res.json() == client.get("/api/alerts/channels/config").json()
    for f in got["fields"]:
        assert f["set"] is True
        if f["secret"]:
            assert f["value"] is None
    assert "s3cret" not in res.text
    assert client.get("/api/alerts/channels").json()[channel]["configured"] is True
    # Sealed at rest.
    (stored,) = rows(tmp_path).values()
    assert "s3cret" not in stored and "example" not in stored

    for _ in range(2):  # idempotent
        gone = client.delete(url(channel))
        assert gone.status_code == 200 and entry(gone.json(), channel)["source"] is None
    assert rows(tmp_path) == {}
    assert client.get("/api/alerts/channels").json()[channel]["configured"] is False


def test_values_hints_merge_and_clear(make_client: MakeClient) -> None:
    client = make_client()
    put(client, "ntfy")
    got = fields(put(client, "slack").json(), "slack")
    assert got["slack_webhook_url"]["hint"] == "https://hooks.slack.com/…"
    ntfy = fields(client.get("/api/alerts/channels/config").json(), "ntfy")
    assert ntfy["ntfy_url"]["value"] == "https://ntfy.example/topic"
    assert ntfy["ntfy_priority"]["value"] == "4" and ntfy["ntfy_token"]["hint"] is None
    # An omitted field is kept, null or blank clears it.
    res = put(client, "ntfy", {"ntfy_priority": " ", "ntfy_url": " https://ntfy.example/other "})
    got = fields(res.json(), "ntfy")
    assert got["ntfy_token"]["set"] and not got["ntfy_priority"]["set"]
    assert got["ntfy_url"]["value"] == "https://ntfy.example/other"
    res = put(client, "ntfy", {"ntfy_token": None})
    assert not fields(res.json(), "ntfy")["ntfy_token"]["set"]
    assert put(client, "ntfy", {"ntfy_url": None}).json()["detail"] == "Enter the ntfy address"


@pytest.mark.parametrize(
    ("channel", "values", "detail"),
    [
        ("ntfy", {"ntfy_url": "ntfy.sh/t"}, "The ntfy address must start with http"),
        ("ntfy", {"ntfy_url": "https://ntfy.sh"}, "must end with a topic name"),
        ("ntfy", {"ntfy_url": "https://ntfy.sh/t?x=1"}, "question mark"),
        ("ntfy", {"ntfy_url": "https://u:s3cret@ntfy.sh/t"}, "user name or password"),
        ("ntfy", {"ntfy_url": "https://ntfy.sh/t", "ntfy_priority": "9"}, "between 1 and 5"),
        ("telegram", {"telegram_bot_token": TOKEN}, "Enter a chat ID"),
        ("telegram", {"telegram_bot_token": "s3cret/../x"}, "Telegram bot token"),
        ("email", {"smtp_port": "70000"}, "between 1 and 65535"),
        ("email", {"smtp_from": "nobody"}, "sender must be an email"),
        ("email", {"smtp_to": "a@b.c, nope"}, "recipients must be email"),
        ("email", {"smtp_host": "smtp://x.com"}, "mail server name"),
        ("email", {"smtp_tls": "tls"}, "security option"),
        ("email", {"smtp_password": "s3cret\nRCPT"}, "line breaks"),
        ("gotify", {"gotify_token": "s3cret" * 400}, "too long"),
    ],
)
def test_validation_messages(
    make_client: MakeClient, channel: str, values: dict[str, str], detail: str
) -> None:
    res = put(make_client(), channel, values)
    assert res.status_code == 422 and detail in res.json()["detail"], res.text
    assert "s3cret" not in res.text and "_" not in res.json()["detail"]


def test_bad_requests_do_not_echo_secrets(make_client: MakeClient) -> None:
    client = make_client()
    assert put(client, "slack", {"nope": "x"}).status_code == 400
    for body in ({"values": {"slack_webhook_url": ["s3cret"]}}, {"valuez": "s3cret"}):
        res = client.put(url("slack"), json=body)
        assert res.status_code == 422 and "s3cret" not in res.text
    assert put(client, "sms", {}).status_code == 422


def test_environment_wins_and_locks(make_client: MakeClient, net: FakeNet) -> None:
    client = make_client(
        ntfy_url="https://env.example/envtopic",
        gotify_url="http://u:pw@gotify.lan",
        gotify_token="ENVTOKEN",
    )
    got = client.get("/api/alerts/channels/config").json()
    assert entry(got, "ntfy")["source"] == "env"
    ntfy = fields(got, "ntfy")["ntfy_url"]
    assert ntfy["value"] is None and ntfy["hint"] == "https://env.example/…"
    assert not fields(got, "ntfy")["ntfy_priority"]["set"]
    gotify = fields(got, "gotify")
    assert gotify["gotify_url"]["value"] is None and gotify["gotify_token"]["value"] is None
    assert "pw@" not in json.dumps(got) and "ENVTOKEN" not in json.dumps(got)
    assert put(client, "ntfy").status_code == 409
    # A stored row (from before the environment was set) is ignored completely.
    channel_config.replace_stored({"ntfy": {"ntfy_url": "https://app.example/t"}})
    assert client.post("/api/alerts/channels/ntfy/test").status_code == 200
    assert net.last.full_url == "https://env.example/"
    assert client.delete(url("ntfy")).status_code == 200


def test_environment_and_app_values_are_never_mixed(make_client: MakeClient, net: FakeNet) -> None:
    client = make_client(ntfy_token="ENVTOKEN", smtp_port=25, smtp_password="ENVPASS")
    assert put(client, "ntfy", {"ntfy_url": "https://ntfy.example/t"}).status_code == 200
    assert client.post("/api/alerts/channels/ntfy/test").status_code == 200
    assert net.last.get_header("Authorization") is None
    put(client, "email", {"smtp_host": "h.example", "smtp_from": "a@b.c", "smtp_to": "d@e.f"})
    raw = client.app.state.settings  # type: ignore[attr-defined]
    merged = channel_settings(raw)
    assert (merged.smtp_port, merged.smtp_password, merged.ntfy_token) == (587, None, None)
    assert channel_settings(merged) is merged and raw.ntfy_url is None


def test_survives_a_restart(tmp_path: Path) -> None:
    database = f"sqlite:///{tmp_path}/r.db"

    def start() -> TestClient:
        settings = Settings(_env_file=None)  # type: ignore[call-arg]
        return TestClient(create_app(database_url=database, settings_override=settings))

    with start() as client:
        assert put(client, "slack").status_code == 200
    channel_config.replace_stored({})
    with start() as client:
        got = client.get("/api/alerts/channels/config").json()
        assert entry(got, "slack")["source"] == "app" and entry(got, "slack")["configured"]


def test_unopenable_row_is_not_configured(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    database = f"sqlite:///{tmp_path}/r.db"

    def start(secret: str) -> TestClient:
        settings = Settings(_env_file=None, broker_secret_key=secret)  # type: ignore[call-arg]
        return TestClient(create_app(database_url=database, settings_override=settings))

    with start("A" * 43 + "=") as client:
        put(client, "slack")
    caplog.set_level(logging.WARNING)
    with start("B" * 43 + "=") as client:
        got = client.get("/api/alerts/channels/config").json()
        assert entry(got, "slack")["source"] is None
    assert "ignoring the stored 'slack'" in caplog.text and "s3cret" not in caplog.text


def test_ephemeral_key_refuses_to_save(make_client: MakeClient) -> None:
    client = make_client()
    client.app.state.channel_box.ephemeral = True  # type: ignore[attr-defined]
    res = put(client, "slack")
    assert res.status_code == 409 and "restarts" in res.json()["detail"]


def test_running_dispatcher_delivers_alerts_and_digests(
    make_client: MakeClient, net: FakeNet
) -> None:
    client = make_client()
    state = client.app.state  # type: ignore[attr-defined]
    # Built before the channel is saved, like the server's own.
    dispatcher = Dispatcher(system_maker(state.engine), state.settings)
    client.portal.call(state.dispatcher.stop)  # type: ignore[union-attr]
    alert = create(client, notify={"slack": True})
    put(client, "slack")
    fire(client, alert)
    assert client.get("/api/digest/prefs").status_code == 200
    prefs = client.put("/api/digest/prefs", json={"channels": ["slack"]})
    assert prefs.status_code == 200, prefs.text
    sent = client.post("/api/digest/send-now?edition=close")
    assert sent.status_code == 200, sent.text
    assert run(dispatcher, T0.replace(year=2100)) == 2
    assert [r.full_url for r in net.requests] == [CONFIGS["slack"]["slack_webhook_url"]] * 2
    with system_maker(state.engine)() as session:
        statuses = [d.status for d in session.query(m.AlertDelivery)]
    assert statuses == ["sent", "sent"]


@pytest.mark.parametrize(
    ("channel", "values", "destination"),
    [
        ("webhook", {"alerts_webhook_url": "https://s.example/x"}, "alerts_webhook_url"),
        ("ntfy", {"ntfy_url": "https://s.example/t"}, "ntfy_url"),
        ("gotify", {"gotify_url": "https://s.example", "gotify_token": "s3cret"}, "gotify_url"),
        ("apprise", {"apprise_url": "https://s.example/notify"}, "apprise_url"),
        ("slack", {"slack_webhook_url": "https://s.example/x"}, "slack_webhook_url"),
        ("mattermost", {"mattermost_webhook_url": "https://s.example/x"}, "mattermost_webhook_url"),
    ],
)
def test_ssrf_rule_of_app_addresses(
    make_client: MakeClient,
    net: FakeNet,
    fake_dns: dict[str, list[str]],
    channel: str,
    values: dict[str, str],
    destination: str,
) -> None:
    fake_dns["s.example"] = ["192.168.1.5"]
    open_ = make_client()
    res = put(open_, channel, values)
    assert res.status_code == 422 and "sign-in" in res.json()["detail"]
    # Refused at send time too (the name turned private after saving).
    fake_dns["s.example"] = ["93.184.216.34"]
    assert put(open_, channel, values).status_code == 200
    fake_dns["s.example"] = ["127.0.0.1"]
    bad = open_.post(f"/api/alerts/channels/{channel}/test")
    assert bad.json()["detail"] == "destination not allowed" and net.requests == []

    for allowed in (
        {"desktop_mode": True, "desktop_token": "d" * 32},
        {"auth_password": "pw"},
        {"alerts_webhook_allow_private": True},
    ):
        client = make_client(**allowed)
        client.headers["x-tg-desktop-token"] = "d" * 32
        if "desktop_mode" in allowed:
            client.base_url = client.base_url.copy_with(host="127.0.0.1", port=8000)
        if "auth_password" in allowed:
            assert client.post("/api/auth/login", json={"password": "pw"}).status_code == 204
        res = put(client, channel, values)
        assert res.status_code == 200, res.text
        assert client.post(f"/api/alerts/channels/{channel}/test").status_code == 200

    env = make_client(**{destination: values[destination]}, gotify_token="s3cret")
    assert env.post(f"/api/alerts/channels/{channel}/test").status_code == 200


@pytest.mark.parametrize("tls", ["starttls", "ssl", "none"])
def test_ssrf_rule_of_the_mail_server(
    make_client: MakeClient,
    fake_dns: dict[str, list[str]],
    monkeypatch: pytest.MonkeyPatch,
    tls: str,
) -> None:
    fake_dns["mail.lan"] = ["10.0.0.9"]
    values = {"smtp_host": "mail.lan", "smtp_from": "a@b.c", "smtp_to": "d@e.f", "smtp_tls": tls}
    open_ = make_client()
    assert "sign-in" in put(open_, "email", values).json()["detail"]
    fake_dns["mail.lan"] = ["93.184.216.34"]
    assert put(open_, "email", values).status_code == 200
    # The real smtplib subclass: it checks, then connects to the checked address only.
    tried: list[tuple[str, int]] = []

    def connect(address: tuple[str, int], *a: Any, **kw: Any) -> socket.socket:
        tried.append(address)
        raise ConnectionRefusedError("refused")

    monkeypatch.setattr(socket, "create_connection", connect)
    res = open_.post("/api/alerts/channels/email/test")
    assert res.status_code == 502 and tried == [("93.184.216.34", 587)]
    fake_dns["mail.lan"] = ["10.0.0.9"]
    res = open_.post("/api/alerts/channels/email/test")
    assert res.json()["detail"] == "destination not allowed" and len(tried) == 1


def test_private_mail_server_from_env_or_with_the_flag(
    make_client: MakeClient, fake_dns: dict[str, list[str]], smtp: type[FakeSMTP]
) -> None:
    fake_dns["mail.lan"] = ["10.0.0.9"]
    values = {"smtp_host": "mail.lan", "smtp_from": "a@b.c", "smtp_to": "d@e.f"}
    env = make_client(**values)
    assert env.post("/api/alerts/channels/email/test").status_code == 200
    flag = make_client(alerts_webhook_allow_private=True)
    assert put(flag, "email", values).status_code == 200
    assert flag.post("/api/alerts/channels/email/test").status_code == 200
    assert len(smtp.instances) == 2


@pytest.mark.parametrize(
    ("channel", "field", "other"),
    [
        ("gotify", "gotify_url", "https://elsewhere.example"),
        ("gotify", "gotify_url", "http://gotify.example"),
        ("ntfy", "ntfy_url", "https://elsewhere.example/topic"),
        ("email", "smtp_host", "elsewhere.example"),
        ("apprise", "apprise_url", "https://elsewhere.example/notify"),
    ],
)
def test_a_new_server_needs_the_secret_again(
    make_client: MakeClient, channel: str, field: str, other: str
) -> None:
    client = make_client()
    put(client, channel)
    res = put(client, channel, {field: other})
    assert res.status_code == 422 and "again" in res.json()["detail"]
    secret = next(
        f
        for f in ("gotify_token", "ntfy_token", "smtp_password", "apprise_urls")
        if f in CONFIGS[channel]
    )
    assert put(client, channel, {field: other, secret: "again"}).status_code == 200


def test_admin_only(multi: Multi) -> None:
    alice = multi.alice
    assert alice.get("/api/alerts/channels/config").status_code == 403
    assert put(alice, "slack").status_code == 403
    assert alice.delete(url("slack")).status_code == 403
    res = alice.post("/api/alerts/channels/telegram/chats", json={"botToken": TOKEN})
    assert res.status_code == 403
    assert multi.owner.get("/api/alerts/channels/config").status_code == 200


class Telegram:
    """Answers `urlopen` per Bot API method."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.urls: list[str] = []
        self.error: int | None = None
        self.updates: list[dict[str, Any]] = []
        monkeypatch.setattr(urllib.request, "urlopen", self)

    def __call__(self, req: urllib.request.Request, timeout: float | None = None) -> io.BytesIO:
        self.urls.append(req.full_url)
        assert timeout == 10.0
        if self.error is not None:
            raise http_error(self.error)
        result: Any = self.updates
        if req.full_url.endswith("/getMe"):
            result = {"username": "my_bot"}
        return io.BytesIO(json.dumps({"ok": True, "result": result}).encode())


def test_telegram_chats(make_client: MakeClient, monkeypatch: pytest.MonkeyPatch) -> None:
    api = Telegram(monkeypatch)
    me = {"id": 5, "type": "private", "first_name": "Ada", "last_name": "L"}
    group = {"id": -100, "type": "supergroup", "title": "Traders"}
    api.updates = [
        {"update_id": 1, "message": {"chat": me}},
        {"update_id": 2, "my_chat_member": {"chat": group}},
        {"update_id": 3, "channel_post": {"chat": {"id": -7, "type": "channel", "title": "News"}}},
        {"update_id": 4, "edited_message": {"chat": me}},
    ]
    client = make_client()
    path = "/api/alerts/channels/telegram/chats"
    res = client.post(path, json={})
    assert res.status_code == 422 and res.json()["detail"] == "Enter the bot token first"
    res = client.post(path, json={"botToken": TOKEN})
    assert res.json() == {
        "bot": "my_bot",
        "chats": [
            {"id": "5", "title": "Ada L", "type": "private"},
            {"id": "-7", "title": "News", "type": "channel"},
            {"id": "-100", "title": "Traders", "type": "supergroup"},
        ],
    }
    assert api.urls[-1] == f"https://api.telegram.org/bot{TOKEN}/getUpdates"
    put(client, "telegram")
    assert client.post(path, json={"botToken": None}).status_code == 200
    assert "bot1:s3cret/" in api.urls[-1]

    sent = len(api.urls)
    assert client.post(path, json={"botToken": "1:x/../../y"}).status_code == 422
    assert len(api.urls) == sent
    for code, status, text in [
        (401, 422, "does not accept"),
        (404, 422, "does not accept"),
        (409, 502, "webhook is set"),
        (500, 502, "error 500"),
    ]:
        api.error = code
        res = client.post(path, json={"botToken": TOKEN})
        assert res.status_code == status and text in res.json()["detail"]
        assert TOKEN not in res.text


def test_telegram_chats_unreachable(
    make_client: MakeClient, net: FakeNet, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    net.script = [urllib.error.URLError(f"bad {TOKEN}")]
    res = make_client().post("/api/alerts/channels/telegram/chats", json={"botToken": TOKEN})
    assert res.status_code == 502 and "Could not reach Telegram" in res.json()["detail"]
    assert TOKEN not in res.text and TOKEN not in caplog.text


def test_test_route_says_what_went_wrong_without_secrets(
    make_client: MakeClient, net: FakeNet, smtp: type[FakeSMTP]
) -> None:
    client = make_client(alerts_webhook_allow_private=True)  # so smtplib.SMTP is the fake
    put(client, "telegram")
    net.script = [http_error(400, {"description": "chat not found"})]
    res = client.post("/api/alerts/channels/telegram/test")
    assert res.status_code == 502 and res.json()["detail"] == "Telegram HTTP 400: chat not found"
    put(client, "email")
    smtp.error = smtplib.SMTPAuthenticationError(535, b"no s3cret-pass at https://x.example/k")
    res = client.post("/api/alerts/channels/email/test")
    assert res.json()["detail"] == "SMTP 535: no *** at (address)"
