//! Self-update of the desktop app (signed Tauri updater), driven from Rust only.
//!
//! The plugin's own JS commands (`updater:*`) are never granted to any window. The web app
//! gets two commands instead, `check_update` and `install_update`, and only while the app runs
//! its own bundled server: a page from a remote server must not be able to install anything.
//! The "Check for Updates..." menu item works in both modes through native dialogs.
//!
//! The updater is **disabled** until `plugins.updater.pubkey` in `tauri.conf.json` holds a
//! public key (see `apps/desktop/RELEASING.md`): `enabled` is false, the menu item is greyed
//! out and `check_update` answers `unsupported`.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::runtime::{lock, APP_VERSION};

/// The most release-note text a native dialog shows.
const MAX_NOTES_CHARS: usize = 800;

/// The update found by the last check, kept for `install_update`, and the guard against two
/// installs at once.
#[derive(Default)]
pub struct UpdateState {
    pending: Mutex<Option<Update>>,
    installing: AtomicBool,
}

/// What `check_update` answers (`status` is the discriminator the web app switches on).
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum UpdateCheck {
    /// No update key is configured in this build.
    Unsupported,
    UpToDate {
        version: String,
    },
    Available {
        version: String,
        notes: Option<String>,
        date: Option<String>,
    },
}

/// Progress of `install_update`, sent over a channel.
#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum InstallEvent {
    /// The download starts (`total` is unknown when the server sends no length).
    Started {
        total: Option<u64>,
    },
    Progress {
        downloaded: u64,
    },
    /// Downloaded and verified: the services stop, the new version is put in place.
    Installing,
    /// Done: the app restarts itself in a moment.
    Restarting,
}

/// Whether a plugin config value (`plugins.updater`) holds a usable key and endpoint list.
pub fn config_enables(cfg: Option<&serde_json::Value>) -> bool {
    let Some(cfg) = cfg else { return false };
    let key = cfg
        .get("pubkey")
        .and_then(|v| v.as_str())
        .is_some_and(|k| !k.trim().is_empty());
    let endpoints = cfg
        .get("endpoints")
        .and_then(|v| v.as_array())
        .is_some_and(|e| !e.is_empty());
    key && endpoints
}

/// True when this build has an update key (so updates can be verified).
pub fn enabled(app: &AppHandle) -> bool {
    config_enables(app.config().plugins.0.get("updater"))
}

/// The updater commands answer the main window while the app runs its own server only.
fn local_caller_ok(window: &WebviewWindow) -> Result<(), String> {
    crate::window::local_caller_ok(window)
}

fn short_notes(notes: &str) -> String {
    let notes = notes.trim();
    if notes.chars().count() <= MAX_NOTES_CHARS {
        return notes.to_string();
    }
    let cut: String = notes.chars().take(MAX_NOTES_CHARS).collect();
    format!("{}...", cut.trim_end())
}

/// Asks the update server; remembers an update found.
async fn check(app: &AppHandle) -> Result<UpdateCheck, String> {
    if !enabled(app) {
        return Ok(UpdateCheck::Unsupported);
    }
    let updater = app.updater().map_err(|e| e.to_string())?;
    let found = updater
        .check()
        .await
        .map_err(|e| format!("cannot check for updates: {e}"))?;
    let state = app.state::<UpdateState>();
    match found {
        None => {
            *lock(&state.pending) = None;
            Ok(UpdateCheck::UpToDate {
                version: APP_VERSION.to_string(),
            })
        }
        Some(update) => {
            let out = UpdateCheck::Available {
                version: update.version.clone(),
                notes: update.body.clone().map(|n| short_notes(&n)),
                date: update.date.map(|d| d.to_string()),
            };
            *lock(&state.pending) = Some(update);
            Ok(out)
        }
    }
}

/// Why an install failed, and whether the user was already told (a native dialog, shown before
/// the services came back) so the caller must not show the message a second time.
#[derive(Debug, PartialEq, Eq)]
pub struct InstallError {
    pub message: String,
    pub reported: bool,
}

impl InstallError {
    fn plain(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            reported: false,
        }
    }
}

/// Downloads the pending update, stops the services, puts the new version in place and
/// restarts the app. When putting it in place fails, the old version is intact: the error is
/// shown in a dialog FIRST, then the services are started again and the app keeps running
/// (nothing is relaunched, so the message can never be lost in a restart).
async fn install(
    app: &AppHandle,
    on_event: &(dyn Fn(InstallEvent) + Sync),
) -> Result<(), InstallError> {
    let state = app.state::<UpdateState>();
    if state.installing.swap(true, Ordering::SeqCst) {
        return Err(InstallError::plain("an update is already being installed"));
    }
    let result = install_inner(app, on_event).await;
    if result.is_err() {
        state.installing.store(false, Ordering::SeqCst);
    }
    result
}

