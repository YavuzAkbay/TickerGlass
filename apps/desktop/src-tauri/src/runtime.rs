//! Boot and supervision at runtime: resolves paths, cleans up after a previous crash, backs up
//! the database when the version changed, starts the supervisor and turns its state changes into
//! window changes. Everything slow runs on background threads; the main thread stays free.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::alerts_ws::Target;
use crate::backup::{self, BackupOutcome};
use crate::config::{self, AppConfig, DesktopPrefs, Paths, PortPlan};
use crate::orphans::{self, SysOps};
use crate::process::{Launch, ProcSpawner, SystemClock};
use crate::sidecar::{Policy, State, Supervisor};
use crate::window;

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const TICK: Duration = Duration::from_millis(200);

type Sup = Supervisor<ProcSpawner, SystemClock>;

/// What the splash shows (polled through the `get_status` command).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// `starting` | `ready` | `restarting` | `failed`
    pub phase: &'static str,
    pub message: String,
    pub log_dir: String,
    /// True when the preferred port was busy and another one is used (the origin changed).
    pub port_fallback: bool,
}

pub struct AppState {
    pub status: Mutex<Status>,
    pub supervisor: Mutex<Option<Arc<Mutex<Sup>>>>,
    pub quitting: AtomicBool,
    /// The user asked to try again after a failure (consumed by the boot thread).
    pub retry: AtomicBool,
    /// Exit handling: the (slow) shutdown has been started / has finished.
    pub exit_started: AtomicBool,
    pub exit_done: AtomicBool,
    pub log_dir: PathBuf,
    /// `desktop.json`.
    pub config_file: PathBuf,
    pub prefs: Mutex<DesktopPrefs>,
    /// The menu-bar icon exists (closing the window may then hide it instead of quitting).
    pub tray_ok: AtomicBool,
    /// The user chose Quit (menu, tray): closing windows from here on is not "to the menu bar".
    pub quit_requested: AtomicBool,
    /// Launched at login: no splash, the main window stays hidden until asked for.
    pub start_hidden: AtomicBool,
    /// Where the alert listener connects (the API's port and the session token), when ready.
    pub alerts_target: Mutex<Option<Target>>,
    /// Page zoom of the main window (View menu).
    pub zoom: Mutex<f64>,
}

impl AppState {
    pub fn new(log_dir: PathBuf, config_file: PathBuf, prefs: DesktopPrefs, hidden: bool) -> Self {
        Self {
            status: Mutex::new(Status {
                phase: "starting",
                message: "Starting…".into(),
                log_dir: log_dir.display().to_string(),
                port_fallback: false,
            }),
            supervisor: Mutex::new(None),
            quitting: AtomicBool::new(false),
            retry: AtomicBool::new(false),
            exit_started: AtomicBool::new(false),
            exit_done: AtomicBool::new(false),
            log_dir,
            config_file,
            prefs: Mutex::new(prefs),
            tray_ok: AtomicBool::new(false),
            quit_requested: AtomicBool::new(false),
            start_hidden: AtomicBool::new(hidden),
            alerts_target: Mutex::new(None),
            zoom: Mutex::new(1.0),
        }
    }

    fn set_status(&self, phase: &'static str, message: &str) {
        let mut s = lock(&self.status);
        s.phase = phase;
        s.message = message.to_string();
    }
}

pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Stops the sidecars (alerts first). Safe to call more than once and from any thread.
pub fn shutdown(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.quitting.store(true, Ordering::SeqCst);
    let sup = lock(&state.supervisor).clone();
    if let Some(sup) = sup {
        lock(&sup).shutdown();
    }
}

/// "Try again" on the splash: only meaningful after a failure.
pub fn request_retry(state: &AppState) -> bool {
    let mut s = lock(&state.status);
    if s.phase != "failed" {
        return false;
    }
    s.phase = "starting";
    s.message = "Starting…".into();
    s.port_fallback = false;
    state.retry.store(true, Ordering::SeqCst);
    true
}

/// Starts the boot sequence on a background thread. After a failure the thread waits for a
/// retry request and boots again.
pub fn start(app: AppHandle, paths: Paths) {
    let spawned = std::thread::Builder::new()
        .name("boot".into())
        .spawn(move || {
            let state = app.state::<AppState>();
            loop {
                if let Err(msg) = boot(&app, &paths) {
                    log::error!("boot failed: {msg}");
                    state.set_status("failed", &msg);
                    window::back_to_splash(&app);
                }
                // Here after a failure, a retry request or quitting.
                loop {
                    if state.quitting.load(Ordering::SeqCst) {
                        return;
                    }
                    if state.retry.swap(false, Ordering::SeqCst) {
                        log::info!("starting again at the user's request");
                        state.set_status("starting", "Starting…");
                        break;
                    }
                    std::thread::sleep(TICK);
                }
            }
        });
    if let Err(e) = spawned {
        log::error!("cannot start the boot thread: {e}");
    }
}

