# Releasing the desktop app (macOS Apple Silicon, Windows x64, Linux x64)

How the signed app is built and published, what has to be set up once, and what to do for each
release. Everything here is wired up but **dormant**: `.github/workflows/desktop-release.yml` does
nothing until the repository variable `DESKTOP_RELEASE` is `true`.

## How it fits together

```
v* tag ──> release.yml          container images (never creates a GitHub Release)
       └─> desktop-release.yml  (macos-latest, environment `release`, only if vars.DESKTOP_RELEASE == 'true')
             1 checks: final version vX.Y.Z (no -suffix), tag exists, tag == VERSION, desktop
                       version in sync, updater key present, NO published release for the tag yet
             2 build-sidecars.mjs   web + frozen API + Node alerts  -> src-tauri/resources/
                                    (all package-manager / PyInstaller work; no secret exposed yet)
             3 gen-notices --check  THIRD_PARTY_NOTICES.md must match what was bundled
             4 import the certificate into a temporary keychain, sign-sidecars.mjs (every Mach-O,
               then every bundle dir, inner -> outer, hardened runtime)
             5 tauri-action         builds, signs + notarizes the .app, makes the DMG and the
                                    updater files, uploads them to a DRAFT release for the tag
             6 smoke-artifacts.sh   mounts the shipped DMG, copies the app out and runs smoke-app.sh
                                    on the copy; verifies the updater .app.tar.gz (codesign + spctl)
             7 deletes the keychain and the API key file (always)
           build-win-linux          after `build`; windows-latest then ubuntu-22.04 (max-parallel 1)
             1 build-sidecars.mjs   web + frozen API + Node alerts + this OS's notices
             2 (Windows) sign-windows.mjs, only when the WINDOWS_SIGN_COMMAND secret exists
             3 tauri-action         NSIS installer / AppImage + updater signature, uploaded to the
                                    same draft; latest.json gains windows-x86_64 / linux-x86_64
             4 smoke-desktop.mjs    Windows: silent per-user install, then health, Host check,
                                    alerts running, and a hard kill of the shell must leave no
                                    sidecar (job objects). Linux: the AppImage under xvfb, SIGTERM.
           publish                  every asset of all three platforms and the three latest.json
                                    entries are there -> publishes the draft
           bump-cask                writes Casks/tickerglass.rb in yavuzakbay/homebrew-tap, only
                                    when the tag is the latest published release
```

- **Release coordination.** `release.yml` only pushes images. `desktop-release.yml` creates the
  GitHub Release for the tag if it is missing (as a draft, with generated notes) or reuses one you
  created by hand, and publishes it only after the smoke test passed. No race: nothing else
  creates releases. Re-running it for the same tag overwrites the assets of the DRAFT; once the
  release is published a re-run fails in step 1 (delete or un-publish the release first).
- **Credential handling.** The signing secrets are environment secrets of `release` and are
  handed only to the steps that need them: the certificate to the keychain import (after the
  sidecars are built), the notarization credentials and `TAURI_SIGNING_*` to `tauri-action`
  (one step per notarization method), never through `GITHUB_ENV`. The API key file and the
  keychain are removed in an `always()` step.
- **Prereleases.** Tags with a `-suffix` (`v1.2.3-rc.1`) are refused by step 1: `latest.json` has
  no channel and a prerelease must never reach installed apps. (`VERSION` is final-only anyway.)
- **Why sidecars are signed before Tauri runs.** Tauri signs the `.app` and its main binary, but
  treats `bundle.resources` as plain data. Apple's notarization rejects any unsigned or
  non-hardened Mach-O inside the app, and the frozen API and Node ship ~90 of them (`.so`, `.dylib`,
  `.node`, two executables). `sign-sidecars.mjs` finds them by magic bytes, signs libraries first,
  then the two executables with their own entitlements, then any bundle directory
  (`*.framework`, `*.app`, `*.bundle` with an Info.plist) deepest first, then verifies with
  `codesign --verify --strict` and the `runtime` flag. Run it on the `resources/` folder before
  `tauri build` (`pnpm --filter @tickerglass/desktop build:release` does the whole local sequence).
