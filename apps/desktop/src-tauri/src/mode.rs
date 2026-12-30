//! Local or remote: which mode the app starts in, the chooser's commands and switching.
//!
//! Local runs the bundled services on this computer (the recommended way). Remote shows an
//! existing self-hosted server. The choice lives in `desktop.json` (`mode`, `serverUrl`); the
//! boot thread (`runtime.rs`) reads it, and a change only sets a flag for that thread, which
//! stops what runs and starts the other mode. Data of local mode is never touched by switching.

use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::config::{AppConfig, Mode};
use crate::runtime::{lock, AppState};
use crate::server::{self, ServerAddr};
use crate::window::{self, CHOOSER, SPLASH};

/// What the boot thread does at launch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Startup {
    Local,
    Remote(ServerAddr),
    /// First run (or an unusable saved server address): ask.
    Chooser,
}

/// Decides from the saved file. A file with no `mode` that already has a database is an
/// installation from before the chooser existed: local, without asking. A `mode` that is there
/// but not understood (a newer or hand-edited file) asks, never guesses. A saved server address
/// goes through the same rules as a typed one, so editing the file cannot get around them.
pub fn startup(cfg: &AppConfig, db_exists: bool) -> Startup {
    match cfg.mode {
        Some(Mode::Local) => Startup::Local,
        Some(Mode::Remote) => match cfg.server_url.as_deref().map(server::normalize_server_url) {
            Some(Ok(addr)) => Startup::Remote(addr),
            _ => Startup::Chooser,
        },
        None if cfg.mode_unreadable => Startup::Chooser,
        None if db_exists => Startup::Local,
        None => Startup::Chooser,
    }
}

/// An old installation that is silently treated as local gets that written down, so the choice
/// does not depend on the database file being there next time.
pub fn needs_migration_write(cfg: &AppConfig, decided: &Startup) -> bool {
    cfg.mode.is_none() && *decided == Startup::Local
}

fn label_is(window: &WebviewWindow, label: &str) -> Result<(), String> {
    if window.label() == label {
        Ok(())
    } else {
        Err("not available here".into())
    }
}

/// The chooser's commands answer the chooser only (capabilities grant them to it alone; this
/// label check is the second lock).
pub fn chooser_only(window: &WebviewWindow) -> Result<(), String> {
    label_is(window, CHOOSER)
}

/// What the chooser shows when it opens.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChooserState {
    /// The mode in use now (`local` | `remote`), none on the first run.
    pub mode: Option<&'static str>,
    /// The saved server address, to prefill the field.
    pub server_url: Option<String>,
    /// There is something to go back to (not the first run).
    pub can_cancel: bool,
    pub app_version: &'static str,
}

