//! The macOS app menu and the handler for menu and tray clicks (the tray carries the app items on
//! Windows and Linux). The Edit menu is not optional:
//! WKWebView only gets ⌘C/⌘V/⌘Z/⌘A when the menu has the standard items.

use std::sync::atomic::Ordering;

use tauri::{AppHandle, Emitter, Manager};

use crate::config::Mode;
use crate::prefs;
use crate::runtime::{lock, AppState};
use crate::window::{self, MAIN};

pub const ID_SETTINGS: &str = "app-settings";
pub const ID_UPDATES: &str = "app-updates";
pub const ID_QUIT: &str = "app-quit";
/// "Connect to a Server…" (local mode) / "Change Server…" (remote mode): shows the chooser.
pub const ID_CHANGE_SERVER: &str = "app-change-server";
pub const ID_USE_LOCAL: &str = "app-use-local";
pub const ID_BACK_HOME: &str = "view-back-home";
pub const ID_RELOAD: &str = "view-reload";
pub const ID_ZOOM_IN: &str = "view-zoom-in";
pub const ID_ZOOM_OUT: &str = "view-zoom-out";
pub const ID_ZOOM_RESET: &str = "view-zoom-reset";
pub const ID_SHOW_MAIN: &str = "window-show-main";
pub const ID_DOCS: &str = "help-docs";
pub const ID_ISSUES: &str = "help-issues";
pub const ID_LOGS: &str = "help-logs";

pub const DOCS_URL: &str = "https://github.com/YavuzAkbay/TickerGlass/tree/main/docs";
pub const ISSUES_URL: &str = "https://github.com/YavuzAkbay/TickerGlass/issues";

/// Event the web app listens to (`desktop/menu.ts`) to open its Settings dialog.
pub const EVENT_OPEN_SETTINGS: &str = "tg-open-settings";

const ZOOM_STEP: f64 = 0.1;
const ZOOM_MIN: f64 = 0.5;
const ZOOM_MAX: f64 = 2.0;

/// The next page zoom: one step from `current`, clamped; `None` resets to 1.0.
pub fn next_zoom(current: f64, step: Option<f64>) -> f64 {
    match step {
        None => 1.0,
        // Round to tenths so repeated steps do not drift (0.7000000000000001).
        Some(s) => (((current + s) * 10.0).round() / 10.0).clamp(ZOOM_MIN, ZOOM_MAX),
    }
}

/// The items that depend on the mode, kept so `sync_mode` can change them.
#[cfg(target_os = "macos")]
pub struct ModeMenu {
    app_menu: tauri::menu::Submenu<tauri::Wry>,
    change: tauri::menu::MenuItem<tauri::Wry>,
    use_local: tauri::menu::MenuItem<tauri::Wry>,
    view: tauri::menu::Submenu<tauri::Wry>,
    back: tauri::menu::MenuItem<tauri::Wry>,
    /// Whether `use_local` / `back` are in their menus right now.
    shown: std::sync::Mutex<(bool, bool)>,
}

/// Where the mode items go: after "Settings…" in the app menu, after "Reload" in View.
#[cfg(target_os = "macos")]
const USE_LOCAL_POS: usize = 5;
#[cfg(target_os = "macos")]
const BACK_POS: usize = 1;

/// The title of the item that opens the chooser.
pub fn change_title(mode: Mode) -> &'static str {
    match mode {
        Mode::Local => "Connect to a Server…",
        Mode::Remote => "Change Server…",
    }
}

/// Whether "Use on This Computer" and "Back to TickerGlass" are offered (remote mode only).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn remote_items(mode: Mode) -> bool {
    mode == Mode::Remote
}

