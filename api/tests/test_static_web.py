"""Serving the built web app from the API (static_web.py, opt-in via WEB_DIST_DIR)."""

import re
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from test_alerts import NullProvider

from tickerglass_api.app import create_app
from tickerglass_api.settings import Settings
from tickerglass_api.static_web import SANDBOX_WORKER_CSP, is_reserved

REPO = Path(__file__).resolve().parents[2]
INDEX = "<!doctype html><title>TickerGlass</title>"
WORKER = "self.onmessage = () => {};"


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text(INDEX)
    (root / "sw.js").write_text("// sw")
    (root / "manifest.webmanifest").write_text("{}")
    (root / "favicon.svg").write_text("<svg/>")
    (root / "assets" / "index-abc123.js").write_text("export {};")
    (root / "assets" / "chunk-abc123.mjs").write_text("export {};")
    (root / "assets" / "engine-abc123.wasm").write_bytes(b"\0asm\x01\0\0\0")
    (root / "assets" / "sandbox-worker-DaRYU3R5.js").write_text(WORKER)
    (tmp_path / "secret.txt").write_text("outside the dist dir")
    return root


@pytest.fixture
def make_web(tmp_path: Path) -> Iterator[Callable[..., TestClient]]:
    clients: list[TestClient] = []

    def make(**settings: Any) -> TestClient:
        app = create_app(
            provider=NullProvider(),
            database_url=f"sqlite:///{tmp_path}/web.db",
            settings_override=Settings(_env_file=None, **settings),  # type: ignore[call-arg]
        )
        client = TestClient(app)
        client.__enter__()  # lifespan: the open-mode owner user exists
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.__exit__(None, None, None)


@pytest.fixture
def web(make_web: Callable[..., TestClient], dist: Path) -> TestClient:
    return make_web(web_dist_dir=str(dist))


def test_serves_index_at_root(web: TestClient) -> None:
    res = web.get("/")
    assert res.status_code == 200
    assert res.text == INDEX
    assert res.headers["content-type"].startswith("text/html")


def test_spa_fallback_for_client_routes(web: TestClient) -> None:
    for path in ("/chart/AAPL", "/settings/server", "/some/deep/route"):
        res = web.get(path)
        assert res.status_code == 200, path
        assert res.text == INDEX


def test_api_ws_metrics_and_boot_are_not_shadowed(web: TestClient) -> None:
    # Unknown API paths are plain 404s, never index.html.
    for path in ("/api/nope", "/api/", "/api", "/ws", "/metrics", "/__desktop_boot"):
        res = web.get(path)
        assert res.status_code == 404, path
        assert INDEX not in res.text, path
    assert web.get("/api/health").json()["status"] == "ok"


def test_docs_paths_are_reserved(web: TestClient) -> None:
    for path in ("/docs", "/redoc", "/openapi.json", "/docs/x"):
        assert is_reserved(path), path
    assert INDEX not in web.get("/docs").text
    assert INDEX not in web.get("/redoc").text
    assert web.get("/openapi.json").json()["info"]["title"] == "TickerGlass API"
    assert INDEX not in web.get("/docs/nope").text


def test_reserved_prefix_matching() -> None:
    assert is_reserved("/api") and is_reserved("/api/x") and is_reserved("/ws")
    assert not is_reserved("/apix") and not is_reserved("/wsx") and not is_reserved("/")


def test_cache_headers(web: TestClient) -> None:
    assert web.get("/assets/index-abc123.js").headers["cache-control"] == (
        "public, max-age=31536000, immutable"
    )
    for path in ("/", "/index.html", "/sw.js", "/manifest.webmanifest", "/chart/AAPL"):
        assert web.get(path).headers["cache-control"] == "no-cache", path


def test_media_types(web: TestClient) -> None:
    def ctype(path: str) -> str:
        return web.get(path).headers["content-type"]

    assert ctype("/assets/index-abc123.js").startswith("text/javascript")
    assert ctype("/assets/chunk-abc123.mjs").startswith("text/javascript")
    assert ctype("/assets/engine-abc123.wasm") == "application/wasm"
    assert ctype("/manifest.webmanifest") == "application/manifest+json"
    assert ctype("/favicon.svg") == "image/svg+xml"


def test_missing_asset_is_404_not_index(web: TestClient) -> None:
    res = web.get("/assets/gone-123.js")
    assert res.status_code == 404
    assert INDEX not in res.text


def test_sandbox_worker_csp(web: TestClient) -> None:
    res = web.get("/assets/sandbox-worker-DaRYU3R5.js")
    assert res.status_code == 200
    assert res.headers["content-security-policy"] == SANDBOX_WORKER_CSP
    # Only the worker carries it.
    assert "content-security-policy" not in web.get("/assets/index-abc123.js").headers
    assert "content-security-policy" not in web.get("/").headers


