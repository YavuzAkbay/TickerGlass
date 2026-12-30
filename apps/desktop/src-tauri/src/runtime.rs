//! Boot and supervision at runtime: resolves paths, cleans up after a previous crash, backs up
//! the database when the version changed, starts the supervisor and turns its state changes into
//! window changes. Everything slow runs on background threads; the main thread stays free.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::alerts_ws::Target;
use crate::backup::{self, BackupOutcome};
use crate::config::{self, AppConfig, DesktopPrefs, Mode, Paths, PortPlan};
use crate::mode::{self, Startup};
use crate::orphans::{self, SysOps};
use crate::process::{Launch, ProcSpawner, SystemClock};
use crate::server::{self, Reply, ServerAddr};
use crate::sidecar::{Policy, State, Supervisor};
use crate::window::{self, MainWindow, NavScope};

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
    /// `local` | `remote`: what the splash offers after a failure differs.
    pub mode: &'static str,
    /// The server's host in remote mode (empty in local mode).
    pub host: String,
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
    /// The origin the main window may call commands from: the one the app is connected to now.
    pub ipc_origin: Mutex<Option<String>>,
    /// The mode that is running (or failed): none before the first choice.
    pub active_mode: Mutex<Option<Mode>>,
    /// A new mode was chosen: the boot thread stops what runs and starts it.
    pub reload_mode: AtomicBool,
    /// The chooser was answered (closing it afterwards is not "leave without choosing").
    pub choice_made: AtomicBool,
    /// Counts the choices of a mode. A start only writes the status and opens windows while its
    /// number is still the current one, so a start that was overtaken by a switch cannot undo
    /// what the switch showed (`set_status_gen` checks it under the status lock).
    pub generation: AtomicU64,
    /// Every origin the main window was granted commands for since launch. All but the one
    /// connected now are refused as navigation targets (`window::nav_decision`).
    pub granted_origins: Mutex<Vec<String>>,
    /// Hosts approved for the connected server (off-origin navigation); see `window`.
    pub approved_hosts: Mutex<Vec<String>>,
    /// A native "open this other site?" question is showing (one at a time).
    pub nav_prompt_open: AtomicBool,
    /// When a page last asked for the chooser (`mode::open_mode_chooser` is rate limited).
    pub last_chooser_request: Mutex<Option<Instant>>,
}

