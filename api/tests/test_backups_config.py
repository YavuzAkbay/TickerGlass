"""Backup settings entered in the app: `PUT /api/backups/config` and what they do to the runs."""

import json
import sqlite3
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from test_backups import FakeS3

from tickerglass_api.app import create_app
from tickerglass_api.backups import cli, config, targets
from tickerglass_api.backups.runner import BackupService
from tickerglass_api.settings import Settings

PASSWORD = "correct horse battery"
SECRET = "s3-secret-value-0123456789"
S3 = {
    "endpoint": "s3.example.com",
    "bucket": "tg",
    "accessKeyId": "AKIAEXAMPLE12345",
    "secretAccessKey": SECRET,
}


@pytest.fixture
def start(tmp_path: Path) -> Iterator[Callable[..., TestClient]]:
    """Starts an app on one shared database; calling again is a restart."""
    clients: list[TestClient] = []

    def make(**settings: Any) -> TestClient:
        while clients:
            clients.pop().__exit__(None, None, None)
        url = f"sqlite:///{tmp_path}/app.db"
        app = create_app(
            database_url=url,
            settings_override=Settings(
                _env_file=None, **{"market_provider": "demo", "database_url": url, **settings}
            ),
        )
        client = TestClient(app)
        client.__enter__()
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.__exit__(None, None, None)


@pytest.fixture
def s3(monkeypatch: pytest.MonkeyPatch) -> type[FakeS3]:
    monkeypatch.setattr(targets, "S3Client", FakeS3)
    monkeypatch.setattr(FakeS3, "objects", {})
    monkeypatch.setattr(FakeS3, "fail", {})
    monkeypatch.setattr(FakeS3, "configs", [])
    return FakeS3


def put(client: TestClient, **body: Any) -> dict[str, Any]:
    res = client.put("/api/backups/config", json=body)
    assert res.status_code == 200, res.text
    view: dict[str, Any] = res.json()
    return view


def refused(client: TestClient, **body: Any) -> str:
    before = client.get("/api/backups").json()["config"]
    res = client.put("/api/backups/config", json=body)
    assert res.status_code == 422, res.text
    assert client.get("/api/backups").json()["config"] == before
    return str(res.json()["detail"])


def backup(client: TestClient) -> dict[str, Any]:
    res = client.post("/api/backups/run")
    assert res.status_code == 202, res.text
    svc: BackupService = client.app.state.backups  # type: ignore[attr-defined]
    svc.join(60)
    run: dict[str, Any] = client.get(f"/api/backups/runs/{res.json()['runId']}").json()
    return run


def scheduled(client: TestClient) -> bool:
    on: bool = client.app.state.backup_scheduler.scheduled  # type: ignore[attr-defined]
    return on


def test_one_switch_is_enough(start: Callable[..., TestClient], tmp_path: Path) -> None:
    client = start()
    view = client.get("/api/backups").json()
    assert (view["enabled"], view["config"]["enabled"], scheduled(client)) == (False, False, False)
    view = put(client, enabled=True, tz="Europe/Istanbul")
    assert view["enabled"] and view["schedule"]["next"] and scheduled(client)
    assert view["config"]["folder"] is None
    assert view["schedule"]["tz"] == "Europe/Istanbul"
    assert backup(client)["status"] == "ok"
    assert list((tmp_path / "backups").glob("*.db.gz"))
    # Kept across a restart; off again keeps the files in the list.
    client = start()
    assert client.get("/api/backups").json()["enabled"] and scheduled(client)
    view = put(client, enabled=False)
    assert (view["enabled"], scheduled(client), len(view["files"])) == (False, False, 1)
    assert not start().get("/api/backups").json()["enabled"]


def test_time_retention_cache_and_folder(start: Callable[..., TestClient], tmp_path: Path) -> None:
    client = start()
    folder = tmp_path / "other disk"
    view = put(
        client,
        enabled=True,
        folder=str(folder),
        at="21:15",
        includeCache=True,
        keepDaily=14,
        keepWeekly=0,
        keepMonthly=3,
    )
    assert view["schedule"]["at"] == "21:15"
    assert view["retention"] == {"daily": 14, "weekly": 0, "monthly": 3}
    assert view["includeCache"] and view["config"]["folder"] == str(folder)
    assert backup(client)["status"] == "ok" and list(folder.glob("*.db.gz"))
    assert put(client, folder=None)["config"]["folder"] is None


