"""Serve the built web app (`apps/web/dist`) from the API itself.

Opt-in: only when `WEB_DIST_DIR` is set (the desktop shell does; Docker and server deployments
leave it unset and nginx serves the files, so nothing here runs for them). Behaviour follows
`docker/nginx.conf.template`: files from the directory, anything else that is not an API path
falls back to `index.html` (the SPA's client-side routes), and the sandbox worker gets the CSP
that is the network boundary of user scripts (docs/indicators.md section 5a).

Unlike nginx, a missing `/assets/*` file is a 404, not `index.html` (a stale hashed chunk must
fail loudly, not parse HTML as a script), and cache headers are set here: nginx sets none, so
the API adds the policy the web app expects (immutable hashed assets, revalidated shell).

It is a middleware, not a route, so it can sit outside the app's auth (the page is public). It
only takes GET/HEAD requests for paths outside the reserved prefixes below, which therefore
never get `index.html`: they reach the app and 404 (or 401) as usual.
"""

import mimetypes
import os
import re
from pathlib import Path

from fastapi import FastAPI
from starlette.responses import FileResponse, PlainTextResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

#: Response CSP of the sandbox worker. Must equal the `add_header Content-Security-Policy` of the
#: `/assets/sandbox-worker-*.js` location in `docker/nginx.conf.template` (and `SANDBOX_CSP` in
#: `apps/web/vite.config.ts`); `tests/test_static_web.py` parses both and compares.
SANDBOX_WORKER_CSP = (
    "default-src 'none'; script-src 'unsafe-eval'; connect-src 'none'; worker-src 'none'"
)
#: Same pattern as the nginx location.
SANDBOX_WORKER_PATH = re.compile(r"^/assets/sandbox-worker-[^/]+\.js$")

#: Desktop mode only, on HTML documents: nothing may frame the app (clickjacking the local
#: IPC-capable window), and the app frames nothing (the web app embeds no iframes). Only framing
#: is limited, so scripts, workers and connections are unaffected (the sandbox worker has its own
#: stricter CSP above). Server deployments are unchanged: nginx owns their headers.
DESKTOP_DOCUMENT_CSP = "frame-ancestors 'none'; frame-src 'none'"

#: Path prefixes owned by the API: never answered with a file or `index.html`.
#: `/docs`, `/redoc` and `/openapi.json` are FastAPI's defaults (app.py leaves them enabled); they
#: stay reserved even if disabled, so they 404 instead of falling back to the shell.
RESERVED_PREFIXES = (
    "/api",
    "/ws",
    "/metrics",
    "/__desktop_boot",
    "/docs",
    "/redoc",
    "/openapi.json",
)

IMMUTABLE = "public, max-age=31536000, immutable"
REVALIDATE = "no-cache"

_MEDIA_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".map": "application/json",
    ".wasm": "application/wasm",
    ".webmanifest": "application/manifest+json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/vnd.microsoft.icon",
}


def is_reserved(path: str) -> bool:
    return any(path == p or path.startswith(p + "/") for p in RESERVED_PREFIXES)


def media_type(path: Path) -> str | None:
    return _MEDIA_TYPES.get(path.suffix.lower()) or mimetypes.guess_type(path.name)[0]


class StaticWeb:
    def __init__(self, root: Path, *, desktop: bool = False) -> None:
        self.desktop = desktop
        self.root = root.resolve()
        self.index = self.root / "index.html"
        if not self.index.is_file():
            raise ValueError(f"WEB_DIST_DIR {str(root)!r} has no index.html (build the web app)")

    def _file_for(self, path: str) -> Path | None:
        """The file under the root that `path` names, or None (also for anything that would
        resolve outside it: `..` segments, absolute-looking parts, symlinks pointing out)."""
        rel = path.lstrip("/")
        if not rel or "\0" in rel or "\\" in rel:
            return None
        try:
            target = (self.root / rel).resolve()
            target.relative_to(self.root)
        except (ValueError, OSError):
            return None
        return target if target.is_file() else None

    def _is_canonical(self, file: Path, path: str) -> bool:
        """True when `path` spells `file` exactly: no `.`/`..` segments, and the case of every
        part matches the name on disk (`resolve()` keeps the requested case on a case-insensitive
        filesystem, macOS and Windows)."""
        rel = file.relative_to(self.root)
        if path != "/" + rel.as_posix():
            return False
        parent = self.root
        for part in rel.parts:
            try:
                if part not in os.listdir(parent):
                    return False
            except OSError:
                return False
            parent = parent / part
        return True

    def _file_response(self, file: Path, rel: str) -> Response:
        """`rel` is the canonical path of `file` under the root (posix, no leading slash)."""
        headers = {
            "Cache-Control": IMMUTABLE if rel.startswith("assets/") else REVALIDATE,
        }
        if SANDBOX_WORKER_PATH.fullmatch("/" + rel):
            headers["Content-Security-Policy"] = SANDBOX_WORKER_CSP
        elif self.desktop and file.suffix.lower() in (".html", ".htm"):
            headers["Content-Security-Policy"] = DESKTOP_DOCUMENT_CSP
        return FileResponse(file, media_type=media_type(file), headers=headers)

    async def respond(self, scope: Scope, receive: Receive, send: Send) -> None:
        path: str = scope["path"]
        file = self._file_for(path)
        response: Response
        if file is not None:
            if self._is_canonical(file, path):
                response = self._file_response(file, path.lstrip("/"))
            else:
                # A non-canonical spelling (`/./`, `/../`, other case on a case-insensitive
                # filesystem) of a real file: CSP and cache policy key on the canonical path, so
                # only that one is served.
                response = PlainTextResponse("Not Found", status_code=404)
        elif path.startswith("/assets/"):
            response = PlainTextResponse("Not Found", status_code=404)
        else:
            response = self._file_response(self.index, "index.html")
        await response(scope, receive, send)


class StaticWebMiddleware:
    """Pure ASGI. Answers GET/HEAD for every path that is not the API's; the rest (reserved
    prefixes, other methods, WebSockets) goes to the app untouched. It sits outside the app's
    auth middleware on purpose: the page and its assets are public (a login page must load
    before anyone is signed in), the data behind `/api` is not."""

    def __init__(self, app: ASGIApp, static: StaticWeb) -> None:
        self.app = app
        self.static = static

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] == "http"
            and scope["method"] in ("GET", "HEAD")
            and not is_reserved(scope["path"])
        ):
            await self.static.respond(scope, receive, send)
            return
        await self.app(scope, receive, send)


def add_static_web(app: FastAPI, dist_dir: str, *, desktop: bool = False) -> None:
    """Fails now (not on the first request) when the directory has no built app. `desktop` adds
    the framing CSP to HTML documents."""
    app.add_middleware(StaticWebMiddleware, static=StaticWeb(Path(dist_dir), desktop=desktop))
