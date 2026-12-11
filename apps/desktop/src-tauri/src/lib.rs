//! TickerGlass desktop shell: runs the bundled API and alerts service on the user's machine
//! and shows the web app in a native window.

mod alerts_ws;
mod backup;
mod config;
mod files;
#[cfg(windows)]
mod job;
mod logs;
mod menu;
mod mode;
mod orphans;
mod prefs;
mod process;
mod runtime;
mod server;
mod sidecar;
mod tray;
mod updater;
mod window;

use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{Manager, RunEvent, State, WebviewWindow, WindowEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
use tauri_plugin_notification::NotificationExt;

use crate::config::AppConfig;
use crate::prefs::CloseAction;
use crate::runtime::{lock, AppState, Status};

/// Argument the login item passes: start in the menu bar without showing a window.
const HIDDEN_ARG: &str = "--hidden";

/// These commands are for the bundled splash only (capabilities grant them to it alone; this
/// label check is the second lock on that door).
fn splash_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == window::SPLASH {
        Ok(())
    } else {
        Err("not available here".into())
    }
}

#[tauri::command]
fn get_status(window: WebviewWindow, state: State<'_, AppState>) -> Result<Status, String> {
    splash_only(&window)?;
    Ok(state
        .status
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

#[tauri::command]
fn show_logs(window: WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    splash_only(&window)?;
    window::reveal_dir(&state.log_dir)
}

/// "Try again" after a failure: boots the background services again.
#[tauri::command]
fn retry_start(window: WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    splash_only(&window)?;
    if runtime::request_retry(&state) {
        Ok(())
    } else {
        Err("nothing to retry".into())
    }
}

/// A first run (no mode saved, no database) opens the chooser rather than the splash.
fn needs_chooser(paths: &config::Paths) -> bool {
    let cfg = AppConfig::load(&paths.config_file());
    mode::startup(&cfg, paths.db_file().exists()) == mode::Startup::Chooser
}

pub fn run() {
    // WebKitGTK's DMA-BUF renderer shows blank windows on many NVIDIA and some Wayland setups.
    // Off unless the user chose otherwise; must be set before the first webview exists.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        // Still single-threaded here: no other thread reads the environment yet.
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    let log_plugin = tauri_plugin_log::Builder::new()
        .targets([
            Target::new(TargetKind::LogDir {
                file_name: Some("tickerglass".into()),
            }),
            Target::new(TargetKind::Stdout),
        ])
        .level(log::LevelFilter::Info)
        .max_file_size(2 * 1024 * 1024)
        .rotation_strategy(RotationStrategy::KeepOne)
        .build();

    let app = tauri::Builder::default()
        // First: a second launch must stop here (one SQLite database, one set of sidecars).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            window::show_main(app);
        }))
        .plugin(log_plugin)
        // Size, position and maximized state of the main window (not the splash, and not
        // "visible": a window hidden to the menu bar must not stay hidden next launch).
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&[window::SPLASH, window::CHOOSER])
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED
                        | tauri_plugin_window_state::StateFlags::FULLSCREEN,
                )
                .build(),
        )
        // The login item (macOS LaunchAgent); driven from Rust only (`prefs.rs`).
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![HIDDEN_ARG]),
        ))
        // Used from Rust only (`files::save_file`); no capability exposes it to JS.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // Reads its key and endpoint from `plugins.updater` in tauri.conf.json; no window is
        // granted its JS commands (`updater.rs` has our own, local mode only).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            get_status,
            show_logs,
            retry_start,
            files::save_file,
            prefs::get_desktop_prefs,
            prefs::set_desktop_prefs,
            // Splash: change what it is connected to.
            mode::open_chooser,
            mode::use_local_instead,
            // Chooser only.
            mode::get_chooser_state,
            mode::choose_mode,
            mode::cancel_chooser,
            server::test_server,
            // Main window (either mode).
            mode::open_mode_chooser,
            menu::view_action,
            // Main window, local mode only.
            updater::check_update,
            updater::install_update
        ])
        .on_menu_event(|app, event| menu::handle(app, event.id().as_ref()))
        .setup(|app| {
            let handle = app.handle().clone();
            let paths = config::Paths {
                data_dir: app.path().app_data_dir()?,
                log_dir: app.path().app_log_dir()?,
            };
            log::info!("TickerGlass {} starting", runtime::APP_VERSION);
            let hidden = std::env::args().any(|a| a == HIDDEN_ARG);
            let saved = AppConfig::load(&paths.config_file());
            app.manage(updater::UpdateState::default());
            app.manage(AppState::new(
                paths.log_dir.clone(),
                paths.config_file(),
                saved.prefs,
                hidden,
            ));
            if let Err(e) = menu::install(&handle) {
                log::warn!("cannot build the app menu: {e}");
            }
            let tray_ok = tray::create(&handle);
            // A hidden start without a menu-bar icon would leave no way to the window.
            let hidden = window::effective_hidden(hidden, tray_ok);
            if !hidden {
                handle
                    .state::<AppState>()
                    .start_hidden
                    .store(false, Ordering::SeqCst);
            }
            alerts_ws::spawn(handle.clone());
            if hidden {
                log::info!("launched at login: starting in the menu bar");
            } else if !needs_chooser(&paths) {
                // A first run shows the chooser instead (the boot thread opens it).
                window::show_splash(&handle)?;
            }
            // SIGTERM/SIGINT/SIGHUP: leave through the normal exit path so the sidecars stop.
            let for_signal = handle.clone();
            if let Err(e) = ctrlc::set_handler(move || for_signal.exit(0)) {
                log::warn!("cannot install the signal handler: {e}");
            }
            runtime::start(handle, paths);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the TickerGlass app");

    app.run(|handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            let state = handle.state::<AppState>();
            if state.exit_done.load(Ordering::SeqCst) {
                return; // our own `exit(0)` below: let it through
            }
            // Stopping the sidecars takes seconds: not on the main thread (the UI would freeze,
            // the OS may call it hung). Hold the exit, stop them on a thread, then exit.
            api.prevent_exit();
            if state.exit_started.swap(true, Ordering::SeqCst) {
                return; // already stopping; further requests just wait for it
            }
            let handle = handle.clone();
            let spawned = std::thread::Builder::new().name("shutdown".into()).spawn({
                let handle = handle.clone();
                move || {
                    runtime::shutdown(&handle);
                    handle
                        .state::<AppState>()
                        .exit_done
                        .store(true, Ordering::SeqCst);
                    handle.exit(0);
                }
            });
            if let Err(e) = spawned {
                log::error!("cannot start the shutdown thread: {e}; stopping inline");
                runtime::shutdown(&handle);
                state.exit_done.store(true, Ordering::SeqCst);
                handle.exit(0);
            }
        }
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } if label == window::MAIN => {
            let state = handle.state::<AppState>();
            let current = lock(&state.prefs).clone();
            let action = prefs::close_action(
                &current,
                state.tray_ok.load(Ordering::SeqCst),
                prefs::quitting(handle),
            );
            if action == CloseAction::HideToTray {
                api.prevent_close();
                hide_to_menu_bar(handle);
            }
        }
        // The first-run chooser closed without an answer: nothing to run, nothing to show.
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Destroyed,
            ..
        } if label == window::CHOOSER => {
            let state = handle.state::<AppState>();
            if lock(&state.active_mode).is_none() && !state.choice_made.load(Ordering::SeqCst) {
                log::info!("the first-run window was closed without a choice: quitting");
                menu::quit(handle);
            }
        }
        // Dock icon clicked while no window is showing.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => window::show_main(handle),
        // Safety net (e.g. an exit that bypassed the request): idempotent and quick when done.
        RunEvent::Exit => runtime::shutdown(handle),
        _ => {}
    });
}

