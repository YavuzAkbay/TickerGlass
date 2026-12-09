//! TickerGlass desktop shell: runs the bundled API and alerts service on the user's machine
//! and shows the web app in a native window.

mod backup;
mod config;
mod files;
mod logs;
mod orphans;
mod process;
mod runtime;
mod sidecar;
mod window;

use std::sync::atomic::Ordering;

use tauri::{Manager, RunEvent, State, WebviewWindow};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

use crate::runtime::{AppState, Status};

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

pub fn run() {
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
            window::focus_any(app);
        }))
        .plugin(log_plugin)
        // Used from Rust only (`files::save_file`); no capability exposes it to JS.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            get_status,
            show_logs,
            retry_start,
            files::save_file
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let paths = config::Paths {
                data_dir: app.path().app_data_dir()?,
                log_dir: app.path().app_log_dir()?,
            };
            log::info!("TickerGlass {} starting", runtime::APP_VERSION);
            app.manage(AppState::new(paths.log_dir.clone()));
            window::show_splash(&handle)?;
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
        // Safety net (e.g. an exit that bypassed the request): idempotent and quick when done.
        RunEvent::Exit => runtime::shutdown(handle),
        _ => {}
    });
}
