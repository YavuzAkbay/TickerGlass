# Desktop app (macOS)

TickerGlass for desktop is a native macOS app that runs the whole stack on your computer: the API,
the alerts service and the web app, with your data in a local database. No Docker, no server to set
up. It can also be a window onto a TickerGlass server you already host.

|          |                                                                                             |
| -------- | ------------------------------------------------------------------------------------------- |
| Platform | macOS 12 (Monterey) or newer, **Apple Silicon only** (M1 and later). No Intel build yet.    |
| Size     | About 100 MB to download, about 250 MB installed (it bundles Python and Node.js runtimes)   |
| Signed   | Developer ID signed and notarized by Apple: no Gatekeeper warning                           |
| Updates  | Built in: **TickerGlass > Check for Updates...** (or Settings > Server > Check for updates) |

## Install

**DMG.** Download `TickerGlass_<version>_aarch64.dmg` from the
[latest release](https://github.com/YavuzAkbay/TickerGlass/releases/latest), open it and drag
TickerGlass to Applications.

**Homebrew.**

```sh
brew install --cask yavuzakbay/tap/tickerglass
```

The app updates itself, so `brew upgrade` is optional (the cask is marked `auto_updates`).

## First launch: local or server

The first time, TickerGlass shows a welcome screen with a **Start** button and a small
**Connect to my server** link underneath:

- **Start** (the default). The app starts its own server and alerts service on
  `127.0.0.1` (never reachable from the network) and keeps your watchlists, layouts, alerts and
  notes in a local database.
- **Connect to my server.** The link opens a second screen (with a Back link) where you enter the address of your own self-hosted TickerGlass
  ([self-hosting guide](self-hosting.md)). The address is checked first: it must answer
  `/api/health`, https is required except for addresses on your own network, and a self-signed
  certificate is refused with an explanation. Nothing runs locally in this mode.

You can switch later from the app menu (**Connect to a Server...** / **Use on This Computer**) or
Settings > Desktop. Switching never deletes local data.

## What the desktop app adds

- A menu-bar icon: show the window, pause alert notifications, quit. Closing the window keeps the
  app running in the menu bar so alerts keep evaluating (turn this off in Settings > Desktop).
- Native notifications for alerts (also while the window is hidden, in local mode), native save
  dialogs for exports and backups, optional start at login, and the window's size and position are
  remembered.

## Where things are

| What                                              | Where                                                                                          |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Database, settings, automatic backups             | `~/Library/Application Support/com.yavuzakbay.tickerglass/`                                    |
| Logs (`tickerglass.log`, `api.log`, `alerts.log`) | `~/Library/Logs/com.yavuzakbay.tickerglass/` (Help > Show Logs)                                |
| Web view caches                                   | `~/Library/WebKit/com.yavuzakbay.tickerglass/`, `~/Library/Caches/com.yavuzakbay.tickerglass/` |

Before an update changes the database, the app copies it to `backups/pre-update-<from>-to-<to>-...db`
(the most recent few are kept). Settings > Server > Download backup saves a copy wherever you like.

## Uninstall

Quit TickerGlass, drag it from Applications to the Trash. That keeps your data. To remove the data
as well, delete the folders in the table above, or run
`brew uninstall --cask --zap yavuzakbay/tap/tickerglass`, which does it for you (**this deletes your
database**; download a backup first if you want to keep it).

## Troubleshooting

- The window stays on the start screen: **Show logs** on that screen opens the logs folder;
  `api.log` has the reason. **Try again** restarts the services.
- "TickerGlass can't run from this location": the app was started from a folder reached through a
  link or alias (for example a symlinked `/tmp`). Move `TickerGlass.app` into the Applications
  folder and open it from there. (Tauri refuses such paths on purpose: a link could make the
  updater or relaunch run a different program.)
- Port 47821 is used by another program: the app picks a free port for that launch, which means the
  browser storage of the window (settings kept outside the database) starts empty that time.
- Only one TickerGlass can run at a time (one database); a second launch just shows the first.

## Third-party software

The app bundles Node.js, CPython, PyInstaller's bootloader and open-source libraries. Their licenses
are in `THIRD_PARTY_NOTICES.md` inside the app (`TickerGlass.app/Contents/Resources/`). TickerGlass
itself is AGPL-3.0-only.

Building, signing and releasing the app is described in
[apps/desktop/RELEASING.md](../apps/desktop/RELEASING.md).