async fn install_inner(
    app: &AppHandle,
    on_event: &(dyn Fn(InstallEvent) + Sync),
) -> Result<(), InstallError> {
    let pending = lock(&app.state::<UpdateState>().pending).take();
    let update = match pending {
        Some(u) => u,
        None => match check(app).await.map_err(InstallError::plain)? {
            UpdateCheck::Available { .. } => lock(&app.state::<UpdateState>().pending)
                .take()
                .ok_or_else(|| InstallError::plain("the update disappeared"))?,
            _ => return Err(InstallError::plain("there is no update to install")),
        },
    };
    log::info!(
        "downloading TickerGlass {} (running {APP_VERSION})",
        update.version
    );
    let mut downloaded: u64 = 0;
    let mut started = false;
    let bytes = update
        .download(
            |chunk, total| {
                if !started {
                    started = true;
                    on_event(InstallEvent::Started { total });
                }
                downloaded += chunk as u64;
                on_event(InstallEvent::Progress { downloaded });
            },
            || {},
        )
        .await
        .map_err(|e| InstallError::plain(format!("the download failed: {e}")))?;
    // `download` already verified the signature against the configured public key.
    on_event(InstallEvent::Installing);
    // Stop the services first (a running API must not have its files swapped under it); the
    // next start backs the database up before it migrates (version change).
    let handle = app.clone();
    let stopped =
        tauri::async_runtime::spawn_blocking(move || crate::runtime::pause_services(&handle))
            .await
            .map_err(|e| InstallError::plain(format!("cannot stop the services: {e}")))?;
    match update.install(bytes) {
        Ok(()) => {
            on_event(InstallEvent::Restarting);
            relaunch(app);
            Ok(())
        }
        Err(e) => {
            log::error!("installing the update failed: {e}");
            let message = install_failure_message(&e.to_string(), stopped);
            // Tell the user BEFORE anything restarts, then bring the services back.
            let handle = app.clone();
            let shown = message.clone();
            if let Err(join) = tauri::async_runtime::spawn_blocking(move || {
                show_error(&handle, &shown);
                if stopped {
                    crate::runtime::resume_services(&handle);
                }
            })
            .await
            {
                log::error!("cannot show the update error: {join}");
            }
            Err(InstallError {
                message,
                reported: true,
            })
        }
    }
}

/// The text of the dialog for a failed install (`stopped`: the services were stopped for it and
/// are being started again).
fn install_failure_message(error: &str, stopped: bool) -> String {
    let tail = if stopped {
        "The current version is unchanged and is starting again."
    } else {
        "The current version is unchanged."
    };
    format!("The update could not be installed: {error}\n\n{tail}")
}

fn show_error(app: &AppHandle, message: &str) {
    app.dialog()
        .message(message)
        .title("TickerGlass")
        .kind(MessageDialogKind::Error)
        .blocking_show();
}

/// The tray tooltip while an update downloads ("Downloading update... 42%").
fn progress_tooltip(total: Option<u64>, downloaded: u64) -> String {
    match total.filter(|t| *t > 0) {
        Some(t) => format!(
            "TickerGlass: downloading update... {}%",
            (downloaded.saturating_mul(100) / t).min(100)
        ),
        None => "TickerGlass: downloading update...".to_string(),
    }
}

/// Starts the app again once this process is gone (single-instance would otherwise hand the
/// new launch to us), then quits.
/// - macOS: a `/bin/sh` waiter reopens the `.app` bundle.
/// - Linux AppImage: the same waiter starts the replaced AppImage file (`$APPIMAGE`), without
///   the variables the old AppImage's runtime set (its mount point is gone by then).
/// - Windows: never reached after a successful install: the updater starts the NSIS installer
///   (passive mode, which restarts the app when done) and exits the process itself.
/// - Elsewhere (development builds): a plain restart.
fn relaunch(app: &AppHandle) {
    match relaunch_target() {
        Some(target) => {
            let mut cmd = std::process::Command::new("/bin/sh");
            cmd.arg("-c")
                .arg(RELAUNCH_SCRIPT)
                .arg(&target.path)
                .arg(std::process::id().to_string())
                .arg(target.opener)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            for var in APPIMAGE_RUNTIME_VARS {
                cmd.env_remove(var);
            }
            if let Err(e) = cmd.spawn() {
                log::error!("cannot schedule the relaunch: {e}");
            }
            crate::menu::quit(app);
        }
        None => app.restart(),
    }
}

