//! The menu-bar (tray) icon: Show TickerGlass, Back to TickerGlass (remote mode), Pause alert
//! notifications, Quit. A click on the icon shows and focuses the main window.
//!
//! Windows and Linux have no app menu (`menu.rs` is macOS only), so their tray menu also carries
//! Settings, the server switch, Check for Updates, Show Logs and Help. Linux tray icons
//! (AppIndicator) report no clicks at all: "Show TickerGlass" stays the first item there.

use std::sync::atomic::Ordering;

use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::config::Mode;
use crate::runtime::{lock, AppState};

pub const ID_SHOW: &str = "tray-show";
pub const ID_PAUSE: &str = "tray-pause";
pub const ID_QUIT: &str = "tray-quit";
pub const ID_BACK: &str = "tray-back-home";
const TRAY_ID: &str = "main";
/// A monochrome PNG with alpha: macOS draws it in the menu bar's colour (template image).
#[cfg(target_os = "macos")]
const ICON: &[u8] = include_bytes!("../icons/tray-template.png");
/// Windows and Linux trays show icons as they are: the colour app icon.
#[cfg(not(target_os = "macos"))]
const ICON: &[u8] = include_bytes!("../icons/32x32.png");

/// The pause item, kept so the setting and the tray stay in step.
pub struct TrayHandles {
    pause: CheckMenuItem<Wry>,
    /// "Back to TickerGlass": only in remote mode (returns the window to the server).
    back: MenuItem<Wry>,
    /// "Connect to a Server…" / "Change Server…" (no app menu holds it outside macOS).
    #[cfg(not(target_os = "macos"))]
    change: MenuItem<Wry>,
}

/// Builds the tray icon. On failure the app still works, but closing the window quits (there
/// would be no way back to a hidden window): `tray_ok` stays false. Returns whether it exists.
pub fn create(app: &AppHandle) -> bool {
    match build(app) {
        Ok(()) => {
            app.state::<AppState>()
                .tray_ok
                .store(true, Ordering::SeqCst);
            log::info!("menu-bar icon created");
            true
        }
        Err(e) => {
            log::warn!("cannot create the menu-bar icon: {e}");
            false
        }
    }
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    let paused = lock(&app.state::<AppState>().prefs).pause_notifications;
    let show = MenuItem::with_id(app, ID_SHOW, "Show TickerGlass", true, None::<&str>)?;
    let back = MenuItem::with_id(
        app,
        ID_BACK,
        "Back to TickerGlass",
        crate::window::back_available(*lock(&app.state::<AppState>().active_mode)),
        None::<&str>,
    )?;
    let pause = CheckMenuItem::with_id(
        app,
        ID_PAUSE,
        "Pause alert notifications",
        true,
        paused,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, ID_QUIT, "Quit TickerGlass", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    #[cfg(target_os = "macos")]
    let menu = Menu::with_items(app, &[&show, &back, &sep()?, &pause, &sep()?, &quit])?;
    #[cfg(not(target_os = "macos"))]
    let (menu, change) = {
        use crate::menu as m;
        let mode = lock(&app.state::<AppState>().active_mode).unwrap_or(Mode::Local);
        let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
        let change = item(m::ID_CHANGE_SERVER, m::change_title(mode))?;
        let menu = Menu::with_items(
            app,
            &[
                &show,
                &back,
                &sep()?,
                &item(m::ID_SETTINGS, "Settings…")?,
                &change,
                &item(m::ID_UPDATES, "Check for Updates…")?,
                &sep()?,
                &pause,
                &sep()?,
                &item(m::ID_LOGS, "Show Logs")?,
                &item(m::ID_DOCS, "Help")?,
                &sep()?,
                &quit,
            ],
        )?;
        (menu, change)
    };
    let icon = Image::from_bytes(ICON)?;
    let builder = TrayIconBuilder::with_id(TRAY_ID);
    #[cfg(target_os = "macos")]
    let builder = builder.icon_templated(icon);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.icon(icon);
    builder
        .tooltip(DEFAULT_TOOLTIP)
        .menu(&menu)
        // Left click shows the window; the menu is for the right click.
        .show_menu_on_left_click(false)
        // Menu clicks reach the app-wide handler (`menu::handle`, set on the builder).
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                crate::window::show_main(tray.app_handle());
            }
        })
        .build(app)?;
    app.manage(TrayHandles {
        pause,
        back,
        #[cfg(not(target_os = "macos"))]
        change,
    });
    Ok(())
}

/// The tooltip the tray icon has when nothing else is going on.
pub const DEFAULT_TOOLTIP: &str = "TickerGlass";

/// Sets the tray icon's tooltip (progress of an update). Nothing happens without a tray icon.
pub fn set_tooltip(app: &AppHandle, text: &str) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Err(e) = tray.set_tooltip(Some(text)) {
            log::debug!("cannot set the tray tooltip: {e}");
        }
    }
}

/// Puts the pause check mark in the tray in line with the setting.
pub fn sync_pause(app: &AppHandle, paused: bool) {
    if let Some(h) = app.try_state::<TrayHandles>() {
        if let Err(e) = h.pause.set_checked(paused) {
            log::debug!("cannot update the tray check mark: {e}");
        }
    }
}

/// "Back to TickerGlass" is there for remote mode only (it needs a server to go back to).
pub fn sync_mode(app: &AppHandle, mode: Mode) {
    if let Some(h) = app.try_state::<TrayHandles>() {
        if let Err(e) = h
            .back
            .set_enabled(crate::window::back_available(Some(mode)))
        {
            log::debug!("cannot update the tray item: {e}");
        }
        #[cfg(not(target_os = "macos"))]
        if let Err(e) = h.change.set_text(crate::menu::change_title(mode)) {
            log::debug!("cannot update the tray server item: {e}");
        }
    }
}