impl AppState {
    pub fn new(log_dir: PathBuf, config_file: PathBuf, prefs: DesktopPrefs, hidden: bool) -> Self {
        Self {
            status: Mutex::new(Status {
                phase: "starting",
                message: "Starting…".into(),
                mode: "local",
                host: String::new(),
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
            ipc_origin: Mutex::new(None),
            active_mode: Mutex::new(None),
            reload_mode: AtomicBool::new(false),
            choice_made: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            granted_origins: Mutex::new(Vec::new()),
            approved_hosts: Mutex::new(Vec::new()),
            nav_prompt_open: AtomicBool::new(false),
            last_chooser_request: Mutex::new(None),
        }
    }

    fn set_status(&self, phase: &'static str, message: &str) {
        let mut s = lock(&self.status);
        s.phase = phase;
        s.message = message.to_string();
    }

    /// `set_status` for the start numbered `gen`: false (nothing written) when a newer choice
    /// has been made since.
    fn set_status_gen(&self, gen: u64, phase: &'static str, message: &str) -> bool {
        let mut s = lock(&self.status);
        if self.generation.load(Ordering::SeqCst) != gen {
            return false;
        }
        s.phase = phase;
        s.message = message.to_string();
        true
    }

    /// Notes which mode runs (and the server's host in remote mode) for the splash; false when
    /// the start is no longer the current one.
    fn set_connection(&self, gen: u64, mode: Mode, host: &str) -> bool {
        let mut s = lock(&self.status);
        if self.generation.load(Ordering::SeqCst) != gen {
            return false;
        }
        *lock(&self.active_mode) = Some(mode);
        s.mode = mode.as_str();
        s.host = host.to_string();
        true
    }

    /// The start numbered `gen` should stop: quitting, a new choice or a retry was requested.
    fn should_abort(&self, gen: u64) -> bool {
        self.quitting.load(Ordering::SeqCst)
            || self.reload_mode.load(Ordering::SeqCst)
            || self.generation.load(Ordering::SeqCst) != gen
    }
}

/// A new mode was chosen: show that something is happening and wake the boot thread (which
/// stops the current mode and starts the new one).
pub fn begin_switch(app: &AppHandle, mode: Mode, host: Option<&str>) {
    let state = app.state::<AppState>();
    {
        let mut s = lock(&state.status);
        // Under the status lock, so a start that checks its number there never writes after it.
        state.generation.fetch_add(1, Ordering::SeqCst);
        s.phase = "starting";
        s.mode = mode.as_str();
        s.host = host.unwrap_or_default().to_string();
        s.message = switching_message(mode, host);
        s.port_fallback = false;
    }
    state.start_hidden.store(false, Ordering::SeqCst);
    state.reload_mode.store(true, Ordering::SeqCst);
}

fn switching_message(mode: Mode, host: Option<&str>) -> String {
    match (mode, host) {
        (Mode::Remote, Some(h)) => format!("Connecting to {h}…"),
        _ => "Starting…".to_string(),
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

/// Stops the local services for an update install WITHOUT quitting: the running start is
/// overtaken (the boot thread idles) and the services are gone. False when there were none
/// (remote mode, nothing started). `resume_services` starts them again.
pub fn pause_services(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let Some(sup) = lock(&state.supervisor).clone() else {
        return false;
    };
    {
        let mut s = lock(&state.status);
        // Under the status lock, like `begin_switch`: the old start never writes after this.
        state.generation.fetch_add(1, Ordering::SeqCst);
        s.phase = "starting";
        s.message = "Installing the update…".into();
    }
    lock(&sup).shutdown();
    *lock(&state.supervisor) = None;
    *lock(&state.alerts_target) = None;
    true
}

/// Starts the local mode again after `pause_services` (the update could not be installed).
pub fn resume_services(app: &AppHandle) {
    log::info!("starting the services again after a failed update");
    begin_switch(app, Mode::Local, None);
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
/// retry request (or a new choice of mode) and boots again.
pub fn start(app: AppHandle, paths: Paths) {
    let spawned = std::thread::Builder::new()
        .name("boot".into())
        .spawn(move || {
            let state = app.state::<AppState>();
            loop {
                let gen = state.generation.load(Ordering::SeqCst);
                if let Err(msg) = run_mode(&app, &paths, gen) {
                    log::error!("boot failed: {msg}");
                    if state.set_status_gen(gen, "failed", &msg) {
                        window::back_to_splash(&app);
                    } else {
                        log::info!("the failure belongs to a start that was already replaced");
                    }
                }
                // Here after a failure, a retry request, a new mode or quitting.
                loop {
                    if state.quitting.load(Ordering::SeqCst) {
                        return;
                    }
                    // One start answers both requests (it reads the saved choice fresh), so
                    // each one clears the other.
                    let retry = state.retry.swap(false, Ordering::SeqCst);
                    let reload = state.reload_mode.swap(false, Ordering::SeqCst);
                    if reload {
                        log::info!("switching mode");
                        break;
                    }
                    if retry {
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

/// Stops whatever the previous mode left running: the services (local) and the main window.
/// Fails when the old main window does not go away: opening the next one on top of it would
/// show the previous server (with no commands granted), so the caller stops and says so.
fn teardown(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let sup = lock(&state.supervisor).clone();
    if let Some(sup) = sup {
        lock(&sup).shutdown();
    }
    *lock(&state.supervisor) = None;
    *lock(&state.alerts_target) = None;
    if app.get_webview_window(window::MAIN).is_some() {
        // The app ends with its last window: keep the splash up while the main one goes.
        if let Err(e) = window::show_splash(app) {
            log::error!("cannot show the splash window: {e}");
        }
        window::destroy_main(app);
        if !window::wait_main_gone(app) {
            log::error!("the previous app window is still open after it was destroyed");
            if let Some(w) = app.get_webview_window(window::MAIN) {
                let _ = w.hide();
            }
            return Err(
                "The previous window could not be closed. Quit TickerGlass and open it again."
                    .into(),
            );
        }
    }
    Ok(())
}

/// Reads the saved mode and runs it (returns when it ends: failure, retry, a new mode, quit).
fn run_mode(app: &AppHandle, paths: &Paths, gen: u64) -> Result<(), String> {
    let state = app.state::<AppState>();
    config::ensure_private_dir(&paths.data_dir).map_err(|e| {
        format!(
            "Cannot create the data folder {}: {e}",
            paths.data_dir.display()
        )
    })?;
    teardown(app)?;
    if state.should_abort(gen) {
        return Ok(());
    }
    let cfg = AppConfig::load(&paths.config_file());
    let decided = mode::startup(&cfg, paths.db_file().exists());
    if mode::needs_migration_write(&cfg, &decided) {
        log::info!("an existing installation: using this computer (local mode)");
        if let Err(e) = AppConfig::update(&paths.config_file(), |c| c.mode = Some(Mode::Local)) {
            log::warn!("cannot save the app config: {e}");
        }
    }
    match decided {
        Startup::Local => boot(app, paths, gen),
        Startup::Remote(addr) => boot_remote(app, &addr, gen),
        Startup::Chooser => {
            log::info!("no mode chosen yet: showing the chooser");
            *lock(&state.active_mode) = None;
            window::show_chooser(app, true)
                .map_err(|e| format!("Cannot show the first-run window: {e}"))?;
            if let Some(splash) = app.get_webview_window(window::SPLASH) {
                if let Err(e) = splash.destroy() {
                    log::warn!("cannot close the splash window: {e}");
                }
            }
            #[cfg(debug_assertions)]
            debug_choose(app);
            Ok(())
        }
    }
}

/// Debug builds only: `TG_DEBUG_CHOOSE=local` or `remote:<address>` answers the chooser without
/// clicking (used to drive the first-run path in tests). Compiled out of release builds.
#[cfg(debug_assertions)]
fn debug_choose(app: &AppHandle) {
    let Ok(v) = std::env::var("TG_DEBUG_CHOOSE") else {
        return;
    };
    let result = match v.split_once(':') {
        None if v == "local" => mode::apply_choice(app, Mode::Local, None),
        Some(("remote", url)) => mode::apply_choice(app, Mode::Remote, Some(url)),
        _ => Err(format!("TG_DEBUG_CHOOSE: unknown value {v:?}")),
    };
    log::info!("TG_DEBUG_CHOOSE answered the chooser: {result:?}");
}

/// Runs the server check on its own thread and waits for it in small steps, so a new choice (or
/// quitting) is not held up by an unanswered server. None: the start was overtaken.
fn probe_cancelable(
    state: &AppState,
    gen: u64,
    addr: &ServerAddr,
) -> Option<Result<server::Probed, String>> {
    let (tx, rx) = std::sync::mpsc::channel();
    let target = addr.clone();
    let spawned = std::thread::Builder::new()
        .name("probe".into())
        .spawn(move || {
            // The receiver is gone when the start was overtaken: nothing to report.
            let _ = tx.send(server::probe(&target).map_err(|f| f.message));
        });
    if let Err(e) = spawned {
        return Some(Err(format!("Cannot check the server: {e}")));
    }
    loop {
        match rx.recv_timeout(TICK) {
            Ok(result) => return Some(result),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if state.should_abort(gen) {
                    return None;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                return Some(Err("The server check stopped unexpectedly.".into()));
            }
        }
    }
}

/// Remote mode: no services. Checks the server, then shows it in the main window.
fn boot_remote(app: &AppHandle, addr: &ServerAddr, gen: u64) -> Result<(), String> {
    let state = app.state::<AppState>();
    if !state.set_connection(gen, Mode::Remote, &addr.host) {
        return Ok(());
    }
    state.set_status_gen(
        gen,
        "starting",
        &switching_message(Mode::Remote, Some(&addr.host)),
    );
    crate::menu::sync_mode(app, Mode::Remote);
    crate::tray::sync_mode(app, Mode::Remote);
    log::info!("remote mode: connecting to {}", addr.host);
    let Some(probed) = probe_cancelable(&state, gen, addr) else {
        log::info!("the server check was stopped: another choice was made");
        return Ok(());
    };
    let probed = probed?;
    match probed.reply {
        Reply::Verified { version } => {
            log::info!(
                "{} ({}): TickerGlass {version}",
                addr.host,
                probed.peer.map(|p| p.to_string()).unwrap_or_default()
            );
            if let Some(w) = server::version_warning(APP_VERSION, &version) {
                log::warn!("{w}");
            }
        }
        Reply::Unverified { reason } => log::warn!("{}: {reason} (opening anyway)", addr.host),
    }
    if state.should_abort(gen) {
        return Ok(());
    }
    // No alert listener target in remote mode (`alerts_target` stays empty): the Rust listener
    // authenticates with the local token and cannot sign in to a remote server; the web app
    // sends its own native notifications there (only while its window is open).
    let scope = NavScope::Remote {
        server: addr.url.clone(),
    };
    window::open_main(app, addr.url.clone(), scope)
        .map_err(|e| format!("The app window could not be opened: {e}"))?;
    state.set_status_gen(gen, "ready", "Ready");
    while !state.should_abort(gen) {
        std::thread::sleep(TICK);
    }
    Ok(())
}

fn boot(app: &AppHandle, paths: &Paths, gen: u64) -> Result<(), String> {
    let state = app.state::<AppState>();
    if !state.set_connection(gen, Mode::Local, "") {
        return Ok(());
    }
    crate::menu::sync_mode(app, Mode::Local);
    crate::tray::sync_mode(app, Mode::Local);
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
    state.set_status_gen(gen, "starting", starting_msg);
    if state.should_abort(gen) {
        return Ok(());
    }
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

    if state.should_abort(gen) {
        return Ok(());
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
    if state.should_abort(gen) {
        return Ok(());
    }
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
        db_url: sqlite_url(&db),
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
    if state.should_abort(gen) {
        lock(&sup).shutdown();
        return Ok(());
    }
    let mut ctx = Ctx {
        gen,
        token: desktop_token,
        cfg,
        paths,
        main_port: None,
        starting_msg,
        wanted_port,
    };
    handle_changes(app, &sup, first, &mut ctx);

    // 4. supervise
    while !state.quitting.load(Ordering::SeqCst) {
        std::thread::sleep(TICK);
        if state.retry.load(Ordering::SeqCst) || state.should_abort(gen) {
            // A retry is only reachable from a failure; a new mode from the chooser. Either way:
            // clean up and let the caller start again (`teardown` also closes the window).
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
    /// The start this belongs to (`AppState::generation`).
    gen: u64,
    token: String,
    cfg: AppConfig,
    paths: &'a Paths,
    /// The port the main window was opened on; none while there is no main window.
    main_port: Option<u16>,
    starting_msg: &'static str,
    wanted_port: u16,
}

fn handle_changes(app: &AppHandle, sup: &Arc<Mutex<Sup>>, changes: Vec<State>, ctx: &mut Ctx) {
    let state = app.state::<AppState>();
    for change in changes {
        // A newer choice owns the status and the windows now.
        if state.generation.load(Ordering::SeqCst) != ctx.gen {
            return;
        }
        match change {
            State::Starting | State::WaitingReady => {
                *lock(&state.alerts_target) = None;
                state.set_status_gen(ctx.gen, "starting", ctx.starting_msg);
            }
            State::Restarting(n) => {
                *lock(&state.alerts_target) = None;
                log::warn!("the background service restarted ({n})");
                state.set_status_gen(ctx.gen, "restarting", "Restarting the background service…");
            }
            State::Failed(msg) => {
                *lock(&state.alerts_target) = None;
                log::error!("the background service failed: {msg}");
                if !state.set_status_gen(ctx.gen, "failed", &msg) {
                    return;
                }
                // Also after a hidden login start: nothing else would show the error.
                ctx.main_port = None;
                window::back_to_splash(app);
            }
            State::Ready => {
                let Some(port) = lock(sup).api_port() else {
                    continue;
                };
                if !state.set_status_gen(ctx.gen, "ready", "Ready") {
                    return;
                }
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
                let step = window::main_window_step(ctx.main_port, port);
                if step == MainWindow::Reopen {
                    log::warn!("the service moved to port {port}: reopening the app window");
                    ctx.main_port = None;
                    window::drop_main_for_reopen(app);
                }
                if step != MainWindow::Keep {
                    match window::boot_url(port, &ctx.token)
                        .map_err(|e| e.to_string())
                        .and_then(|url| {
                            window::open_main(app, url, NavScope::Local { port })
                                .map_err(|e| e.to_string())
                        }) {
                        Ok(()) => ctx.main_port = Some(port),
                        Err(e) => {
                            log::error!("cannot open the main window: {e}");
                            if state.set_status_gen(
                                ctx.gen,
                                "failed",
                                "The app window could not be opened",
                            ) {
                                window::back_to_splash(app);
                            }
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
    let mut resource_dir_err: Option<String> = None;
    match app.path().resource_dir() {
        Ok(dir) => candidates.push(dir),
        Err(e) => {
            // Tauri refuses a start path that goes through a symlink (macOS) and then cannot
            // locate the resources; say so instead of blaming a broken build.
            log::error!(
                "resource_dir() failed: {e}; current_exe = {:?}",
                std::env::current_exe()
            );
            resource_dir_err = Some(e.to_string());
        }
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
    Err(missing_service_message(resource_dir_err.is_some()))
}

/// The splash error when no bundled service was found. A failed `resource_dir()` means the app
/// was started from a path Tauri does not trust (typically one reached through a symlink or
/// alias), not that the build is incomplete.
fn missing_service_message(resource_dir_failed: bool) -> String {
    if resource_dir_failed && cfg!(target_os = "macos") {
        "TickerGlass can't run from this location. Move TickerGlass.app into the Applications folder and open it from there (it can't be started from a folder reached through a link or alias).".into()
    } else if resource_dir_failed {
        "TickerGlass can't find its installed files. Reinstall it from the latest release.".into()
    } else {
        "The app is incomplete: the bundled background service is missing. Run `pnpm --filter @tickerglass/desktop sidecars`.".into()
    }
}

/// The SQLAlchemy URL of an absolute database path: `sqlite:////Users/x/tg.db` on Unix,
/// `sqlite:///C:/Users/x/tg.db` on Windows (forward slashes, no `\\?\` verbatim prefix).
fn sqlite_url(db: &Path) -> String {
    let text = db.display().to_string();
    if cfg!(windows) {
        let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
        format!("sqlite:///{}", text.replace('\\', "/"))
    } else {
        format!("sqlite:///{text}")
    }
}

#[cfg(test)]
mod sqlite_url_tests {
    use super::sqlite_url;
    use std::path::Path;

    #[cfg(unix)]
    #[test]
    fn unix_paths_get_four_slashes() {
        assert_eq!(
            sqlite_url(Path::new("/Users/me/data/tickerglass.db")),
            "sqlite:////Users/me/data/tickerglass.db"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_paths_use_forward_slashes_and_drop_the_verbatim_prefix() {
        assert_eq!(
            sqlite_url(Path::new(r"C:\Users\me\AppData\Roaming\tg\tickerglass.db")),
            "sqlite:///C:/Users/me/AppData/Roaming/tg/tickerglass.db"
        );
        assert_eq!(
            sqlite_url(Path::new(r"\\?\D:\tg\tickerglass.db")),
            "sqlite:///D:/tg/tickerglass.db"
        );
    }
}

#[cfg(test)]
mod location_tests {
    use super::missing_service_message;

    #[cfg(target_os = "macos")]
    #[test]
    fn resource_dir_failure_points_at_the_location() {
        let m = missing_service_message(true);
        assert!(m.contains("Applications folder") && m.contains("link or alias"));
    }

    #[test]
    fn otherwise_reports_an_incomplete_app() {
        assert!(missing_service_message(false).contains("incomplete"));
    }
}