/// The window was closed but the app keeps running (alerts keep evaluating): hide it, and tell
/// the user once where it went.
fn hide_to_menu_bar(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window(window::MAIN) {
        if w.is_fullscreen().unwrap_or(false) {
            // Hiding a full-screen window leaves an empty Space behind: leave full screen
            // first and hide once the transition is over (it is animated and asynchronous).
            let app = app.clone();
            let spawned = std::thread::Builder::new()
                .name("hide-fullscreen".into())
                .spawn(move || {
                    let Some(w) = app.get_webview_window(window::MAIN) else {
                        return;
                    };
                    if let Err(e) = w.set_fullscreen(false) {
                        log::warn!("cannot leave full screen: {e}");
                    }
                    let left = window::wait_for(
                        || !w.is_fullscreen().unwrap_or(false),
                        Duration::from_millis(100),
                        Duration::from_secs(3),
                    );
                    if !left {
                        log::warn!("full screen did not end in time; hiding anyway");
                    }
                    if let Err(e) = w.hide() {
                        log::warn!("cannot hide the main window: {e}");
                    }
                });
            if let Err(e) = spawned {
                log::warn!("cannot hide the full-screen window: {e}");
            }
        } else if let Err(e) = w.hide() {
            log::warn!("cannot hide the main window: {e}");
        }
    }
    log::info!("main window closed: still running in the menu bar");
    if prefs::hint_pending(app) && alerts_ws::notifications_allowed(app) {
        match app
            .notification()
            .builder()
            .title("TickerGlass")
            .body("TickerGlass is still running in the menu bar")
            .show()
        {
            // Only a hint that was really shown counts as shown.
            Ok(()) => prefs::mark_hint_shown(app),
            Err(e) => log::warn!("cannot show the menu-bar hint: {e}"),
        }
    }
}