- **Updater, Rust side only.** `src-tauri/src/updater.rs`. The plugin's own JS commands are never
  granted to a window. The web app gets `check_update` / `install_update`, only in local mode and
  only from the main window on the local origin (a remote server's page cannot install anything).
  "Check for Updates..." in the app menu does the same with native dialogs and also works in server
  mode. An install downloads, verifies the signature against the public key, stops the sidecars,
  swaps the bundle and relaunches; the database is backed up on the next start (existing
  version-change logic). If the swap fails, a dialog shows the error first, then the services are
  started again and the old version keeps running (no relaunch). From the menu, a notification and
  the menu-bar icon's tooltip show the download's progress.
- **Updater gating.** The updater is disabled while `plugins.updater.pubkey` in
  `src-tauri/tauri.conf.json` is empty: the menu item is greyed out and
  `check_update` answers `unsupported`. The release workflow refuses to run with an empty key.
  Updater files (`.app.tar.gz` + `.sig`) are only produced when the release workflow passes
  `createUpdaterArtifacts`, so local builds need no key.

## One-time setup (needs your accounts)

Do these in order.

1. **Bundle ID (decided).** `com.yavuzakbay.tickerglass`. It is permanent once people install the
   app (data folder, logs, updater continuity, login item). It lives in ONE place: `identifier` in
   `src-tauri/tauri.conf.json`. The cask (`render-cask.mjs`), the smoke test (reads Info.plist) and
   the Rust code (Tauri paths) follow automatically. Nothing to do here.
2. **Developer ID Application certificate.** Apple Developer account > Certificates > "Developer ID
   Application". Install it in Keychain Access, export it with its private key as a `.p12`
   (choose a password), then `base64 -i cert.p12 | pbcopy`.
   Secrets: `APPLE_CERTIFICATE` (the base64), `APPLE_CERTIFICATE_PASSWORD`.
   (All secrets of this section are created as **environment secrets of `release`**, see step 6.)
3. **Notarization credentials.** Preferred: an App Store Connect API key (Users and Access >
   Integrations > Team Keys, role Developer). Secrets: `APPLE_API_KEY` (the Key ID),
   `APPLE_API_ISSUER` (the Issuer ID), `APPLE_API_KEY_P8` (the full text of the downloaded
   `AuthKey_XXXX.p8`; it can be downloaded once only). Fallback: an app-specific password, with
   secrets `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`. Set only one method.
4. **Updater key pair.** On your own machine, never in CI:

   ```sh
   pnpm --filter @tickerglass/desktop tauri signer generate -w ~/.tauri/tickerglass-updater.key
   ```

   - Paste the printed **public key** into `plugins.updater.pubkey` in
     `src-tauri/tauri.conf.json` and commit it (it is public).
   - Secrets: `TAURI_SIGNING_PRIVATE_KEY` (the content of the key file),
     `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
   - **BACK UP THE PRIVATE KEY AND ITS PASSWORD OFFLINE NOW** (password manager plus an offline
     copy). Installed apps trust only this key: if it is lost or leaks, no existing install can be
     updated again (users would have to download a new DMG by hand), and there is no recovery.

5. **Homebrew tap.** Create the repository `yavuzakbay/homebrew-tap` (public; an empty `Casks/`
   folder is enough). Create a fine-grained personal access token limited to that repository with
   "Contents: read and write" and store it as the secret `HOMEBREW_TAP_TOKEN`. Without the secret the
   `bump-cask` job just skips. This one is a normal repository secret (only `bump-cask` reads it).
6. **The `release` environment.** Settings > Environments > New environment `release`: add
   yourself as a **required reviewer** (every desktop release then waits for your approval), restrict
   it to `v*` tags if you like, and put `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
   `APPLE_API_KEY` / `APPLE_API_ISSUER` / `APPLE_API_KEY_P8` (or `APPLE_ID` / `APPLE_PASSWORD` /
   `APPLE_TEAM_ID`), `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` there
   (not as repository secrets).
7. **Enable it.** Settings > Secrets and variables > Actions > Variables (repository level, not the
   environment: the job condition reads it): `DESKTOP_RELEASE` = `true`.
8. **Dry run.** Do a [Rehearsal](#rehearsal) (no tag, release or cleanup needed).

## Rehearsal

A full dress rehearsal that publishes nothing: same build, Developer ID signing, real notarization,
stapling and smoke tests of the DMG copy and the updater archive, but no GitHub Release is created
or touched, no `latest.json` is published and `bump-cask` is skipped.

1. Actions > Desktop release > Run workflow. Tick **rehearsal**. Either leave `tag` empty (builds the
   selected branch, version from `VERSION`) or give an existing tag such as `v0.4.2` (the checkout
   must be that tag's commit; an already published release is fine, it is not looked at). A tag
   push is never a rehearsal.
2. Approve the `release` environment when the job waits.
3. When it is green, download the artifact `tickerglass-rehearsal-<run id>` (kept 7 days): the DMG,
   `TickerGlass.app.tar.gz`, its `.sig` and a generated `latest.json` (rehearsal only, never uploaded).
4. On a Mac, unzip it, open the DMG, drag the app to Applications and check:

   ```sh
   spctl -a -vv /Applications/TickerGlass.app
   xcrun stapler validate /Applications/TickerGlass.app
   xcrun stapler validate TickerGlass_X.Y.Z_aarch64.dmg
   ```

   `spctl` must say `accepted` with `source=Notarized Developer ID`.

## Each release

1. Bump `VERSION` and everything in the deploy checklist (`deploy/README.md`), then
   `node apps/desktop/scripts/sync-desktop-version.mjs` (CI fails on drift:
   `... --check`). If dependencies changed, build the sidecars and regenerate and commit
   `node apps/desktop/scripts/gen-notices.mjs` (the release workflow fails on a stale file).
2. Commit, push, then tag `vX.Y.Z` (the tag must equal `VERSION`, final versions only).
   `release.yml` publishes the images; `desktop-release.yml` waits for your approval (environment
   `release`), builds and publishes the desktop app, then updates the cask.
3. Verify: the release has `TickerGlass_X.Y.Z_aarch64.dmg`, `TickerGlass_X.Y.Z_aarch64.app.tar.gz`, its `.sig` and
   `latest.json`; on a Mac with the previous version, **Check for Updates...** installs it and the
   data is still there; `brew install --cask yavuzakbay/tap/tickerglass` works.

Manual checks worth doing for a release that changes the shell: first run on a clean account,
notification permission and an alert notification, a save dialog, connecting to a server, update
from the previous release.

## Local build and test

```sh
# Unsigned/ad-hoc, for testing the packaging (hardened runtime is enforced):
APPLE_SIGNING_IDENTITY=- pnpm --filter @tickerglass/desktop build:release
bash apps/desktop/scripts/smoke-app.sh apps/desktop/src-tauri/target/release/bundle/macos/TickerGlass.app
# What CI runs on the shipped files (add --notarized for a notarized build):
bash apps/desktop/scripts/smoke-artifacts.sh \
  --dmg apps/desktop/src-tauri/target/release/bundle/dmg/TickerGlass_X.Y.Z_aarch64.dmg \
  --updater apps/desktop/src-tauri/target/release/bundle/macos/TickerGlass.app.tar.gz
```

`smoke-app.sh` refuses to run while a process of that app path is running. Its alerts check waits
for the API to report the alerts service online (its heartbeat arrived), not just for a process.

Ad-hoc signing (`-`) has no Team ID and no timestamp: it only proves the app runs under the
hardened runtime; it is not distributable.

## Entitlements

`src-tauri/entitlements/`, each key justified in its file. Minimal by design.

| File          | Applied to                                 | Keys                                      |
| ------------- | ------------------------------------------ | ----------------------------------------- |
| `app.plist`   | the Tauri shell (set in `tauri.conf.json`) | none (hardened runtime, no exceptions)    |
| `tgapi.plist` | `api/tgapi/tgapi` (frozen API)             | `disable-library-validation`              |
| `node.plist`  | `alerts/node` (bundled Node.js)            | `allow-jit`, `disable-library-validation` |

`disable-library-validation` was needed under ad-hoc signing (the libraries it loads have no Team
ID). With real Developer ID signing every library shares the app's Team ID, so it may be removable
from both files; it is kept until a notarized build is shown to start without it. To test: delete
the key from `tgapi.plist` / `node.plist`, build with the real identity, run `smoke-app.sh
--notarized`. `allow-jit` is required by V8.

## Windows and Linux

- **Installer and updates.** Windows gets an NSIS installer (`installMode: currentUser`, so no
  admin rights; WebView2 is downloaded on Windows 10 if missing). The updater runs it in passive
  mode, which closes the app and starts it again when done. Linux gets an AppImage; the updater
  replaces the file in place and `updater.rs` starts it again once the old process is gone.
- **Sidecars.** Each runs in its own job object (`src-tauri/src/job.rs`) with kill-on-close and a
  2 GB per-process memory cap: whatever happens to the shell, the sidecars die with it. A graceful
  stop closes the sidecar's stdin; `launcher.py` / `alerts-launch.mjs` then shut down cleanly.
- **Signing (Windows, optional).** Unsigned by default: SmartScreen shows a one-time warning
  (documented in `docs/desktop.md`). To sign, add the environment secret `WINDOWS_SIGN_COMMAND`, a
  command with `%1` for the file and no single quotes, for example
  `signtool sign /fd sha256 /tr http://timestamp.digicert.com /td sha256 /sha1 <thumbprint> %1`
  (a certificate on the runner) or the CLI of Azure Artifact Signing. `sign-windows.mjs` signs the
  sidecar `.exe`/`.dll`/`.pyd` files with it, and the workflow passes it to Tauri as
  `bundle.windows.signCommand` for the app and the installer.
- **Linux baseline.** Built on Ubuntu 22.04, so the AppImage needs glibc 2.35 or newer. The tray
  uses libayatana-appindicator.
- **Local build on Windows.** Install rustup, the Visual Studio C++ Build Tools, uv and pnpm, then
  `pnpm --filter @tickerglass/desktop build:app`; the installer is in
  `src-tauri/target/release/bundle/nsis/`. If `uv python install` fails with "Missing expected
  target directory for Python minor version link", set `UV_PYTHON` to the interpreter
  `uv python find 3.11` prints before building.
- **Smoke test locally.** `node apps/desktop/scripts/smoke-desktop.mjs --exe <installed exe or
AppImage>` (on Windows it uses your real profile folders and refuses if TickerGlass data exists).

## Third-party notices

`src-tauri/THIRD_PARTY_NOTICES.md` (macOS) is generated (`node apps/desktop/scripts/gen-notices.mjs`, needs
the sidecars built, `uv` and `cargo`) and shipped in the app's resources. Regenerate and commit it
when dependencies change (before a release). Prettier ignores it. Windows and Linux bundle
different packages (pywin32, other crates), so `build-sidecars.mjs` generates their notices
during the build into `resources/notices/`, which `tauri.<os>.conf.json` ships instead.

## Known limits

- macOS: Apple Silicon only (`aarch64-apple-darwin`). Intel needs its own Node pin, a second
  runner and `darwin-x86_64` in `latest.json`. Windows and Linux: x64 only.
- The update flow itself (download, signature check, swap, relaunch) needs a signed release to test
  end to end; the unit tests cover the gating and message shapes only.
