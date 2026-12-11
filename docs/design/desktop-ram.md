# Desktop app memory: baseline and plan

The desktop app should cost as little RAM as possible. This file holds the measurements every
change is judged against, and the plan for getting the number down.

## How to measure

```sh
node apps/desktop/scripts/measure-ram.mjs --label "<os> <state> <version>"
```

It sums the whole app: the Rust shell, the API and alerts sidecars, and the webview processes
(private working set on Windows, PSS on Linux, RSS plus the WebKit XPC processes on macOS).
Measure three states, each on a fresh start of a release build:

| State | What                                                            |
| ----- | --------------------------------------------------------------- |
| idle  | Window open on the default layout, 60 s after the start         |
| busy  | One chart plus a watchlist with 5 live symbols, after 2 minutes |
| tray  | Window closed to the tray (menu bar) for 2 minutes              |

## Baseline (v0.5.0: Python API + Node alerts sidecars)

Fill in from real runs; do not estimate.

| OS      | idle | busy | tray | Notes                                                                                                                                                                                   |
| ------- | ---- | ---- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS   |      |      |      |                                                                                                                                                                                         |
| Windows | 391  |      | 362  | Windows 11, 2026-12-11. Idle: API 198, WebView2 148, Node 39, shell 5. Tray (started hidden): API 181, WebView2 136 (the webview is loaded even with no window shown), Node 37, shell 5 |
| Linux   |      |      |      |                                                                                                                                                                                         |

## Plan

1. **Windows and Linux builds with today's sidecars** (done in the desktop shell: job objects,
   per-OS tray menu and updater relaunch, NSIS and AppImage bundles).
2. **Rust API, one group of routes at a time.** A Cargo workspace (`crates/tg-domain`,
   `tg-store`, `tg-providers`, `tg-api`, `tg-alerts`, `tg-server`) whose API runs inside the
   Tauri process. Routes not yet ported are proxied to the Python sidecar, which shares the same
   SQLite file (no schema changes until Python is gone). Order: skeleton and proxy; user data;
   the market-data core with `/ws`, drawings and alerts CRUD together; screener; alerts
   evaluation in embedded QuickJS (removes Node); backups, AI, MCP (removes Python). Each group
   counts as ported only when a black-box conformance suite (`api/tests/conformance/`, run
   against both servers) and `e2e-desktop` pass against Rust.
3. **Webview.** When hidden: WebView2 `MemoryUsageTargetLevel = Low`; after 2 minutes in the tray
   the main window is closed and recreated on Show (alerts and notifications run in Rust).

Targets once Python and Node are gone: tray only at most 60 MB in total; window open at most
80 MB on top of the webview.
