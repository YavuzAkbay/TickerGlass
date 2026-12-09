//! Desktop preferences (Settings → Desktop): the two commands the web app calls, the pure rules
//! for applying them, and what closing the main window does.

use std::sync::atomic::Ordering;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::config::{AppConfig, DesktopPrefs};
use crate::runtime::{lock, AppState};
use crate::window::MAIN;

/// What the web app sees and sets. `startAtLogin` is the OS's login item, not a stored field.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrefsView {
    pub keep_running_in_background: bool,
    pub start_at_login: bool,
    pub pause_notifications: bool,
}

impl PrefsView {
    pub fn of(prefs: &DesktopPrefs, start_at_login: bool) -> Self {
        Self {
            keep_running_in_background: prefs.keep_running_in_background,
            start_at_login,
            pause_notifications: prefs.pause_notifications,
        }
    }
}

/// What closing the main window does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
    /// Hide it; the app, the services and the alerts keep running.
    HideToTray,
    /// Let it close (which ends the app).
    Close,
}

/// Hide only when the user wants it, a menu-bar icon exists to bring the window back, and we
/// are not already quitting.
pub fn close_action(prefs: &DesktopPrefs, tray_available: bool, quitting: bool) -> CloseAction {
    if prefs.keep_running_in_background && tray_available && !quitting {
        CloseAction::HideToTray
    } else {
        CloseAction::Close
    }
}

/// Whether the one-time "still running" notification is due for this close.
pub fn hint_due(prefs: &DesktopPrefs) -> bool {
    !prefs.background_hint_shown
}

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == MAIN {
        Ok(())
    } else {
        Err("not available here".into())
    }
}

#[cfg(desktop)]
fn login_item_enabled(app: &AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or_else(|e| {
        log::warn!("cannot read the login item: {e}");
        false
    })
}
#[cfg(not(desktop))]
fn login_item_enabled(_app: &AppHandle) -> bool {
    false
}

#[cfg(desktop)]
fn set_login_item(app: &AppHandle, on: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let launch = app.autolaunch();
    let now = launch.is_enabled().unwrap_or(false);
    if now == on {
        return Ok(());
    }
    let r = if on {
        launch.enable()
    } else {
        launch.disable()
    };
    r.map_err(|e| format!("cannot change the login item: {e}"))
}
#[cfg(not(desktop))]
fn set_login_item(_app: &AppHandle, _on: bool) -> Result<(), String> {
    Ok(())
}

pub fn current(app: &AppHandle) -> PrefsView {
    let state = app.state::<AppState>();
    let prefs = lock(&state.prefs).clone();
    PrefsView::of(&prefs, login_item_enabled(app))
}

/// Runs `change` on the preferences and saves the file, all under the one lock: two changes
/// (Settings, the tray, the hint) cannot interleave or save out of order.
pub fn update<R>(app: &AppHandle, change: impl FnOnce(&mut DesktopPrefs) -> R) -> R {
    let state = app.state::<AppState>();
    let mut prefs = lock(&state.prefs);
    let out = change(&mut prefs);
    let saved = prefs.clone();
    if let Err(e) = AppConfig::update(&state.config_file, |c| c.prefs = saved) {
        log::warn!("cannot save the desktop preferences: {e}");
    }
    out
}

/// Flips the notification pause (tray item), atomically.
pub fn toggle_paused(app: &AppHandle) {
    update(app, |p| p.pause_notifications = !p.pause_notifications);
    after_pause_change(app);
}

/// Tray check mark and the event an open Settings dialog follows, from the saved value.
fn after_pause_change(app: &AppHandle) {
    let paused = lock(&app.state::<AppState>().prefs).pause_notifications;
    crate::tray::sync_pause(app, paused);
    announce(app);
}

fn announce(app: &AppHandle) {
    if let Err(e) = app.emit_to(MAIN, "tg-desktop-prefs", current(app)) {
        log::debug!("cannot announce the preferences: {e}");
    }
}

/// True when the one-time "still running" hint has not been shown yet.
pub fn hint_pending(app: &AppHandle) -> bool {
    hint_due(&lock(&app.state::<AppState>().prefs))
}

/// Records the hint as shown (call only once it really was shown).
pub fn mark_hint_shown(app: &AppHandle) {
    update(app, |p| p.background_hint_shown = true);
}

/// A partial change from the web app: only the fields present are touched, so a Settings dialog
/// that was open with stale values cannot revert what changed meanwhile.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrefsPatch {
    pub keep_running_in_background: Option<bool>,
    pub start_at_login: Option<bool>,
    pub pause_notifications: Option<bool>,
}

/// Applies the stored fields of a patch (the login item is the OS's, handled separately).
pub fn apply_patch(prefs: &mut DesktopPrefs, patch: &PrefsPatch) {
    if let Some(v) = patch.keep_running_in_background {
        prefs.keep_running_in_background = v;
    }
    if let Some(v) = patch.pause_notifications {
        prefs.pause_notifications = v;
    }
}