fn boot(app: &AppHandle, paths: &Paths) -> Result<(), String> {
    let state = app.state::<AppState>();
    config::ensure_private_dir(&paths.data_dir).map_err(|e| {
        format!(
            "Cannot create the data folder {}: {e}",
            paths.data_dir.display()
        )
    })?;
    let res = resolve_resources(app)?;
    let cfg = AppConfig::load(&paths.config_file());

    // 1. sidecars left over from a previous run that died without cleaning up
    let expected = [
        ("api", res.api_exe.clone()),
        ("alerts", res.node_exe.clone()),
    ];
    for r in orphans::cleanup_stale(&paths.run_dir(), &expected, &SysOps, std::process::id()) {
        log::info!("stale {} (pid {}): {:?}", r.name, r.pid, r.decision);
    }

    // 2. the API migrates the database at startup and there is no downgrade: copy it first, and
    //    do not start (so nothing migrates) when the copy cannot be made.
    let db = paths.db_file();
    let db_exists = db.exists();
    let version_changed = cfg.last_version.as_deref() != Some(APP_VERSION);
    let updating = db_exists && version_changed;
    let starting_msg = if updating {
        "Updating your data…"
    } else {
        "Starting…"
    };
    state.set_status("starting", starting_msg);
    if backup::needs_backup(cfg.last_version.as_deref(), APP_VERSION, db_exists) {
        match backup::backup_database(
            &db,
            &paths.backups_dir(),
            cfg.last_version.as_deref(),
            APP_VERSION,
        ) {
            Ok(BackupOutcome::Created(p)) => {
                log::info!("backed up the database before the update: {}", p.display());
            }
            Ok(BackupOutcome::AlreadyExists(p)) => {
                log::info!("the pre-update backup already exists: {}", p.display());
            }
            Err(e) => {
                log::error!("{e}");
                return Err(BACKUP_FAILED.into());
            }
        }
    }

    // 3. port and secrets
    let wanted_port = config::wanted_port(cfg.preferred_port);
    let plan = config::plan_port(cfg.preferred_port, config::port_is_free);
    let requested = match plan {
        PortPlan::Fixed(p) => p,
        PortPlan::Fallback { wanted } => {
            log::warn!("port {wanted} is busy: using a free port this time (the app's saved layouts follow the port)");
            flag_port_fallback(app, wanted);
            0
        }
    };
    let desktop_token =
        config::random_hex(32).map_err(|e| format!("Cannot create a session token: {e}"))?;
    let alerts_token = config::load_or_create_alerts_token(&paths.alerts_token_file())
        .map_err(|e| format!("Cannot create the alerts token: {e}"))?;

    let launch = Launch {
        api_exe: res.api_exe,
        node_exe: res.node_exe,
        alerts_dir: res.alerts_dir,
        web_dist: res.web_dist,
        data_dir: paths.data_dir.clone(),
        run_dir: paths.run_dir(),
        log_dir: paths.log_dir.clone(),
        // TODO(windows): `sqlite:///C:\\...` needs forward slashes and a different slash count.
        db_url: format!("sqlite:///{}", db.display()),
        desktop_token: desktop_token.clone(),
        alerts_token,
    };
    let mut sup = Supervisor::new(
        ProcSpawner::new(launch),
        SystemClock::new(),
        // A first launch or a new version migrates the database and has the OS scan the new
        // bundle: allow more silence before giving up.
        Policy::for_boot(!db_exists || version_changed),
        requested,
    );
    let first = sup.start();
    let sup = Arc::new(Mutex::new(sup));
    *lock(&state.supervisor) = Some(sup.clone());
    if state.quitting.load(Ordering::SeqCst) {
        lock(&sup).shutdown();
        return Ok(());
    }
    let mut ctx = Ctx {
        token: desktop_token,
        cfg,
        paths,
        main_opened: false,
        starting_msg,
        wanted_port,
    };
    handle_changes(app, &sup, first, &mut ctx);

    // 4. supervise
    while !state.quitting.load(Ordering::SeqCst) {
        std::thread::sleep(TICK);
        if state.retry.load(Ordering::SeqCst) {
            // Only reachable from a failure: clean up and let the caller boot again.
            lock(&sup).shutdown();
            break;
        }
        let changes = lock(&sup).tick();
        handle_changes(app, &sup, changes, &mut ctx);
    }
    Ok(())
}

const BACKUP_FAILED: &str = "Couldn't back up your data before updating, so nothing was changed. Free up some disk space and try again; \"Show logs\" has the details.";

