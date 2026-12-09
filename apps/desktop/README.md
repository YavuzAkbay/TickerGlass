# TickerGlass desktop (Tauri v2)

Phase 2 of the desktop plan: a native shell that runs the bundled API and alerts service on the
user's machine and shows the web app (served by the API on `127.0.0.1`). macOS Apple Silicon only
for now; platform-specific code is behind `cfg`.

## Develop

```sh
# one-time: Rust (rustup, stable), then
pnpm --filter @tickerglass/desktop sidecars   # web + PyInstaller API + Node alerts -> src-tauri/resources/
pnpm --filter @tickerglass/desktop dev        # sidecars (skipped when up to date) + tauri dev
pnpm --filter @tickerglass/desktop cargo:test
pnpm --filter @tickerglass/desktop cargo:lint # fmt --check + clippy -D warnings
pnpm --filter @tickerglass/desktop build:debug
```

`sidecars -- --force` rebuilds everything; `--only=web,api,alerts` picks steps. The pinned Node
version and its SHA-256, and the exact PyInstaller versions, are in `scripts/build-sidecars.mjs`
(fingerprints hash file contents). `TG_RESOURCE_DIR=<dir>` makes a debug build use another
resources folder (same layout); release builds ignore it.

## Design notes

- **Bundle id** `app.tickerglass.desktop` lives only in `src-tauri/tauri.conf.json` (placeholder
  until locked before Phase 5). Product name `TickerGlass`. The version comes from
  `src-tauri/Cargo.toml` and must equal the root `VERSION` (sync script: Phase 5).
- **Layout** inside the app's resources: `api/tgapi/tgapi` (PyInstaller onedir), `alerts/node` +
  `alerts/dist` + `alerts/node_modules/{isolated-vm,node-gyp-build}` + `alerts/alerts-launch.mjs`,
  `web/` (the API serves it).
- **Port**: `preferredPort` (default `47821`; the webview origin includes the port, so
  `localStorage` survives) is tried on every launch. If it is busy the API binds a free one
  (`API_PORT=0`) for that launch only, nothing is saved, a warning is logged, the `port-fallback`
  event is emitted and the splash status carries `portFallback`. An API that dies before it is
  ready on a fixed port is retried once on port 0.
- **Window**: the main window may only navigate to its own `http://127.0.0.1:<port>`; other web
  links open in the system browser. IPC commands (`get_status`, `show_logs`, `retry_start`) answer
  the splash only. The splash's "Try again" restarts the boot after a failure.
- **Secrets**: a fresh 32-byte hex `TG_DESKTOP_TOKEN` per launch (only handed to the webview in the
  boot URL and to the sidecars' environment); `ALERTS_INTERNAL_TOKEN` is generated once in
  `<data>/.alerts_token` (0600). Tokens are redacted from the sidecar logs.
- **Parent death**: the shell keeps each sidecar's stdin pipe open. If the shell dies for any
  reason (even SIGKILL) the kernel closes it, the sidecar sees EOF (`sidecars/launcher.py` thread,
  `sidecars/alerts-launch.mjs`), and stops itself (SIGTERM, hard exit after 8-10 s). Active only
  with `TG_PARENT_STDIN=1`. Second line of defence: pid files in `<data>/run/`; on launch a recorded
  pid is stopped only if its executable path is our bundled sidecar (`orphans.rs`).
- **Shutdown**: on exit (or SIGTERM/SIGINT to the shell) alerts then API get SIGTERM to their process
  group, 5 s, then SIGKILL.
- **Crash policy** (`sidecar.rs`): API restarted up to 3 times within 60 s, then `Failed`; ready
  timeout 90 s of silence (300 s on a first launch or new version; output resets it; 10 min cap); exit code 3 (startup failure) is `Failed` at once. Alerts failure is never fatal.
- **Backup before migration**: when the app version differs from `lastVersion` in `desktop.json`
  and a database exists, it is copied with SQLite's online backup API to
  `<data>/backups/pre-update-<from>-to-<to>-<ts>.db` before the API migrates it, and checked with
  `PRAGMA quick_check`. One copy per from/to pair (a retry keeps the first); pruning keeps the
  oldest plus the newest of a from-version (3 in all, 10 overall). If the copy cannot be made the
  API is not started and the splash says so.
- **Logs**: `~/Library/Logs/app.tickerglass.desktop/` (`tickerglass.log`, `api.log`, `alerts.log`;
  size-capped with one rotated generation). The splash's "Show logs" button opens that folder.
- **Capabilities**: `splash` gets `core:default` and its three commands. `main` (the window that
  shows `http://127.0.0.1:<port>`; `capabilities/main.json`, remote URLs `127.0.0.1:*` and
  `localhost:*`) gets only notification (check/request/notify) and `allow-save-file`: no fs, shell,
  dialog or sidecar control. App commands are declared in `build.rs`, so each has its own
  `allow-*` permission. The web app detects the shell from the frozen
  `window.__TICKERGLASS_DESKTOP__` (no IPC needed). `save_file` takes the raw bytes as the request
  body (name in the `x-tg-filename` header), shows a native save dialog (dialog plugin, Rust only)
  and writes the chosen path; cap 512 MB.
