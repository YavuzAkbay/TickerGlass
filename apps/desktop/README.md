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

## Package, sign, release

`pnpm --filter @tickerglass/desktop build:release` (sidecars, sign them, `tauri build`) and
`scripts/smoke-app.sh <app>` for a built app; `APPLE_SIGNING_IDENTITY=-` signs ad-hoc for local
tests. Run the app from a path without symlinks (not `/tmp` or `$TMPDIR` directly; use `pwd -P`):
Tauri refuses a symlinked start path and the app then shows "can't run from this location". We
deliberately do not enable tauri's `process-relaunch-dangerous-allow-symlink-macos` feature.
Signing, notarization, the updater key, the Homebrew cask and the CI workflow
(`.github/workflows/desktop-release.yml`, dormant until `DESKTOP_RELEASE=true`) are in
[RELEASING.md](RELEASING.md). User documentation: [docs/desktop.md](../../docs/desktop.md).

## Design notes

- **Bundle id** `com.yavuzakbay.tickerglass` lives only in `src-tauri/tauri.conf.json` (final, permanent
  once people install the app; see `RELEASING.md`). Product
  name `TickerGlass`. The version comes from `src-tauri/Cargo.toml` and must equal the root
  `VERSION`: `node scripts/sync-desktop-version.mjs` writes it (and `--check` fails on drift; CI runs it).
- **Layout** inside the app's resources: `api/tgapi/tgapi` (PyInstaller onedir), `alerts/node` +
  `alerts/dist` + `alerts/node_modules/{isolated-vm,node-gyp-build}` + `alerts/alerts-launch.mjs`,
  `web/` (the API serves it).
- **Port**: `preferredPort` (default `47821`; the webview origin includes the port, so
  `localStorage` survives) is tried on every launch. If it is busy the API binds a free one
  (`API_PORT=0`) for that launch only, nothing is saved, a warning is logged, the `port-fallback`
  event is emitted and the splash status carries `portFallback`. An API that dies before it is
  ready on a fixed port is retried once on port 0.
- **Window**: in local mode the main window may only navigate to its own `http://127.0.0.1:<port>`;
  other web links open in the system browser. IPC commands (`get_status`, `show_logs`,
  `retry_start`, `open_chooser`, `use_local_instead`) answer the splash only. The splash's "Try
  again" restarts the boot after a failure. The bundled pages (splash, chooser) live in `ui/`
  (Tauri embeds one `frontendDist`).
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
  `PRAGMA quick_check`. A retry within 24 h keeps the existing copy of that from/to pair; the
  same update later, or after another version's copy, makes a new one. Pruning keeps the oldest
  plus the newest of a from-version (3 in all, 10 overall). If the copy cannot be made the API is
  not started and the splash says so.
- **Logs**: `~/Library/Logs/com.yavuzakbay.tickerglass/` (`tickerglass.log`, `api.log`, `alerts.log`;
  size-capped with one rotated generation). The splash's "Show logs" button opens that folder.
- **Updates** (`updater.rs`): disabled while `plugins.updater.pubkey` is empty. Enabled: the app
  menu's "Check for Updates..." (native dialogs, both modes) and the commands `check_update` /
  `install_update` (progress over a channel) for the main window in local mode only (own
  capability `main-update-<port>`, plus a mode check in the command). Install order: download and
  verify, stop the sidecars, swap the bundle, relaunch through a small `sh` that waits for this
  process to exit (single-instance would otherwise hand the new launch to the old one).
- **Capabilities**: `splash` gets `core:default` and its three commands. `main` (the window that
  shows `http://127.0.0.1:<port>`; `capabilities/main.json`, remote URLs `127.0.0.1:*` and
  `localhost:*`) gets only notification (check/request/notify) and `allow-save-file`: no fs, shell,
  dialog or sidecar control. App commands are declared in `build.rs`, so each has its own
  `allow-*` permission. The web app detects the shell from the frozen
  `window.__TICKERGLASS_DESKTOP__` (no IPC needed). `save_file` takes the raw bytes as the request
  body (name in the `x-tg-filename` header), shows a native save dialog (dialog plugin, Rust only)
  and writes the chosen path; cap 512 MB.

## Local and remote mode (Phase 4b)

- **Config** (`desktop.json`): `mode` (`local` | `remote`) and `serverUrl` (an origin, kept when
  switching back to local). No `mode` plus an existing database means an install from before the
  chooser: local, silently, and `mode` is written. No `mode` and no database: the first-run
  chooser (`ui/chooser/`, the same look as the splash). An unknown `mode`, or a saved address that
  fails the rules below, also asks again. Closing the chooser on a first run quits the app.
