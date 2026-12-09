"""`PUT /api/providers/{id}/config`: API keys entered in the app, stored in `app_meta`,
merged under the environment, applied to the running provider. Offline fake providers."""

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict
from test_stack_switch import _spec

from tickerglass_api.app import create_app
from tickerglass_api.models import AppMeta
from tickerglass_api.providers.demo import DemoProvider
from tickerglass_api.providers.registry import PROVIDERS, replace_stored_configs
from tickerglass_api.settings import Settings


class KeyedConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="KEYED_", env_file=None, extra="ignore", env_ignore_empty=True
    )

    api_key: SecretStr = Field(title="API key")
    base_url: str = Field(default="https://example.test", title="Base URL")
    limit: int | None = Field(default=None, ge=1)


class RecordingDemo(DemoProvider):
    instances: list["RecordingDemo"] = []

    def __init__(self, key: str) -> None:
        super().__init__()
        self.key = key
        RecordingDemo.instances.append(self)


def _make(settings: Settings, config: BaseSettings | None) -> RecordingDemo:
    assert isinstance(config, KeyedConfig)
    return RecordingDemo(config.api_key.get_secret_value())


@pytest.fixture(autouse=True)
def specs(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("KEYED_API_KEY", "KEYED_LIMIT", "MARKET_PROVIDER", "PROVIDER_SWITCHING"):
        monkeypatch.delenv(name, raising=False)
    RecordingDemo.instances = []
    replace_stored_configs({})
    monkeypatch.setitem(PROVIDERS, "keyed", _spec("keyed", _make, config=KeyedConfig))
    monkeypatch.setitem(PROVIDERS, "yahoo", _spec("yahoo", lambda *_: DemoProvider()))


@pytest.fixture
def db_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path}/p.db"


@pytest.fixture
def start(db_url: str) -> Iterator[Callable[..., TestClient]]:
    clients: list[TestClient] = []

    def make(**settings: Any) -> TestClient:
        s = Settings(
            _env_file=None,
            **{"live_poll_interval_s": 0.05, "provider_switch_cooldown_s": 0, **settings},
        )
        client = TestClient(create_app(settings_override=s, database_url=db_url))
        client.__enter__()
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.__exit__(None, None, None)


def put(client: TestClient, values: dict[str, str | None], provider: str = "keyed") -> Any:
    return client.put(f"/api/providers/{provider}/config", json={"values": values})


def entry(body: dict[str, Any], name: str = "api_key") -> dict[str, Any]:
    keyed = next(p for p in body["providers"] if p["id"] == "keyed")
    return next(f for f in keyed["config"] if f["name"] == name)


def provider(body: dict[str, Any]) -> dict[str, Any]:
    return next(p for p in body["providers"] if p["id"] == "keyed")


def test_save_configures_and_reports_the_app_as_source(
    start: Callable[..., TestClient],
) -> None:
    client = start()
    before = client.get("/api/providers").json()
    assert provider(before)["configured"] is False
    assert entry(before)["set"] is False and entry(before)["source"] is None

    resp = put(client, {"api_key": "sekret-123"})

    assert resp.status_code == 200
    body = resp.json()
    assert body == client.get("/api/providers").json()
    assert provider(body)["configured"] is True
    field = entry(body)
    assert field["set"] is True and field["source"] == "app"
    assert field["value"] is None and "sekret-123" not in resp.text


def test_stored_values_survive_a_restart(
    start: Callable[..., TestClient], monkeypatch: pytest.MonkeyPatch
) -> None:
    put(start(), {"api_key": "k1", "limit": "5"})
    replace_stored_configs({})
    again = start().get("/api/providers").json()
    assert provider(again)["configured"] is True
    assert entry(again, "limit")["value"] == 5 and entry(again, "limit")["source"] == "app"
    with start().app.state.sessionmaker() as s:  # type: ignore[attr-defined]
        assert s.get(AppMeta, "provider_config:keyed").value == {"api_key": "k1", "limit": "5"}


def test_environment_beats_the_stored_value(
    start: Callable[..., TestClient], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("KEYED_API_KEY", "from-env")
    monkeypatch.setenv("KEYED_LIMIT", "9")
    client = start()
    body = put(client, {"api_key": "from-app", "limit": "3", "base_url": "https://app.test"}).json()
    assert entry(body)["source"] == "env"
    assert entry(body, "limit")["source"] == "env" and entry(body, "limit")["value"] == 9
    # Not set in the environment: the stored value fills it.
    assert entry(body, "base_url")["source"] == "app"
    assert entry(body, "base_url")["value"] == "https://app.test"
    # The running config carries the environment's key.
    client.post("/api/providers/active", json={"id": "keyed"})
    assert RecordingDemo.instances[-1].key == "from-env"


def test_clear_with_null_or_empty(start: Callable[..., TestClient]) -> None:
    client = start()
    put(client, {"api_key": "k1", "base_url": "https://a.test"})
    body = put(client, {"api_key": None}).json()
    assert provider(body)["configured"] is False and entry(body)["source"] is None
    assert entry(body, "base_url")["source"] == "app"
    body = put(client, {"base_url": ""}).json()
    assert entry(body, "base_url")["source"] is None
    with client.app.state.sessionmaker() as s:  # type: ignore[attr-defined]
        assert s.get(AppMeta, "provider_config:keyed") is None


def test_unknown_provider_and_field(start: Callable[..., TestClient]) -> None:
    client = start()
    assert put(client, {"api_key": "x"}, "nope").status_code == 404
    bad = put(client, {"nonsense": "x"})
    assert bad.status_code == 400 and "nonsense" in bad.json()["detail"]
    assert put(client, {"anything": "x"}, "yahoo").status_code == 400


def test_invalid_value_is_422_without_echoing_it(start: Callable[..., TestClient]) -> None:
    client = start()
    resp = put(client, {"api_key": "k", "limit": "not-a-number-xyz"})
    assert resp.status_code == 422
    assert "limit" in resp.json()["detail"] and "not-a-number-xyz" not in resp.text
    assert provider(client.get("/api/providers").json())["configured"] is False


def test_active_provider_reloads_with_the_new_key(start: Callable[..., TestClient]) -> None:
    client = start(market_provider="keyed")
    assert client.get("/api/providers").json()["active"] == "keyed"
    assert not RecordingDemo.instances  # not configured: nothing built

    put(client, {"api_key": "first"})
    assert RecordingDemo.instances[-1].key == "first"
    assert client.get("/api/bars", params={"symbol": "AAPL", "interval": "1d"}).status_code == 200

    put(client, {"api_key": "second"})
    assert RecordingDemo.instances[-1].key == "second"
    assert client.get("/api/providers").json()["active"] == "keyed"


def test_switching_to_a_provider_keyed_in_the_app(start: Callable[..., TestClient]) -> None:
    client = start()
    refused = client.post("/api/providers/active", json={"id": "keyed"})
    assert refused.status_code == 409 and ".env" not in refused.text
    put(client, {"api_key": "k"})
    assert client.post("/api/providers/active", json={"id": "keyed"}).status_code == 200
    assert RecordingDemo.instances[-1].key == "k"