def test_the_app_wins_over_the_environment(
    start: Callable[..., TestClient], tmp_path: Path
) -> None:
    env = {"backup_dir": str(tmp_path / "env"), "backup_passphrase": PASSWORD}
    client = start(**env)
    view = client.get("/api/backups").json()
    assert view["enabled"] and view["encrypted"]
    assert view["config"]["folder"] == str(tmp_path / "env")
    put(client, password=None, at="05:00")
    view = start(**env).get("/api/backups").json()
    assert (view["encrypted"], view["schedule"]["at"]) == (False, "05:00")
    assert view["config"]["folder"] == str(tmp_path / "env")  # not touched in the app


def test_bad_values_change_nothing(start: Callable[..., TestClient], tmp_path: Path) -> None:
    client = start()
    put(client, enabled=True)
    (tmp_path / "file").write_text("x")
    for body in (
        {"at": "25:00"},
        {"tz": "Mars/Base"},
        {"folder": "relative/path"},
        {"folder": str(tmp_path / "file" / "sub")},
        {"password": "short"},
        {"local": False},  # the only place
        {"s3": {**S3, "endpoint": "ftp://x"}},
        {"s3": {**S3, "secretAccessKey": ""}},
    ):
        assert "BACKUP_" not in refused(client, **body)


def test_a_folder_lost_with_the_container_is_refused(
    start: Callable[..., TestClient], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = start()
    monkeypatch.setattr(config, "_lost_on_update", lambda _: True)
    assert "container" in refused(client, enabled=True, folder=str(tmp_path / "x"))
    assert put(client, enabled=True)["enabled"]  # the standard folder is with the database


def test_password_encrypts_and_is_never_shown(
    start: Callable[..., TestClient], tmp_path: Path
) -> None:
    client = start()
    view = put(client, enabled=True, password=PASSWORD)
    assert view["encrypted"] and PASSWORD not in json.dumps(view)
    assert backup(client)["fileName"].endswith(".enc")
    with sqlite3.connect(tmp_path / "app.db") as con:
        (raw,) = con.execute(
            "SELECT value FROM app_meta WHERE key = ?", (config.CONFIG_KEY,)
        ).fetchone()
    assert PASSWORD not in str(raw)
    assert start().get("/api/backups").json()["encrypted"]


def test_an_unreadable_password_stops_backups(
    start: Callable[..., TestClient], tmp_path: Path
) -> None:
    put(start(), enabled=True, password=PASSWORD)
    (tmp_path / ".broker_key").unlink()  # e.g. the database was moved to another machine
    client = start()
    view = client.get("/api/backups").json()
    assert not view["enabled"] and not scheduled(client)
    assert (view["config"]["enabled"], view["config"]["problem"]) == (True, "password")
    assert client.post("/api/backups/run").status_code == 409
    # Another change does not make it forget; entering it again does.
    assert put(client, at="04:00")["config"]["problem"] == "password"
    view = put(client, password=PASSWORD)
    assert view["enabled"] and view["encrypted"] and view["config"]["problem"] is None


def test_online_storage(start: Callable[..., TestClient], s3: type[FakeS3]) -> None:
    client = start()
    view = put(client, enabled=True, s3=S3)
    assert view["config"]["s3"] == {
        "endpoint": "https://s3.example.com",
        "bucket": "tg",
        "region": "us-east-1",
        "accessKeyHint": "2345",
    }
    assert not view["config"]["local"]
    assert SECRET not in json.dumps(view) and S3["accessKeyId"] not in json.dumps(view)
    assert backup(client)["status"] == "ok" and s3.objects
    # Changing it without the keys keeps them; also after a restart.
    client = start()
    put(client, s3={"endpoint": S3["endpoint"], "bucket": "other"})
    assert (s3.configs[-1].bucket, s3.configs[-1].secret_access_key) == ("other", SECRET)
    assert "one place" in refused(client, s3=None)
    view = put(client, s3=None, local=True)
    assert view["config"]["s3"] is None and view["enabled"]


def test_the_cli_uses_the_app_settings(
    start: Callable[..., TestClient], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = start()
    put(client, enabled=True, password=PASSWORD)
    env = Settings(_env_file=None, database_url=f"sqlite:///{tmp_path}/app.db")
    monkeypatch.setattr(cli, "get_settings", lambda: env)
    assert cli.main(["run"]) == cli.EXIT_OK
    assert list((tmp_path / "backups").glob("*.enc"))
    (tmp_path / ".broker_key").unlink()
    with pytest.raises(SystemExit):
        cli.main(["run"])