@pytest.mark.parametrize(
    "path",
    [
        "/assets/%2e/sandbox-worker-DaRYU3R5.js",
        "/assets/%2e%2e/assets/sandbox-worker-DaRYU3R5.js",
        "/assets/SANDBOX-worker-DaRYU3R5.js",
        "/assets/sandbox-worker-dary3r5.js",
        "/assets/%2e%2e/index.html",
        "/%2e/index.html",
    ],
)
def test_non_canonical_paths_get_no_file(web: TestClient, path: str) -> None:
    """Only the canonical spelling of a file is served, so CSP and cache policy cannot be dodged."""
    res = web.get(path)
    assert res.status_code == 404, path
    assert WORKER not in res.text and INDEX not in res.text
    assert "immutable" not in res.headers.get("cache-control", "")


def test_canonical_paths_still_served(web: TestClient) -> None:
    res = web.get("/assets/sandbox-worker-DaRYU3R5.js")
    assert res.status_code == 200 and res.text == WORKER
    assert res.headers["content-security-policy"] == SANDBOX_WORKER_CSP
    index = web.get("/index.html")
    assert index.status_code == 200 and index.headers["cache-control"] == "no-cache"


def test_csp_matches_nginx_template() -> None:
    """One source of truth: the string the nginx images set and the one the API sets."""
    template = (REPO / "docker" / "nginx.conf.template").read_text()
    block = re.search(
        r"location ~ \^/assets/sandbox-worker-\[\^/\]\+\\\.js\$ \{(.*?)\n    \}", template, re.S
    )
    assert block is not None, "sandbox worker location not found in the nginx template"
    header = re.search(r'add_header Content-Security-Policy "([^"]*)"', block.group(1))
    assert header is not None
    assert header.group(1) == SANDBOX_WORKER_CSP
    vite = (REPO / "apps" / "web" / "vite.config.ts").read_text()
    constant = re.search(r"const SANDBOX_CSP =\s*\n?\s*\"([^\"]*)\"", vite)
    assert constant is not None
    assert constant.group(1) == SANDBOX_WORKER_CSP


@pytest.mark.parametrize(
    "path",
    [
        "/../secret.txt",
        "/%2e%2e/secret.txt",
        "/assets/../../secret.txt",
        "/assets/%2e%2e/%2e%2e/secret.txt",
        "/..%2fsecret.txt",
        "/%2e%2e%5csecret.txt",
        "//etc/passwd",
    ],
)
def test_path_traversal_blocked(web: TestClient, path: str) -> None:
    res = web.get(path)
    assert "outside the dist dir" not in res.text
    assert "root:" not in res.text


def test_symlink_out_of_the_dist_dir_blocked(web: TestClient, dist: Path, tmp_path: Path) -> None:
    (dist / "assets" / "link.txt").symlink_to(tmp_path / "secret.txt")
    res = web.get("/assets/link.txt")
    assert res.status_code == 404
    assert "outside the dist dir" not in res.text


def test_head_works_and_other_methods_reach_the_app(web: TestClient) -> None:
    assert web.head("/").status_code == 200
    assert web.post("/chart/AAPL").status_code == 404  # the app's own answer, not a page


def test_page_is_public_when_auth_is_on(make_web: Callable[..., TestClient], dist: Path) -> None:
    """A login page must load before anyone is signed in; the API stays behind auth."""
    client = make_web(web_dist_dir=str(dist), auth_password="sesame")
    assert client.get("/").text == INDEX
    assert client.get("/chart/AAPL").text == INDEX
    assert client.get("/assets/index-abc123.js").status_code == 200
    assert client.get("/api/layouts").status_code == 401


def test_missing_index_fails_fast(make_web: Callable[..., TestClient], tmp_path: Path) -> None:
    empty = tmp_path / "empty"
    empty.mkdir()
    with pytest.raises(ValueError, match="index.html"):
        make_web(web_dist_dir=str(empty))


def test_unset_changes_nothing(make_web: Callable[..., TestClient]) -> None:
    client = make_web()
    assert client.get("/").status_code == 404
    assert client.get("/chart/AAPL").status_code == 404
    assert client.get("/api/health").status_code == 200
    assert make_web(web_dist_dir="  ").get("/").status_code == 404


def test_miscased_index_is_never_served_as_a_distinct_file(web: TestClient) -> None:
    """`/INDEX.HTML` is a 404 on a case-insensitive filesystem (macOS, Windows: it resolves to
    the real file, which is refused as non-canonical). On a case-sensitive one (Linux) no such
    file exists, so it is an unknown SPA route and gets the shell with the shell's own policy."""
    res = web.get("/INDEX.HTML")
    assert res.status_code in (200, 404)
    if res.status_code == 200:
        assert res.text == INDEX
        assert res.headers["cache-control"] == "no-cache"
