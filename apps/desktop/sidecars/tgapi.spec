# PyInstaller spec of the desktop API sidecar (onedir). Built by scripts/build-sidecars.mjs:
#   uv run --project api --with pyinstaller==<pin> pyinstaller sidecars/tgapi.spec  (pins: the build script)
# Notes (from the Phase 0 spike):
#  - the app is imported by string at run time, so it is listed as a hidden import;
#  - `mcp.cli` needs optional deps and is excluded (the rest of `mcp` is collected);
#  - alembic loads the migration scripts by file path: they ship as data.
import os
import sys

from PyInstaller.utils.hooks import collect_all, collect_submodules

HERE = os.path.dirname(os.path.abspath(SPECPATH))  # noqa: F821 (apps/desktop)
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
API_SRC = os.path.join(ROOT, "api", "src")

datas, binaries, hidden = [], [], []
for pkg in ["tickerglass_api", "yfinance", "curl_cffi", "certifi", "alembic", "uvicorn", "sqlalchemy"]:
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hidden += h
hidden += collect_submodules("mcp", filter=lambda n: not n.startswith("mcp.cli"))
hidden += collect_submodules("uvicorn")
# uvicorn picks its websocket protocol implementation at run time (websockets_impl imports
# websockets.asyncio.server / .legacy ...): listing the bare package is not enough.
hidden += collect_submodules("websockets")
hidden += [
    "tickerglass_api.app",
    "websockets",
    "httptools",
    "watchfiles",
    "sqlalchemy.dialects.sqlite",
    "pydantic_settings",
    "jwt",
    "cryptography",
]
if sys.platform != "win32":  # uvloop does not exist on Windows (uvicorn uses asyncio there)
    hidden.append("uvloop")
datas += [(os.path.join(API_SRC, "tickerglass_api", "migrations"), "tickerglass_api/migrations")]

a = Analysis(  # noqa: F821
    [os.path.join(HERE, "sidecars", "launcher.py")],
    pathex=[API_SRC],
    binaries=binaries,
    datas=datas,
    hiddenimports=hidden,
    excludes=["mcp.cli", "tkinter", "pytest", "mypy", "ruff"],
)
pyz = PYZ(a.pure)  # noqa: F821
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="tgapi", console=True)  # noqa: F821
coll = COLLECT(exe, a.binaries, a.datas, name="tgapi")  # noqa: F821
