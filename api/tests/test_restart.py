"""`POST /api/server/restart` and the process replacing itself."""

import contextlib
import json
import os
import sqlite3
import subprocess
import sys
import time
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tickerglass_api import restart

HEADERS = {"X-TickerGlass-Request": "1"}


def test_not_offered_when_the_process_cannot(make_client: Callable[..., TestClient]) -> None:
    client = make_client()
    assert client.get("/api/backups").json()["canRestart"] is False
    assert client.post("/api/server/restart", headers=HEADERS).status_code == 501


def test_needs_the_header_and_waits_for_a_backup(
    make_client: Callable[..., TestClient], monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[bool] = []
    monkeypatch.setattr(restart, "available", lambda: True)
    monkeypatch.setattr(restart, "request", lambda: calls.append(True))
    client = make_client()
    assert client.post("/api/server/restart").status_code == 403
    service = client.app.state.backups  # type: ignore[attr-defined]
    service._active = 1
    assert client.post("/api/server/restart", headers=HEADERS).status_code == 409
    service._active = None
    assert calls == []
    res = client.post("/api/server/restart", headers=HEADERS)
    assert (res.status_code, res.json()) == (202, {"boot": restart.BOOT_ID})
    assert calls == [True]


@pytest.mark.skipif(sys.platform == "win32", reason="exec starts another process there")
def test_a_restored_backup_is_applied_by_a_restart(tmp_path: Path) -> None:
    """The real thing: a server process, a staged restore, one click."""
    env = {
        **{k: v for k, v in os.environ.items() if not k.startswith(("TG_", "BACKUP_", "AUTH_"))},
        "API_HOST": "127.0.0.1",
        "API_PORT": "0",
        "DATABASE_URL": f"sqlite:///{tmp_path}/app.db",
        "MARKET_PROVIDER": "demo",
    }
    process = subprocess.Popen(
        [sys.executable, "-m", "tickerglass_api"],
        cwd=tmp_path,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    try:
        assert process.stdout is not None

        def ready_port() -> int:
            assert process.stdout is not None
            for line in process.stdout:
                if line.startswith("TG_READY port="):
                    return int(line.split("=")[1])
            raise AssertionError("the server stopped")

        port = ready_port()

        def call(method: str, path: str, body: Any = None) -> tuple[Any, str | None]:
            request = urllib.request.Request(
                f"http://127.0.0.1:{port}/api{path}",
                method=method,
                data=None if body is None else json.dumps(body).encode(),
                headers={"content-type": "application/json", **HEADERS},
            )
            with urllib.request.urlopen(request, timeout=20) as res:
                return json.load(res), res.headers.get(restart.BOOT_HEADER)

        call("PUT", "/backups/config", {"enabled": True})
        call("POST", "/backups/run")
        for _ in range(100):
            state, _boot = call("GET", "/backups")
            if state["files"] and not state["running"]:
                break
            time.sleep(0.1)
        assert state["canRestart"] is True
        with sqlite3.connect(tmp_path / "app.db") as con:  # newer than the backup
            con.execute("CREATE TABLE after_backup (x)")
        con.close()
        call("POST", "/backups/restore", {"target": "local", "name": state["files"][0]["name"]})
        _, before = call("GET", "/health/ready")
        pid = process.pid
        answer, _ = call("POST", "/server/restart")
        assert answer == {"boot": before}
        after = before
        for _ in range(200):  # on the same port; refused while it is down
            with contextlib.suppress(OSError):
                _, after = call("GET", "/health/ready")
            if after != before:
                break
            time.sleep(0.1)
        assert after and after != before
        assert process.pid == pid and process.poll() is None
        state, _ = call("GET", "/backups")
        assert state["pending"] is None and state["lastRestore"]["status"] == "applied"
        with sqlite3.connect(tmp_path / "app.db") as con:
            names = {n for (n,) in con.execute("SELECT name FROM sqlite_master")}
        con.close()
        assert "after_backup" not in names
    finally:
        process.terminate()
        process.wait(20)
