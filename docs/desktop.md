# Desktop app (macOS, Windows, Linux)

TickerGlass for desktop is a native app for macOS, Windows and Linux that runs the whole stack on your computer: the API,
the alerts service and the web app, with your data in a local database. No Docker, no server to set
up. It can also be a window onto a TickerGlass server you already host.

|          |                                                                                              |
| -------- | -------------------------------------------------------------------------------------------- |
| Platform | **macOS** 12 (Monterey) or newer, Apple Silicon only (M1 and later). No Intel build yet.     |
|          | **Windows** 10 or 11, x64                                                                    |
|          | **Linux** x64 with glibc 2.35 or newer (Ubuntu 22.04, Debian 12, Fedora 36 and later)        |
| Size     | About 100 MB to download, about 250 MB installed (it bundles Python and Node.js runtimes)    |
| Signed   | macOS: signed and notarized by Apple. Windows: not code-signed yet (see Install)             |
| Updates  | Built in: **Check for Updates...** in the app menu (macOS) or the tray menu (Windows, Linux) |

## Install

**DMG.** Download `TickerGlass_<version>_aarch64.dmg` from the
[latest release](https://github.com/YavuzAkbay/TickerGlass/releases/latest), open it and drag
TickerGlass to Applications.

**Homebrew.**

```sh
brew install --cask yavuzakbay/tap/tickerglass
```

When a new version is out, the app shows a window with a link to what's new: **Install and restart**, or
**Later** to be reminded the next day. To find out, it asks GitHub for the latest version when it
starts and twice a day; turn that off in Settings > Desktop > Updates. This works from version 0.6.0
on and while the app runs its own server. Older versions, and the app connected to your server, need
**Check for Updates...** once.

The app updates itself, so `brew upgrade` is optional (the cask is marked `auto_updates`).

**Windows.** Download `TickerGlass_<version>_x64-setup.exe` from the
[latest release](https://github.com/YavuzAkbay/TickerGlass/releases/latest) and run it. It
installs for your user only (no administrator rights) into `%LOCALAPPDATA%\TickerGlass` and adds
a Start menu entry. Windows 10 without the WebView2 runtime gets it downloaded during setup.

The installer is not code-signed yet, so Windows SmartScreen shows "Windows protected your PC" the
first time: choose **More info**, then **Run anyway**. Check that the file came from the release
page above.

**Linux.** Download `TickerGlass_<version>_amd64.AppImage`, make it executable and run it:

```sh
chmod +x TickerGlass_*_amd64.AppImage
./TickerGlass_*_amd64.AppImage
```

Keep the AppImage where you put it: start at login and the built-in updater use that file. The
tray icon needs an AppIndicator host: KDE, Xfce, Cinnamon and most others have one; on GNOME
install the "AppIndicator and KStatusNotifierItem Support" extension. Without one, closing the
window quits the app.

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

You can switch later from the app menu on macOS or the tray menu on Windows and Linux
(**Connect to a Server...** / **Use on This Computer**), or from Settings > Desktop. Switching never deletes local data.

## What the desktop app adds

- A menu-bar (macOS) or tray (Windows, Linux) icon: show the window, pause alert notifications,
  quit. On Windows and Linux its menu also has Settings, the server switch, Check for Updates, Show
  Logs and Help, since there is no app menu. Closing the window keeps the app running there so
  alerts keep evaluating (turn this off in Settings > Desktop).
- Keyboard shortcuts on Windows and Linux: <kbd>Ctrl</kbd>+<kbd>,</kbd> Settings,
  <kbd>Ctrl</kbd>+<kbd>R</kbd> or <kbd>F5</kbd> reload, <kbd>Ctrl</kbd>+<kbd>=</kbd> /
  <kbd>-</kbd> / <kbd>0</kbd> zoom, <kbd>F11</kbd> full screen.
- Native notifications for alerts (also while the window is hidden, in local mode), native save
  dialogs for exports and backups, optional start at login, and the window's size and position are
  remembered.

## Where things are

**macOS**

| What                                              | Where                                                                                          |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Database, settings, automatic backups             | `~/Library/Application Support/com.yavuzakbay.tickerglass/`                                    |
| Logs (`tickerglass.log`, `api.log`, `alerts.log`) | `~/Library/Logs/com.yavuzakbay.tickerglass/` (Help > Show Logs)                                |
| Web view caches                                   | `~/Library/WebKit/com.yavuzakbay.tickerglass/`, `~/Library/Caches/com.yavuzakbay.tickerglass/` |

**Windows**

| What                                  | Where                                                                |
| ------------------------------------- | -------------------------------------------------------------------- |
| The app                               | `%LOCALAPPDATA%\TickerGlass\`                                        |
| Database, settings, automatic backups | `%APPDATA%\com.yavuzakbay.tickerglass\`                              |
| Logs                                  | `%LOCALAPPDATA%\com.yavuzakbay.tickerglass\logs\` (tray > Show Logs) |
| Web view (WebView2) data              | `%LOCALAPPDATA%\com.yavuzakbay.tickerglass\EBWebView\`               |

**Linux**

| What                                  | Where                                                                |
| ------------------------------------- | -------------------------------------------------------------------- |
| Database, settings, automatic backups | `~/.local/share/com.yavuzakbay.tickerglass/`                         |
| Logs                                  | `~/.local/share/com.yavuzakbay.tickerglass/logs/` (tray > Show Logs) |
| Web view caches                       | `~/.cache/com.yavuzakbay.tickerglass/`                               |

Before an update changes the database, the app copies it to `backups/pre-update-<from>-to-<to>-...db`
(the most recent few are kept). Settings > Server > Download backup saves a copy wherever you like.

## Uninstall

**Windows:** Settings > Apps > Installed apps > TickerGlass > Uninstall. **Linux:** delete the
AppImage. Both keep your data; delete the folders in the tables above to remove it too.

**macOS:** quit TickerGlass, drag it from Applications to the Trash. That keeps your data. To remove the data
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
- Linux, the window is blank or flickers: the app turns off WebKitGTK's DMA-BUF renderer, which
  causes this on many NVIDIA and some Wayland setups. If you need it on, start the app with
  `WEBKIT_DISABLE_DMABUF_RENDERER=0`.
- Windows, an antivirus quarantines `tgapi.exe`: the bundled API is a frozen Python program, a
  kind of file some scanners flag without reason. Restore it and add an exception for
  `%LOCALAPPDATA%\TickerGlass`, or report the false positive to the antivirus vendor.

## Third-party software

The app bundles Node.js, CPython, PyInstaller's bootloader and open-source libraries. Their licenses
are in `THIRD_PARTY_NOTICES.md` inside the app (`TickerGlass.app/Contents/Resources/`). TickerGlass
itself is AGPL-3.0-only.

Building, signing and releasing the app is described in
[apps/desktop/RELEASING.md](../apps/desktop/RELEASING.md).