#[cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]
struct RelaunchTarget {
    path: std::path::PathBuf,
    /// `open` for a macOS bundle, empty to run `path` itself.
    opener: &'static str,
}

#[cfg(target_os = "macos")]
fn relaunch_target() -> Option<RelaunchTarget> {
    let exe = std::env::current_exe().ok()?;
    let bundle = exe
        .ancestors()
        .nth(3)
        .filter(|p| p.extension().is_some_and(|e| e == "app"))?;
    Some(RelaunchTarget {
        path: bundle.to_path_buf(),
        opener: "/usr/bin/open",
    })
}

#[cfg(target_os = "linux")]
fn relaunch_target() -> Option<RelaunchTarget> {
    let path = std::path::PathBuf::from(std::env::var_os("APPIMAGE")?);
    path.is_file()
        .then_some(RelaunchTarget { path, opener: "" })
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn relaunch_target() -> Option<RelaunchTarget> {
    None
}

/// Set by the AppImage runtime and its AppRun for the running (old) image; a new image sets its
/// own, and stale values would point it at the old, unmounted one.
const APPIMAGE_RUNTIME_VARS: &[&str] = &[
    "APPDIR",
    "APPIMAGE",
    "ARGV0",
    "OWD",
    "LD_LIBRARY_PATH",
    "GDK_PIXBUF_MODULE_FILE",
    "GIO_EXTRA_MODULES",
    "GSETTINGS_SCHEMA_DIR",
    "GST_PLUGIN_SYSTEM_PATH",
    "GST_PLUGIN_SYSTEM_PATH_1_0",
    "GTK_DATA_PREFIX",
    "GTK_EXE_PREFIX",
    "GTK_PATH",
    "GTK_IM_MODULE_FILE",
];

/// `$0` is what to start, `$1` our pid, `$2` the opener (`/usr/bin/open`, or empty to run `$0`
/// itself): wait (at most 30 s) until we are gone, then start it.
const RELAUNCH_SCRIPT: &str = r#"i=0; while kill -0 "$1" 2>/dev/null && [ "$i" -lt 150 ]; do sleep 0.2; i=$((i+1)); done; if [ -n "$2" ]; then exec "$2" "$0"; else exec "$0"; fi"#;

/// Web app: is there a newer version? (Local mode only.)
#[tauri::command]
pub async fn check_update(app: AppHandle, window: WebviewWindow) -> Result<UpdateCheck, String> {
    local_caller_ok(&window)?;
    check(&app).await
}

/// Web app: download, install and restart. Progress arrives on `on_event`. (Local mode only.)
#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    window: WebviewWindow,
    on_event: Channel<InstallEvent>,
) -> Result<(), String> {
    local_caller_ok(&window)?;
    install(&app, &move |ev| {
        if let Err(e) = on_event.send(ev) {
            log::warn!("cannot report update progress: {e}");
        }
    })
    .await
    .map_err(|e| e.message)
}

/// The "Check for Updates..." menu item: the whole flow in native dialogs (it must work in
/// remote mode too, where the page cannot call the commands). Runs off the UI thread.
pub fn menu_check(app: &AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("update-check".into())
        .spawn(move || tauri::async_runtime::block_on(menu_flow(&app)));
    if let Err(e) = spawned {
        log::warn!("cannot start the update check: {e}");
    }
}

async fn menu_flow(app: &AppHandle) {
    let info = |kind: MessageDialogKind, msg: String| {
        app.dialog()
            .message(msg)
            .title("TickerGlass")
            .kind(kind)
            .blocking_show();
    };
    match check(app).await {
        Err(e) => info(MessageDialogKind::Error, e),
        Ok(UpdateCheck::Unsupported) => info(
            MessageDialogKind::Info,
            "Updates are not available in this build.".into(),
        ),
        Ok(UpdateCheck::UpToDate { version }) => info(
            MessageDialogKind::Info,
            format!("TickerGlass {version} is the latest version."),
        ),
        Ok(UpdateCheck::Available { version, notes, .. }) => {
            let mut msg = format!("TickerGlass {version} is available (you have {APP_VERSION}).");
            if let Some(n) = notes.filter(|n| !n.is_empty()) {
                msg.push_str("\n\n");
                msg.push_str(&n);
            }
            msg.push_str("\n\nInstalling stops the background services and restarts the app.");
            let yes = app
                .dialog()
                .message(msg)
                .title("TickerGlass update")
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Install and Restart".into(),
                    "Later".into(),
                ))
                .blocking_show();
            if yes {
                menu_install(app).await;
            }
        }
    }
}