#[tauri::command]
pub fn get_chooser_state(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<ChooserState, String> {
    chooser_only(&window)?;
    let cfg = AppConfig::load(&state.config_file);
    let active = *lock(&state.active_mode);
    Ok(ChooserState {
        mode: cfg.mode.map(Mode::as_str),
        server_url: cfg.server_url,
        can_cancel: active.is_some(),
        app_version: crate::runtime::APP_VERSION,
    })
}

/// The user's answer. `url` is only read for `remote`; it is checked again here (the network
/// check was `test_server`'s job).
#[tauri::command]
pub async fn choose_mode(
    window: WebviewWindow,
    app: AppHandle,
    mode: String,
    url: Option<String>,
) -> Result<(), String> {
    chooser_only(&window)?;
    let mode = match mode.as_str() {
        "local" => Mode::Local,
        "remote" => Mode::Remote,
        _ => return Err("unknown choice".into()),
    };
    apply_choice(&app, mode, url.as_deref())
}

#[tauri::command]
pub fn cancel_chooser(window: WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    chooser_only(&window)?;
    if lock(&state.active_mode).is_none() {
        return Err("choose how to use TickerGlass first".into());
    }
    window.destroy().map_err(|e| e.to_string())
}

/// A page may ask for the chooser at most this often.
pub const CHOOSER_REQUEST_GAP: Duration = Duration::from_secs(30);

/// Records a request and says whether it may go ahead: the first one, and then one per `gap`.
pub fn chooser_request_allowed(last: &mut Option<Instant>, now: Instant, gap: Duration) -> bool {
    match *last {
        Some(t) if now.saturating_duration_since(t) < gap => false,
        _ => {
            *last = Some(now);
            true
        }
    }
}

/// Settings → Desktop → Connection → "Change…" (also the remote page can ask: the user still
/// decides in the chooser, and the page cannot answer for them). A page could ask over and
/// over, so: nothing when the chooser is already open, one request per 30 seconds, and the
/// window does not take the focus unless the app already has it.
#[tauri::command]
pub async fn open_mode_chooser(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    window::main_caller_ok(&window)?;
    if app.get_webview_window(CHOOSER).is_some() {
        return Ok(());
    }
    let state = app.state::<AppState>();
    let allowed = chooser_request_allowed(
        &mut lock(&state.last_chooser_request),
        Instant::now(),
        CHOOSER_REQUEST_GAP,
    );
    if !allowed {
        log::info!("a page asked for the chooser again too soon: ignored");
        return Ok(());
    }
    let focused = window.is_focused().unwrap_or(false);
    window::show_chooser(&app, focused).map_err(|e| e.to_string())
}

/// Splash: "Change server…". Async: a sync command runs on the main thread, where building the
/// window deadlocks on Windows.
#[tauri::command]
pub async fn open_chooser(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    label_is(&window, SPLASH)?;
    window::show_chooser(&app, true).map_err(|e| e.to_string())
}

/// Splash: "Use on this computer instead".
#[tauri::command]
pub async fn use_local_instead(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    label_is(&window, SPLASH)?;
    apply_choice(&app, Mode::Local, None)
}

/// Whether choosing `mode` (with this server) changes nothing: it already runs and is ready.
pub fn is_no_change(
    active: Option<Mode>,
    phase: &str,
    saved_server: Option<&str>,
    mode: Mode,
    server: Option<&ServerAddr>,
) -> bool {
    active == Some(mode)
        && phase == "ready"
        && match (mode, server) {
            (Mode::Local, _) => true,
            (Mode::Remote, Some(addr)) => saved_server == Some(addr.origin.as_str()),
            (Mode::Remote, None) => false,
        }
}

/// Saves the choice and hands it to the boot thread. Safe from any thread.
pub fn apply_choice(app: &AppHandle, mode: Mode, url: Option<&str>) -> Result<(), String> {
    let state = app.state::<AppState>();
    let addr = match mode {
        Mode::Local => None,
        Mode::Remote => Some(server::normalize_server_url(
            url.ok_or("Enter the address of your server.")?,
        )?),
    };
    let saved = AppConfig::load(&state.config_file);
    let phase = lock(&state.status).phase;
    let active = *lock(&state.active_mode);
    let unchanged = is_no_change(
        active,
        phase,
        saved.server_url.as_deref(),
        mode,
        addr.as_ref(),
    );
    if !unchanged {
        AppConfig::update(&state.config_file, |c| {
            c.mode = Some(mode);
            if let Some(a) = &addr {
                c.server_url = Some(a.origin.clone());
            }
        })
        .map_err(|e| format!("Cannot save your choice: {e}"))?;
        log::info!(
            "mode chosen: {}{}",
            mode.as_str(),
            addr.as_ref()
                .map(|a| format!(" ({})", a.host))
                .unwrap_or_default()
        );
        crate::runtime::begin_switch(app, mode, addr.as_ref().map(|a| a.host.as_str()));
        // Another window first: the app ends with the last one. The splash shows the progress.
        window::show_splash(app).map_err(|e| e.to_string())?;
    }
    state
        .choice_made
        .store(true, std::sync::atomic::Ordering::SeqCst);
    if let Some(chooser) = app.get_webview_window(CHOOSER) {
        chooser.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn remote_cfg(url: Option<&str>) -> AppConfig {
        AppConfig {
            mode: Some(Mode::Remote),
            server_url: url.map(str::to_string),
            ..AppConfig::default()
        }
    }

    #[test]
    fn a_fresh_install_asks() {
        assert_eq!(startup(&AppConfig::default(), false), Startup::Chooser);
    }

    #[test]
    fn an_existing_database_without_a_mode_is_local_without_asking() {
        let cfg = AppConfig::default();
        let decided = startup(&cfg, true);
        assert_eq!(decided, Startup::Local);
        assert!(needs_migration_write(&cfg, &decided));
        // Already chosen: nothing to write; a fresh install is not migrated either.
        let chosen = AppConfig {
            mode: Some(Mode::Local),
            ..AppConfig::default()
        };
        assert!(!needs_migration_write(&chosen, &startup(&chosen, true)));
        assert!(!needs_migration_write(&cfg, &startup(&cfg, false)));
    }

    #[test]
    fn an_unreadable_mode_asks_even_with_a_database() {
        let cfg = AppConfig {
            mode_unreadable: true,
            ..AppConfig::default()
        };
        assert_eq!(startup(&cfg, true), Startup::Chooser);
        assert_eq!(startup(&cfg, false), Startup::Chooser);
        assert!(!needs_migration_write(&cfg, &startup(&cfg, true)));
    }

    #[test]
    fn a_chosen_mode_wins_over_the_database() {
        let local = AppConfig {
            mode: Some(Mode::Local),
            ..AppConfig::default()
        };
        assert_eq!(startup(&local, false), Startup::Local);
        assert_eq!(startup(&local, true), Startup::Local);
        // Remote with a database from an earlier local use: stays remote.
        let Startup::Remote(addr) = startup(&remote_cfg(Some("https://tg.example.com")), true)
        else {
            panic!("remote");
        };
        assert_eq!(addr.origin, "https://tg.example.com");
    }

    #[test]
    fn remote_without_a_usable_address_asks_again() {
        assert_eq!(startup(&remote_cfg(None), true), Startup::Chooser);
        assert_eq!(startup(&remote_cfg(Some("")), true), Startup::Chooser);
        assert_eq!(
            startup(&remote_cfg(Some("ftp://x")), true),
            Startup::Chooser
        );
        // A hand-edited file cannot allow plain http to a public host.
        assert_eq!(
            startup(&remote_cfg(Some("http://example.com")), true),
            Startup::Chooser
        );
        assert!(matches!(
            startup(&remote_cfg(Some("http://192.168.1.20:8000")), false),
            Startup::Remote(_)
        ));
    }

    #[test]
    fn choosing_what_already_runs_changes_nothing() {
        let addr = server::normalize_server_url("https://tg.example.com").unwrap();
        let same = |active, phase, saved: Option<&str>, mode, srv: Option<&ServerAddr>| {
            is_no_change(active, phase, saved, mode, srv)
        };
        assert!(same(Some(Mode::Local), "ready", None, Mode::Local, None));
        assert!(!same(Some(Mode::Local), "failed", None, Mode::Local, None));
        assert!(!same(
            Some(Mode::Local),
            "ready",
            None,
            Mode::Remote,
            Some(&addr)
        ));
        assert!(same(
            Some(Mode::Remote),
            "ready",
            Some("https://tg.example.com"),
            Mode::Remote,
            Some(&addr)
        ));
        assert!(!same(
            Some(Mode::Remote),
            "ready",
            Some("https://other.example.com"),
            Mode::Remote,
            Some(&addr)
        ));
        assert!(!same(
            Some(Mode::Remote),
            "failed",
            Some("https://tg.example.com"),
            Mode::Remote,
            Some(&addr)
        ));
        assert!(!same(None, "starting", None, Mode::Local, None));
    }

    #[test]
    fn the_chooser_can_be_requested_once_per_gap() {
        let t0 = Instant::now();
        let gap = Duration::from_secs(30);
        let mut last = None;
        assert!(chooser_request_allowed(&mut last, t0, gap));
        assert!(!chooser_request_allowed(
            &mut last,
            t0 + Duration::from_secs(1),
            gap
        ));
        assert!(!chooser_request_allowed(
            &mut last,
            t0 + Duration::from_secs(29),
            gap
        ));
        // A refused request does not extend the wait.
        assert!(chooser_request_allowed(
            &mut last,
            t0 + Duration::from_secs(30),
            gap
        ));
        assert!(!chooser_request_allowed(
            &mut last,
            t0 + Duration::from_secs(31),
            gap
        ));
    }

    #[test]
    fn the_chooser_state_uses_camel_case() {
        let json = serde_json::to_value(ChooserState {
            mode: Some("remote"),
            server_url: Some("https://a.example".into()),
            can_cancel: true,
            app_version: "0.4.2",
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "mode": "remote",
                "serverUrl": "https://a.example",
                "canCancel": true,
                "appVersion": "0.4.2"
            })
        );
    }
}