/// Shows what fits the mode: "Connect to a Server…" or "Change Server…", and in remote mode
/// "Use on This Computer" and "Back to TickerGlass".
#[cfg(target_os = "macos")]
pub fn sync_mode(app: &AppHandle, mode: Mode) {
    let Some(m) = app.try_state::<ModeMenu>() else {
        return;
    };
    if let Err(e) = m.change.set_text(change_title(mode)) {
        log::warn!("cannot update the server menu item: {e}");
    }
    let want = remote_items(mode);
    let mut shown = lock(&m.shown);
    if shown.0 != want {
        let r = if want {
            m.app_menu.insert(&m.use_local, USE_LOCAL_POS)
        } else {
            m.app_menu.remove(&m.use_local)
        };
        match r {
            Ok(()) => shown.0 = want,
            Err(e) => log::warn!("cannot update the app menu: {e}"),
        }
    }
    if shown.1 != want {
        let r = if want {
            m.view.insert(&m.back, BACK_POS)
        } else {
            m.view.remove(&m.back)
        };
        match r {
            Ok(()) => shown.1 = want,
            Err(e) => log::warn!("cannot update the View menu: {e}"),
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn sync_mode(_app: &AppHandle, _mode: Mode) {}

#[cfg(target_os = "macos")]
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};

    let about = PredefinedMenuItem::about(
        app,
        Some("About TickerGlass"),
        Some(AboutMetadata {
            name: Some("TickerGlass".into()),
            version: Some(crate::runtime::APP_VERSION.into()),
            website: Some("https://github.com/YavuzAkbay/TickerGlass".into()),
            license: Some("AGPL-3.0-only".into()),
            ..Default::default()
        }),
    )?;
    let updates = MenuItem::with_id(
        app,
        ID_UPDATES,
        "Check for Updates…",
        crate::updater::enabled(app),
        None::<&str>,
    )?;
    let settings = MenuItem::with_id(app, ID_SETTINGS, "Settings…", true, Some("CmdOrCtrl+,"))?;
    let quit = MenuItem::with_id(app, ID_QUIT, "Quit TickerGlass", true, Some("CmdOrCtrl+Q"))?;
    let change = MenuItem::with_id(
        app,
        ID_CHANGE_SERVER,
        change_title(Mode::Local),
        true,
        None::<&str>,
    )?;
    let use_local = MenuItem::with_id(
        app,
        ID_USE_LOCAL,
        "Use on This Computer",
        true,
        None::<&str>,
    )?;
    let back = MenuItem::with_id(app, ID_BACK_HOME, "Back to TickerGlass", true, None::<&str>)?;
    let app_menu = Submenu::with_items(
        app,
        "TickerGlass",
        true,
        &[
            &about,
            &updates,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &change,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_id_and_items(
        app,
        "view",
        "View",
        true,
        &[
            &MenuItem::with_id(app, ID_RELOAD, "Reload", true, Some("CmdOrCtrl+R"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, ID_ZOOM_RESET, "Actual Size", true, Some("CmdOrCtrl+0"))?,
            &MenuItem::with_id(app, ID_ZOOM_IN, "Zoom In", true, Some("CmdOrCtrl+Plus"))?,
            &MenuItem::with_id(app, ID_ZOOM_OUT, "Zoom Out", true, Some("CmdOrCtrl+-"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    let window_menu = Submenu::with_id_and_items(
        app,
        "window",
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, Some("Zoom"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, ID_SHOW_MAIN, "Show Main Window", true, None::<&str>)?,
        ],
    )?;
    let help = Submenu::with_id_and_items(
        app,
        "help",
        "Help",
        true,
        &[
            &MenuItem::with_id(app, ID_DOCS, "Documentation", true, None::<&str>)?,
            &MenuItem::with_id(app, ID_ISSUES, "Report an Issue", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, ID_LOGS, "Show Logs", true, None::<&str>)?,
        ],
    )?;
    let menu = Menu::with_items(app, &[&app_menu, &edit, &view, &window_menu, &help])?;
    menu.set_as_app_menu()?;
    window_menu.set_as_windows_menu_for_nsapp()?;
    help.set_as_help_menu_for_nsapp()?;
    app.manage(ModeMenu {
        app_menu,
        change,
        use_local,
        view,
        back,
        shown: std::sync::Mutex::new((false, false)),
    });
    log::info!("app menu built");
    Ok(())
}

/// Windows and Linux get no menu bar (like most current apps there): the tray menu carries the
/// app items (`tray.rs`) and the web app handles the keyboard shortcuts (`desktop/shortcuts.ts`).
#[cfg(not(target_os = "macos"))]
pub fn install(_app: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

/// Really quits (⌘Q, the tray's Quit): the window is not hidden on the way out.
pub fn quit(app: &AppHandle) {
    app.state::<AppState>()
        .quit_requested
        .store(true, Ordering::SeqCst);
    app.exit(0);
}

/// One handler for the app menu and the tray menu (their ids do not overlap).
pub fn handle(app: &AppHandle, id: &str) {
    match id {
        ID_SETTINGS => {
            window::show_main(app);
            if let Err(e) = app.emit_to(MAIN, EVENT_OPEN_SETTINGS, ()) {
                log::warn!("cannot ask the app to open Settings: {e}");
            }
        }
        ID_UPDATES => crate::updater::menu_check(app),
        ID_QUIT | crate::tray::ID_QUIT => quit(app),
        ID_CHANGE_SERVER => window::off_main_thread(app, "show-chooser", |app| {
            if let Err(e) = window::show_chooser(&app, true) {
                log::warn!("cannot show the chooser: {e}");
            }
        }),
        ID_USE_LOCAL => {
            // Off the main thread, like the chooser's own answer: it builds windows and waits.
            let app = app.clone();
            let spawned = std::thread::Builder::new()
                .name("use-local".into())
                .spawn(move || {
                    if let Err(e) = crate::mode::apply_choice(&app, Mode::Local, None) {
                        log::warn!("cannot switch to this computer: {e}");
                    }
                });
            if let Err(e) = spawned {
                log::warn!("cannot switch to this computer: {e}");
            }
        }
        ID_BACK_HOME | crate::tray::ID_BACK => window::go_home(app),
        crate::tray::ID_SHOW | ID_SHOW_MAIN => window::show_main(app),
        crate::tray::ID_PAUSE => {
            prefs::toggle_paused(app);
        }
        ID_RELOAD => {
            if let Some(w) = app.get_webview_window(MAIN) {
                if let Err(e) = w.eval("window.location.reload()") {
                    log::warn!("cannot reload: {e}");
                }
            }
        }
        ID_ZOOM_IN => zoom(app, Some(ZOOM_STEP)),
        ID_ZOOM_OUT => zoom(app, Some(-ZOOM_STEP)),
        ID_ZOOM_RESET => zoom(app, None),
        ID_DOCS => window::open_url(DOCS_URL),
        ID_ISSUES => window::open_url(ISSUES_URL),
        ID_LOGS => {
            let dir = app.state::<AppState>().log_dir.clone();
            if let Err(e) = window::reveal_dir(&dir) {
                log::warn!("cannot open the logs folder: {e}");
            }
        }
        _ => {}
    }
}

/// Keyboard shortcuts of the page on Windows and Linux, which have no app menu to carry them
/// (`apps/web/src/desktop/shortcuts.ts`): only view actions, never anything that changes data,
/// the mode or the server. Both modes' pages may call it (zooming is harmless).
#[tauri::command]
pub fn view_action(window: tauri::WebviewWindow, action: String) -> Result<(), String> {
    window::main_caller_ok(&window)?;
    let app = window.app_handle();
    match action.as_str() {
        "zoom-in" => zoom(app, Some(ZOOM_STEP)),
        "zoom-out" => zoom(app, Some(-ZOOM_STEP)),
        "zoom-reset" => zoom(app, None),
        "reload" => handle(app, ID_RELOAD),
        "settings" => handle(app, ID_SETTINGS),
        "fullscreen" => {
            let full = window.is_fullscreen().unwrap_or(false);
            window.set_fullscreen(!full).map_err(|e| e.to_string())?;
        }
        _ => return Err("unknown action".into()),
    }
    Ok(())
}

fn zoom(app: &AppHandle, step: Option<f64>) {
    let state = app.state::<AppState>();
    let next = {
        let mut z = lock(&state.zoom);
        *z = next_zoom(*z, step);
        *z
    };
    if let Some(w) = app.get_webview_window(MAIN) {
        if let Err(e) = w.set_zoom(next) {
            log::warn!("cannot zoom: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zoom_steps_clamp_and_reset() {
        assert_eq!(next_zoom(1.0, Some(0.1)), 1.1);
        assert_eq!(next_zoom(1.1, Some(-0.1)), 1.0);
        assert_eq!(next_zoom(2.0, Some(0.1)), 2.0);
        assert_eq!(next_zoom(0.5, Some(-0.1)), 0.5);
        assert_eq!(next_zoom(1.7, None), 1.0);
        let mut z = 1.0;
        for _ in 0..7 {
            z = next_zoom(z, Some(0.1));
        }
        assert_eq!(z, 1.7);
    }

    #[test]
    fn menu_and_tray_ids_are_distinct() {
        let ids = [
            ID_SETTINGS,
            ID_UPDATES,
            ID_QUIT,
            ID_CHANGE_SERVER,
            ID_USE_LOCAL,
            ID_BACK_HOME,
            ID_RELOAD,
            ID_ZOOM_IN,
            ID_ZOOM_OUT,
            ID_ZOOM_RESET,
            ID_SHOW_MAIN,
            ID_DOCS,
            ID_ISSUES,
            ID_LOGS,
            crate::tray::ID_SHOW,
            crate::tray::ID_PAUSE,
            crate::tray::ID_QUIT,
        ];
        let set: std::collections::HashSet<_> = ids.iter().collect();
        assert_eq!(set.len(), ids.len());
    }

    #[test]
    fn the_server_items_follow_the_mode() {
        assert_eq!(change_title(Mode::Local), "Connect to a Server…");
        assert_eq!(change_title(Mode::Remote), "Change Server…");
        assert!(!remote_items(Mode::Local));
        assert!(remote_items(Mode::Remote));
    }

    #[test]
    fn help_urls_are_https_github() {
        for u in [DOCS_URL, ISSUES_URL] {
            assert!(u.starts_with("https://github.com/YavuzAkbay/TickerGlass"));
        }
    }
}