/// What a requested "start at login" value means given the login item's current state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginPlan {
    Keep,
    /// Turning it on needs the user's native confirmation first.
    ConfirmThenEnable,
    Disable,
}

pub fn login_plan(currently: bool, wanted: Option<bool>) -> LoginPlan {
    match wanted {
        Some(true) if !currently => LoginPlan::ConfirmThenEnable,
        Some(false) if currently => LoginPlan::Disable,
        _ => LoginPlan::Keep,
    }
}

/// The native "Start TickerGlass when you log in?" question, asked by Rust so a page cannot
/// answer it. Blocks: call it off the main thread.
fn confirm_login_item(app: &AppHandle) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    app.dialog()
        .message("Start TickerGlass when you log in?")
        .title("TickerGlass")
        .buttons(MessageDialogButtons::YesNo)
        .blocking_show()
}

#[tauri::command]
pub fn get_desktop_prefs(window: WebviewWindow, app: AppHandle) -> Result<PrefsView, String> {
    main_only(&window)?;
    Ok(current(&app))
}

/// Applies a partial change; answers with what is really set (the login item can be refused
/// by the OS or by the user's answer to the confirmation).
#[tauri::command]
pub async fn set_desktop_prefs(
    window: WebviewWindow,
    app: AppHandle,
    prefs: PrefsPatch,
) -> Result<PrefsView, String> {
    main_only(&window)?;
    match login_plan(login_item_enabled(&app), prefs.start_at_login) {
        LoginPlan::Keep => {}
        LoginPlan::Disable => set_login_item(&app, false)?,
        LoginPlan::ConfirmThenEnable => {
            let asker = app.clone();
            let yes = tauri::async_runtime::spawn_blocking(move || confirm_login_item(&asker))
                .await
                .map_err(|e| format!("the confirmation failed: {e}"))?;
            if yes {
                set_login_item(&app, true)?;
            } else {
                log::info!("start at login: not enabled (the user said no)");
            }
        }
    }
    update(&app, |p| apply_patch(p, &prefs));
    after_pause_change(&app);
    log::info!("desktop preferences changed: {prefs:?}");
    Ok(current(&app))
}

/// True when the user explicitly quit (menu, tray): windows closing from here on are not a
/// "close to the menu bar".
pub fn quitting(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    state.quit_requested.load(Ordering::SeqCst) || state.exit_started.load(Ordering::SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_hides_only_when_wanted_and_possible() {
        let keep = DesktopPrefs::default();
        assert_eq!(close_action(&keep, true, false), CloseAction::HideToTray);
        assert_eq!(close_action(&keep, false, false), CloseAction::Close);
        assert_eq!(close_action(&keep, true, true), CloseAction::Close);
        let quit = DesktopPrefs {
            keep_running_in_background: false,
            ..keep
        };
        assert_eq!(close_action(&quit, true, false), CloseAction::Close);
    }

    #[test]
    fn the_hint_is_due_once() {
        let mut p = DesktopPrefs::default();
        assert!(hint_due(&p));
        p.background_hint_shown = true;
        assert!(!hint_due(&p));
    }

    #[test]
    fn a_patch_touches_only_the_fields_it_carries() {
        let mut p = DesktopPrefs {
            keep_running_in_background: true,
            pause_notifications: true,
            background_hint_shown: true,
        };
        apply_patch(
            &mut p,
            &PrefsPatch {
                keep_running_in_background: Some(false),
                ..Default::default()
            },
        );
        assert!(!p.keep_running_in_background);
        assert!(p.pause_notifications, "not in the patch: kept");
        assert!(p.background_hint_shown);
        apply_patch(&mut p, &PrefsPatch::default());
        assert!(!p.keep_running_in_background);
    }

    #[test]
    fn a_patch_reads_from_partial_camel_case_json() {
        let p: PrefsPatch = serde_json::from_str(r#"{"pauseNotifications":false}"#).unwrap();
        assert_eq!(p.pause_notifications, Some(false));
        assert_eq!(p.keep_running_in_background, None);
        assert_eq!(p.start_at_login, None);
    }

    #[test]
    fn only_enabling_the_login_item_asks() {
        assert_eq!(login_plan(false, Some(true)), LoginPlan::ConfirmThenEnable);
        assert_eq!(login_plan(true, Some(true)), LoginPlan::Keep);
        assert_eq!(login_plan(true, Some(false)), LoginPlan::Disable);
        assert_eq!(login_plan(false, Some(false)), LoginPlan::Keep);
        assert_eq!(login_plan(false, None), LoginPlan::Keep);
        assert_eq!(login_plan(true, None), LoginPlan::Keep);
    }

    #[test]
    fn the_view_uses_camel_case_and_the_login_item_state() {
        let v = PrefsView::of(&DesktopPrefs::default(), true);
        let json = serde_json::to_value(v).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "keepRunningInBackground": true,
                "startAtLogin": true,
                "pauseNotifications": false
            })
        );
        let back: PrefsView = serde_json::from_value(json).unwrap();
        assert_eq!(back, v);
    }
}