- **Server addresses** (`server.rs`): no scheme means `https://`; https always; plain `http` only
  for IP addresses on this computer or the private network (127/8, 10/8, 172.16/12, 192.168/16,
  169.254/16, 100.64/10 for Tailscale-style addresses, `::1`, `fc00::/7`, `fe80::/10`) and for
  names with no dot (`nas`) or ending in `.local` / `.localhost`. Such a name is only
  syntactically local: the check also requires the address that actually answered (reqwest's
  `Response::remote_addr`) to be one of those, else it refuses with "resolved to <ip>"; the
  "not encrypted" warning also says what the name resolved to. IDN names show both the Unicode
  and the punycode spelling in the chooser. Only the origin is kept. An address typed without a
  scheme that is on the private network and fails the TLS handshake is retried with `http://`; a
  certificate error is never retried. The check is `GET <origin>/api/health` through reqwest
  (blocking, rustls with `rustls-platform-verifier`: the OS trust store on macOS, Windows and
  Linux; no option skips certificate checks; no redirects followed, `Location` is reported; no
  system proxy for private targets; 10 s limit; at most 64 KiB read). Failures are typed
  (untrusted certificate, handshake, refused, timeout, DNS). It wants
  `{"status":"ok","version":...}`. A self-signed or untrusted certificate is refused with a plain
  explanation. A different `major.minor` is a warning. A 401/403 or a redirect to a sign-in page
  (reverse-proxy authentication) cannot be verified: the chooser offers "Connect anyway".
- **Remote runtime**: no sidecars; the splash says "Connecting to <host>...", then the main window
  opens the server. Unreachable: the error with Retry, "Change server..." and "Use on this
  computer instead". Cookies and the session live in the default WebKit data store and survive
  restarts.
- **Navigation policy (remote)**: the server's own host. The first time the window is sent to an
  `https` host that is not the server's (single sign-on providers and login proxies redirect the
  window away and back; a redirect cannot be told from a click, and a phishing page looks the
  same) the navigation is cancelled and a native question (dialog plugin, Rust, off the UI
  thread) names the host (punycode and Unicode). "Continue" stores the host under the server in
  `desktop.json` (`approvedHosts`) and navigates there; approved hosts pass without asking;
  "Cancel" stays put. While the window shows another host the title reads
  "TickerGlass - <host>". The web app opens every outside link with `target=_blank`, which always
  goes to the system browser (`on_new_window`). The IPC capability and every command's caller
  check are pinned to the server's origin, so another origin can call nothing, and a navigation
  to any origin that was granted commands earlier in this run but is not the connected one
  (`AppState::granted_origins`) is refused. Cleartext `http` off the server's origin is allowed
  only from a plain-http LAN server to another private address (a home-lab login portal),
  otherwise it opens in the browser. "Back to TickerGlass" (View menu on macOS, tray menu on all
  platforms; remote mode) returns to the server.
- **IPC for the remote origin**: the same set as local (notification check/request/notify,
  `save_file`, the two prefs commands, event listen) plus `open_mode_chooser`. Nothing that
  starts or stops services, changes the mode, tests a server, or shows logs. A hostile page can
  at most show a notification, open a save dialog (native, extension allowlist, the user picks
  the path), change the three preferences (start at login asks natively), or open the chooser (the
  user decides there). Commands also check that the calling page is on the origin the app is
  connected to now (`window::main_caller_ok`), so a grant for an earlier server is dead.
- **Alerts in remote mode (limitation)**: the Rust `/ws` listener needs the local desktop token and
  has no target in remote mode. The web page sends native notifications itself (plugin) while its
  window is open (hidden or not), and honours "Pause alert notifications". With the app quit, or
  the window destroyed, no notification is shown; and a hidden webview can be throttled, so alerts
  may be late. They are never lost: the server evaluates and logs them. Settings -> Desktop says
  so in remote mode.
- **Switching**: app menu "Connect to a Server..." / "Change Server..." / "Use on This Computer",
  and Settings -> Desktop -> Connection. A switch stops what runs (the sidecars in local mode)
  and starts the other mode. Local data is never deleted. A switch during a boot aborts it at once
  (health wait, port plan and server check all watch for it; `AppState::generation` keeps an
  overtaken start from overwriting what the switch shows), the old main window must be gone
  before the next one opens (else the start fails loudly instead of showing the previous
  server), and a page may ask for the chooser only once per 30 s and without taking focus from
  another app.
- **Debug only**: `TG_DEBUG_CHOOSE=local` or `remote:<address>` answers the chooser (compiled out
  of release builds).
