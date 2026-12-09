//! The menu-bar (tray) icon: Show TickerGlass, Pause alert notifications, Quit. A click on the icon
//! shows and focuses the main window.

use std::sync::atomic::Ordering;

use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::runtime::{lock, AppState};

pub const ID_SHOW: &str = "tray-show";
pub const ID_PAUSE: &str = "tray-pause";
pub const ID_QUIT: &str = "tray-quit";
const TRAY_ID: &str = "main";
/// A monochrome PNG with alpha: macOS draws it in the menu bar's colour (template image).
const ICON: &[u8] = include_bytes!("../icons/tray-template.png");

/// The pause item, kept so the setting and the tray stay in step.
pub struct TrayHandles {
    pause: CheckMenuItem<Wry>,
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
    let pause = CheckMenuItem::with_id(
        app,
        ID_PAUSE,
        "Pause alert notifications",
        true,
        paused,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, ID_QUIT, "Quit TickerGlass", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &PredefinedMenuItem::separator(app)?,
            &pause,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let icon = Image::from_bytes(ICON)?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon_templated(icon)
        .tooltip("TickerGlass")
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
    app.manage(TrayHandles { pause });
    Ok(())
}

/// Puts the pause check mark in the tray in line with the setting.
pub fn sync_pause(app: &AppHandle, paused: bool) {
    if let Some(h) = app.try_state::<TrayHandles>() {
        if let Err(e) = h.pause.set_checked(paused) {
            log::debug!("cannot update the tray check mark: {e}");
        }
    }
}