/// The preferred port is not what is served on this launch (the splash and an event say so;
/// nothing is persisted: the next launch tries the preferred port again).
fn flag_port_fallback(app: &AppHandle, wanted: u16) {
    let state = app.state::<AppState>();
    let mut s = lock(&state.status);
    if !s.port_fallback {
        s.port_fallback = true;
        drop(s);
        let _ = app.emit("port-fallback", wanted);
    }
}

/// What `handle_changes` needs besides the app and supervisor.
struct Ctx<'a> {
    token: String,
    cfg: AppConfig,
    paths: &'a Paths,
    main_opened: bool,
    starting_msg: &'static str,
    wanted_port: u16,
}

fn handle_changes(app: &AppHandle, sup: &Arc<Mutex<Sup>>, changes: Vec<State>, ctx: &mut Ctx) {
    let state = app.state::<AppState>();
    for change in changes {
        match change {
            State::Starting | State::WaitingReady => {
                *lock(&state.alerts_target) = None;
                state.set_status("starting", ctx.starting_msg);
            }
            State::Restarting(n) => {
                *lock(&state.alerts_target) = None;
                log::warn!("the background service restarted ({n})");
                state.set_status("restarting", "Restarting the background service…");
            }
            State::Failed(msg) => {
                *lock(&state.alerts_target) = None;
                log::error!("the background service failed: {msg}");
                state.set_status("failed", &msg);
                // Also after a hidden login start: nothing else would show the error.
                ctx.main_opened = false;
                window::back_to_splash(app);
            }
            State::Ready => {
                let Some(port) = lock(sup).api_port() else {
                    continue;
                };
                state.set_status("ready", "Ready");
                if port != ctx.wanted_port {
                    log::warn!("serving on port {port} instead of {}", ctx.wanted_port);
                    flag_port_fallback(app, ctx.wanted_port);
                }
                // Only the version is remembered: the port of a fallback launch is transient.
                if ctx.cfg.last_version.as_deref() != Some(APP_VERSION) {
                    ctx.cfg.last_version = Some(APP_VERSION.to_string());
                    // Re-read the file: the preferences may have changed since boot.
                    if let Err(e) = AppConfig::update(&ctx.paths.config_file(), |c| {
                        c.last_version = Some(APP_VERSION.to_string());
                    }) {
                        log::warn!("cannot save the app config: {e}");
                    }
                }
                *lock(&state.alerts_target) = Some(Target {
                    port,
                    token: ctx.token.clone(),
                });
                if !ctx.main_opened {
                    match window::boot_url(port, &ctx.token)
                        .map_err(|e| e.to_string())
                        .and_then(|url| window::open_main(app, url).map_err(|e| e.to_string()))
                    {
                        Ok(()) => ctx.main_opened = true,
                        Err(e) => {
                            log::error!("cannot open the main window: {e}");
                            state.set_status("failed", "The app window could not be opened");
                            window::back_to_splash(app);
                        }
                    }
                }
                let _ = app.emit("sidecar-ready", port);
            }
        }
    }
}

struct Resources {
    api_exe: PathBuf,
    node_exe: PathBuf,
    alerts_dir: PathBuf,
    web_dist: PathBuf,
}

/// The bundled sidecars: in debug builds `TG_RESOURCE_DIR` (override), then the app's resource
/// directory, then the build output in the source tree. A release build never looks anywhere
/// else, so an environment variable cannot make it run other executables.
fn resolve_resources(app: &AppHandle) -> Result<Resources, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if cfg!(debug_assertions) {
        if let Some(dir) = std::env::var_os("TG_RESOURCE_DIR") {
            candidates.push(PathBuf::from(dir));
        }
    }
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir);
    }
    if cfg!(debug_assertions) {
        candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"));
    }
    let exe = if cfg!(windows) { "tgapi.exe" } else { "tgapi" };
    for root in candidates {
        let api_exe = root.join("api").join("tgapi").join(exe);
        if api_exe.is_file() {
            let node = if cfg!(windows) { "node.exe" } else { "node" };
            let res = Resources {
                api_exe,
                node_exe: root.join("alerts").join(node),
                alerts_dir: root.join("alerts"),
                web_dist: root.join("web"),
            };
            for (what, p) in [
                ("alerts runtime", &res.node_exe),
                ("web app", &res.web_dist.join("index.html")),
            ] {
                if !p.exists() {
                    return Err(format!(
                        "The app is incomplete: the {what} is missing ({})",
                        p.display()
                    ));
                }
            }
            return Ok(res);
        }
    }
    Err("The app is incomplete: the bundled background service is missing. Run `pnpm --filter @tickerglass/desktop sidecars`.".into())
}