/// The install started from the menu. A native dialog cannot show progress, so the user gets a
/// notification that the download started and the menu-bar icon's tooltip follows it.
async fn menu_install(app: &AppHandle) {
    if let Err(e) = app
        .notification()
        .builder()
        .title("TickerGlass")
        .body("Downloading the update...")
        .show()
    {
        log::debug!("cannot show the update notification: {e}");
    }
    let total = AtomicU64::new(0);
    let last_text = Mutex::new(String::new());
    let result = install(app, &|ev| {
        let text = match ev {
            InstallEvent::Started { total: t } => {
                total.store(t.unwrap_or(0), Ordering::Relaxed);
                progress_tooltip(t, 0)
            }
            InstallEvent::Progress { downloaded } => {
                let t = total.load(Ordering::Relaxed);
                progress_tooltip((t > 0).then_some(t), downloaded)
            }
            InstallEvent::Installing => "TickerGlass: installing update...".to_string(),
            InstallEvent::Restarting => "TickerGlass: restarting...".to_string(),
        };
        let mut last = lock(&last_text);
        if *last != text {
            crate::tray::set_tooltip(app, &text);
            *last = text;
        }
    })
    .await;
    if let Err(e) = result {
        crate::tray::set_tooltip(app, crate::tray::DEFAULT_TOOLTIP);
        if !e.reported {
            let app = app.clone();
            let shown = format!("The update failed: {}", e.message);
            if let Err(join) =
                tauri::async_runtime::spawn_blocking(move || show_error(&app, &shown)).await
            {
                log::error!("cannot show the update error: {join}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn disabled_until_a_key_and_endpoint_exist() {
        assert!(!config_enables(None));
        assert!(!config_enables(Some(&json!({}))));
        assert!(!config_enables(Some(
            &json!({"pubkey": "", "endpoints": ["https://x/latest.json"]})
        )));
        assert!(!config_enables(Some(
            &json!({"pubkey": "  ", "endpoints": ["https://x/latest.json"]})
        )));
        assert!(!config_enables(Some(
            &json!({"pubkey": "KEY", "endpoints": []})
        )));
        assert!(config_enables(Some(
            &json!({"pubkey": "KEY", "endpoints": ["https://x/latest.json"]})
        )));
    }

    #[test]
    fn long_notes_are_cut() {
        assert_eq!(short_notes("  fixes  "), "fixes");
        let long = "x".repeat(2000);
        let cut = short_notes(&long);
        assert_eq!(cut.chars().count(), MAX_NOTES_CHARS + 3);
        assert!(cut.ends_with("..."));
    }

    #[test]
    fn the_answers_have_the_shape_the_web_app_reads() {
        let v = serde_json::to_value(UpdateCheck::Available {
            version: "1.2.3".into(),
            notes: Some("n".into()),
            date: None,
        })
        .unwrap();
        assert_eq!(
            v,
            json!({"status": "available", "version": "1.2.3", "notes": "n", "date": null})
        );
        assert_eq!(
            serde_json::to_value(UpdateCheck::Unsupported).unwrap(),
            json!({"status": "unsupported"})
        );
        assert_eq!(
            serde_json::to_value(InstallEvent::Progress { downloaded: 5 }).unwrap(),
            json!({"event": "progress", "downloaded": 5})
        );
    }

    #[test]
    fn the_download_tooltip_follows_the_progress() {
        assert_eq!(
            progress_tooltip(Some(200), 50),
            "TickerGlass: downloading update... 25%"
        );
        assert_eq!(
            progress_tooltip(Some(100), 500),
            "TickerGlass: downloading update... 100%"
        );
        assert_eq!(
            progress_tooltip(None, 50),
            "TickerGlass: downloading update..."
        );
        assert_eq!(
            progress_tooltip(Some(0), 50),
            "TickerGlass: downloading update..."
        );
    }

    #[test]
    fn a_failed_install_says_what_happens_next() {
        let m = install_failure_message("permission denied", true);
        assert!(m.starts_with("The update could not be installed: permission denied"));
        assert!(m.ends_with("is starting again."));
        assert!(!install_failure_message("x", false).contains("starting again"));
    }

    #[test]
    fn the_relaunch_script_waits_for_our_pid_then_opens_the_bundle() {
        assert!(RELAUNCH_SCRIPT.contains("kill -0 \"$1\""));
        assert!(RELAUNCH_SCRIPT.contains(r#"exec "$2" "$0""#));
        assert!(RELAUNCH_SCRIPT.contains(r#"else exec "$0""#));
    }
}
