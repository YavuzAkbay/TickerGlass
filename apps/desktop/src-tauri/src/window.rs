//! Windows: the offline splash (shown first and whenever the background service is not
//! available), the first-run/switch chooser, and the main window that shows the app (served by
//! the local API, or by the user's own server in remote mode).

use std::ffi::OsStr;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use std::sync::atomic::Ordering;
use std::sync::Mutex;

use tauri::ipc::CapabilityBuilder;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::config::{AppConfig, Mode};
use crate::runtime::{lock, AppState};

pub const SPLASH: &str = "splash";
pub const CHOOSER: &str = "chooser";
pub const MAIN: &str = "main";

/// Whether the app was started hidden (a login launch): no splash, the main window stays hidden.
pub fn hidden_start(app: &AppHandle) -> bool {
    app.state::<AppState>().start_hidden.load(Ordering::SeqCst)
}

/// A login start stays hidden only when there is a menu-bar icon to bring the window back.
pub fn effective_hidden(requested: bool, tray_ok: bool) -> bool {
    requested && tray_ok
}

/// What "bring the app forward" shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Front {
    /// The chooser is waiting for an answer: it comes before everything else.
    Chooser,
    Main,
    Splash,
    /// No window exists yet (a click during a hidden boot): show the splash.
    NewSplash,
}

pub fn front_choice(has_chooser: bool, has_main: bool, has_splash: bool) -> Front {
    if has_chooser {
        Front::Chooser
    } else if has_main {
        Front::Main
    } else if has_splash {
        Front::Splash
    } else {
        Front::NewSplash
    }
}

/// Polls `done` every `step` until it is true or `timeout` passes; true when it became true.
pub fn wait_for(mut done: impl FnMut() -> bool, step: Duration, timeout: Duration) -> bool {
    let end = std::time::Instant::now() + timeout;
    loop {
        if done() {
            return true;
        }
        if std::time::Instant::now() >= end {
            return false;
        }
        std::thread::sleep(step);
    }
}

/// Held while a splash or chooser window is built, so two threads cannot both find it missing
/// and build it. A build off the main thread waits for the main thread, so the main thread must
/// never wait for this: handlers running there go through [`off_main_thread`].
static BUILDING: Mutex<()> = Mutex::new(());

/// The existing window, or `None` after building it. Looking again and building happen under
/// `gate`.
fn find_or_build<W, E>(
    gate: &Mutex<()>,
    find: impl Fn() -> Option<W>,
    build: impl FnOnce() -> Result<(), E>,
) -> Result<Option<W>, E> {
    if let Some(found) = find() {
        return Ok(Some(found));
    }
    let _building = lock(gate);
    match find() {
        Some(found) => Ok(Some(found)),
        None => build().map(|()| None),
    }
}

/// Runs `work` on a thread of its own. For menu, tray, second-launch and Dock handlers: they run
/// on the main thread, where building a window deadlocks on Windows.
pub fn off_main_thread(app: &AppHandle, name: &str, work: impl FnOnce(AppHandle) + Send + 'static) {
    let handle = app.clone();
    let spawned = std::thread::Builder::new()
        .name(name.into())
        .spawn(move || work(handle));
    if let Err(e) = spawned {
        log::error!("cannot start the {name} thread: {e}");
    }
}

fn splash_builder(app: &AppHandle) -> WebviewWindowBuilder<'_, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, SPLASH, WebviewUrl::App("splash/index.html".into()))
        .title("TickerGlass")
        .inner_size(440.0, 400.0)
        .resizable(false)
        .maximizable(false)
        .center()
}

/// Creates the splash window (or shows the existing one). Not for main-thread handlers.
pub fn show_splash(app: &AppHandle) -> tauri::Result<()> {
    let existing = find_or_build(
        &BUILDING,
        || app.get_webview_window(SPLASH),
        || splash_builder(app).build().map(drop),
    )?;
    if let Some(w) = existing {
        w.show()?;
        w.set_focus()?;
    }
    Ok(())
}

/// The splash that keeps the app running while the main window is replaced (the app ends with
/// its last window). `visible` false creates it unseen; an existing one is left as it is.
pub fn stand_in_splash(app: &AppHandle, visible: bool) -> tauri::Result<()> {
    find_or_build(
        &BUILDING,
        || app.get_webview_window(SPLASH),
        || {
            splash_builder(app)
                .visible(visible)
                .focused(visible)
                .build()
                .map(drop)
        },
    )
    .map(drop)
}

/// Creates the chooser window (or shows the existing one). The page is bundled and offline; its
/// commands answer it only (`mode.rs`). `focus` false (a request from the page while the app is
/// in the background) shows it without taking the keyboard focus. Not for main-thread handlers.
pub fn show_chooser(app: &AppHandle, focus: bool) -> tauri::Result<()> {
    let existing = find_or_build(
        &BUILDING,
        || app.get_webview_window(CHOOSER),
        || build_chooser(app, focus),
    )?;
    if let Some(w) = existing {
        w.show()?;
        if focus {
            w.set_focus()?;
        }
    }
    Ok(())
}

fn build_chooser(app: &AppHandle, focus: bool) -> tauri::Result<()> {
    app.state::<AppState>()
        .start_hidden
        .store(false, Ordering::SeqCst);
    app.state::<AppState>()
        .choice_made
        .store(false, Ordering::SeqCst);
    WebviewWindowBuilder::new(app, CHOOSER, WebviewUrl::App("chooser/index.html".into()))
        .title("TickerGlass")
        .inner_size(520.0, 640.0)
        .resizable(false)
        .maximizable(false)
        .center()
        .focused(focus)
        .build()?;
    Ok(())
}

/// The URL that sets the per-launch cookie and redirects to the app. It carries the token: it
/// is handed to the webview and never logged.
pub fn boot_url(port: u16, token: &str) -> Result<Url, String> {
    Url::parse(&format!("http://127.0.0.1:{port}/__desktop_boot?t={token}"))
        .map_err(|e| e.to_string())
}

/// What the main window may navigate to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Nav {
    /// Stays in the app window.
    Allow,
    /// A web or mail link: hand it to the system browser and cancel the navigation.
    External,
    /// Remote mode, a secure page on another site than the server that was not approved yet:
    /// cancel, ask the user natively, and go there only if they agree.
    Ask { host: String },
    /// Anything else (`file:`, `javascript:`, custom schemes ...): cancel.
    Block,
}

/// What `nav_decision` needs to know besides the address.
#[derive(Debug, Clone, Copy, Default)]
pub struct NavCtx<'a> {
    /// Every origin the window was ever granted commands for.
    pub granted: &'a [String],
    /// Hosts the user approved for the connected server.
    pub approved: &'a [String],
}

/// Which pages the main window belongs to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NavScope {
    /// The bundled app on `http://127.0.0.1:<port>`.
    Local { port: u16 },
    /// The user's own server (`https://host[:port]`, or plain http on their network).
    Remote { server: Url },
}

impl NavScope {
    pub fn mode(&self) -> Mode {
        match self {
            NavScope::Local { .. } => Mode::Local,
            NavScope::Remote { .. } => Mode::Remote,
        }
    }

    /// The origin the IPC capability is pinned to.
    pub fn origin(&self) -> String {
        match self {
            NavScope::Local { port } => format!("http://127.0.0.1:{port}"),
            NavScope::Remote { server } => server.origin().ascii_serialization(),
        }
    }
}

/// Web and mail links leave the shell; every other scheme is refused.
pub fn external_decision(url: &Url) -> Nav {
    match url.scheme() {
        "http" | "https" | "mailto" => Nav::External,
        _ => Nav::Block,
    }
}

/// The navigation policy of the main window.
///
/// Never: an origin that was granted commands earlier in this run but is not the connected one
/// (a stale grant: the page there could call the commands as if it were the server).
///
/// Local: only the local API's own origin; every other link opens in the user's browser.
///
/// Remote: the server's own host, plus `https` pages on other hosts that the user approved. The
/// server may sign users in through an identity provider (OIDC single sign-on, or reverse-proxy
/// authentication such as Authelia or Authentik) that redirects the window away and back, and a
/// redirect cannot be told from a click at this point; the first time the window is sent to
/// another `https` host the user is asked (the page cannot answer for them), and an approval is
/// remembered for that server. Declined, nothing happens. Besides that: (1) the web app opens
/// every outside link in a new window (`target=_blank`), which always goes to the system browser,
/// (2) the IPC capability is pinned to the server's origin, so a page on another origin cannot
/// call any command, and (3) "Back to TickerGlass" (View menu, tray) returns to the server.
/// Plain `http` off the server's host is allowed only when the server itself is on plain http
/// and the target is also on this computer or the private network (a home-lab sign-in portal);
/// otherwise it opens in the browser, so an encrypted server cannot send the window to a
/// cleartext page.
pub fn nav_decision(url: &Url, scope: &NavScope, ctx: &NavCtx) -> Nav {
    if matches!(url.scheme(), "http" | "https") {
        let target = origin_of(url);
        if target != scope.origin() && ctx.granted.contains(&target) {
            return Nav::Block;
        }
    }
    match scope {
        NavScope::Local { port } => match url.scheme() {
            "http"
                if url.host_str() == Some("127.0.0.1")
                    && url.port_or_known_default() == Some(*port) =>
            {
                Nav::Allow
            }
            _ => external_decision(url),
        },
        NavScope::Remote { server } => match url.scheme() {
            "https" => match url.host_str() {
                Some(host) if Some(host) == server.host_str() => Nav::Allow,
                Some(host) if ctx.approved.iter().any(|a| a == host) => Nav::Allow,
                Some(host) => Nav::Ask {
                    host: host.to_string(),
                },
                None => Nav::External,
            },
            "http" => {
                let same_origin = url.origin() == server.origin();
                let lan_portal = server.scheme() == "http" && crate::server::url_is_local(url);
                if same_origin || lan_portal {
                    Nav::Allow
                } else {
                    Nav::External
                }
            }
            _ => external_decision(url),
        },
    }
}

/// The window title: plain, or naming the site while the window shows another one than the
/// server (so a page that is not the user's server is never mistaken for it).
pub fn window_title(server: &Url, current: &Url) -> String {
    match current.host_str() {
        Some(host) if Some(host) != server.host_str() && current.scheme() != "about" => {
            format!("TickerGlass — {host}")
        }
        _ => "TickerGlass".to_string(),
    }
}

/// The question shown before the window goes to another site.
pub fn off_origin_message(server_host: &str, target_host: &str) -> String {
    let shown = match idna::domain_to_unicode(target_host) {
        (unicode, Ok(())) if unicode != target_host => {
            format!("{unicode} (written as {target_host})")
        }
        _ => target_host.to_string(),
    };
    format!(
        "Your server ({server_host}) is sending this window to another website:\n\n{shown}\n\nThis is normal when you sign in through a single sign-on provider. If you did not expect it, choose Cancel: fake sites are used to steal passwords."
    )
}

/// Adds `host` to the hosts approved for `origin` (once).
pub fn approve_host(cfg: &mut AppConfig, origin: &str, host: &str) {
    let hosts = cfg.approved_hosts.entry(origin.to_string()).or_default();
    if !hosts.iter().any(|h| h == host) {
        hosts.push(host.to_string());
    }
}

/// Defines `window.__TICKERGLASS_DESKTOP__` (frozen, no secrets) so the web app can tell it runs
/// in the desktop shell without needing IPC.
pub fn desktop_marker_script(mode: Mode) -> String {
    let info = serde_json::json!({
        "version": crate::runtime::APP_VERSION,
        "platform": std::env::consts::OS,
        "mode": mode.as_str(),
    });
    format!(
        "Object.defineProperty(window,'__TICKERGLASS_DESKTOP__',{{value:Object.freeze({info}),enumerable:true}});"
    )
}

/// The commands and plugins the main window's page may use, for either mode: native
/// notifications, the save-file command (always behind a native dialog and an extension
/// allowlist), the two desktop-preference commands (start at login asks natively), the request
/// to show the chooser (the user still decides) and listening to events (the app menu's
/// "Settings…"). No fs, shell, dialog, sidecar control, mode change or log access.
fn with_main_permissions(builder: CapabilityBuilder) -> CapabilityBuilder {
    builder
        .window(MAIN)
        .permission("notification:allow-is-permission-granted")
        .permission("notification:allow-request-permission")
        .permission("notification:allow-notify")
        .permission("allow-save-file")
        .permission("allow-get-desktop-prefs")
        .permission("allow-set-desktop-prefs")
        .permission("allow-open-mode-chooser")
        .permission("allow-view-action")
        .permission("core:event:allow-listen")
        .permission("core:event:allow-unlisten")
}

/// Local mode: pinned to the exact origin the API is served on (`http://127.0.0.1:<port>`, no
/// wildcard port, no `localhost`).
pub fn main_capability(port: u16) -> CapabilityBuilder {
    with_main_permissions(
        CapabilityBuilder::new(format!("main-{port}"))
            .local(false)
            .remote(format!("http://127.0.0.1:{port}")),
    )
}

/// Local mode only: the page may check for and install an update of the app. Never granted to a
/// remote origin (a server must not be able to install software), and `local_caller_ok` checks
/// the mode again at every call.
pub fn update_capability(port: u16) -> CapabilityBuilder {
    CapabilityBuilder::new(format!("main-update-{port}"))
        .window(MAIN)
        .local(false)
        .remote(format!("http://127.0.0.1:{port}"))
        .permission("allow-check-update")
        .permission("allow-install-update")
}

/// The capability's URL pattern for a server origin (`scheme://host[:port]`): the host is
/// escaped so nothing in it is read as pattern syntax (an IPv6 literal's `[` and `:` would
/// otherwise not even parse).
pub fn origin_pattern(origin: &Url) -> String {
    let host: String = origin
        .host_str()
        .unwrap_or_default()
        .chars()
        .flat_map(|c| {
            let plain = c.is_ascii_alphanumeric() || c == '.' || c == '-';
            plain
                .then_some(c)
                .into_iter()
                .chain((!plain).then_some(['\\', c]).into_iter().flatten())
        })
        .collect();
    match origin.port() {
        Some(p) => format!("{}://{host}:{p}", origin.scheme()),
        None => format!("{}://{host}", origin.scheme()),
    }
}

/// Remote mode: the same permissions, pinned to the exact origin of the user's server (`n`
/// numbers the grants: capability identifiers are unique).
pub fn remote_capability(n: usize, origin: &Url) -> CapabilityBuilder {
    with_main_permissions(
        CapabilityBuilder::new(format!("main-remote-{n}"))
            .local(false)
            .remote(origin_pattern(origin)),
    )
}

/// Grants the main window IPC for `scope`'s origin, once per origin (capabilities cannot be
/// removed at runtime, so a restart on another port or another server adds a new one). An old
/// grant is not usable by anything: the window refuses to navigate to it (`nav_decision`) and
/// every command also checks that the calling page is on the *current* origin
/// (`main_caller_ok`).
fn grant_main_capability(app: &AppHandle, scope: &NavScope) -> tauri::Result<()> {
    let state = app.state::<AppState>();
    let mut granted = lock(&state.granted_origins);
    let origin = scope.origin();
    if granted.contains(&origin) {
        return Ok(());
    }
    let capability = match scope {
        NavScope::Local { port } => main_capability(*port),
        NavScope::Remote { server } => remote_capability(granted.len(), server),
    };
    app.add_capability(capability)?;
    if let NavScope::Local { port } = scope {
        app.add_capability(update_capability(*port))?;
    }
    granted.push(origin);
    Ok(())
}

/// The origin of a page as the capability sees it (`null` for opaque ones, which never match).
pub fn origin_of(url: &Url) -> String {
    url.origin().ascii_serialization()
}

/// Second lock behind the capability for every command the main window calls: the caller is the
/// main window *and* its page is on the origin the app is currently connected to.
pub fn main_caller_ok(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != MAIN {
        return Err("not available here".into());
    }
    let allowed = lock(&window.state::<AppState>().ipc_origin).clone();
    let url = window.url().map_err(|e| e.to_string())?;
    if allowed.is_some_and(|a| a == origin_of(&url)) {
        Ok(())
    } else {
        Err("not available from this page".into())
    }
}

/// `main_caller_ok`, and the app runs its own bundled server (not a remote one).
pub fn local_caller_ok(window: &WebviewWindow) -> Result<(), String> {
    main_caller_ok(window)?;
    if *lock(&window.state::<AppState>().active_mode) == Some(Mode::Local) {
        Ok(())
    } else {
        Err("not available when connected to a server".into())
    }
}

/// Waits (briefly) until the main window is gone: `destroy` is carried out by the event loop,
/// not by the caller.
pub fn wait_main_gone(app: &AppHandle) -> bool {
    wait_for(
        || app.get_webview_window(MAIN).is_none(),
        Duration::from_millis(50),
        Duration::from_secs(3),
    )
}

/// Opens the main window on the app; the splash closes once the page has loaded (or after a
/// timeout, so a stuck page load never leaves the user without a window). An old main window
/// that does not go away is an error: it would show the previous server with no commands.
pub fn open_main(app: &AppHandle, url: Url, scope: NavScope) -> Result<(), String> {
    if app.get_webview_window(MAIN).is_some() && !wait_main_gone(app) {
        log::error!("the previous app window is still open: not opening another one");
        return Err("the previous app window is still open".into());
    }
    let state = app.state::<AppState>();
    grant_main_capability(app, &scope).map_err(|e| e.to_string())?;
    let origin = scope.origin();
    log::info!("main window capability registered for {origin}");
    *lock(&state.approved_hosts) = match &scope {
        NavScope::Remote { .. } => AppConfig::load(&state.config_file)
            .approved_hosts
            .remove(&origin)
            .unwrap_or_default(),
        NavScope::Local { .. } => Vec::new(),
    };
    *lock(&state.ipc_origin) = Some(origin);
    let handle = app.clone();
    let nav_app = app.clone();
    let nav_scope = scope.clone();
    let title_scope = scope.clone();
    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(url))
        .initialization_script(desktop_marker_script(scope.mode()))
        .on_navigation(move |target| {
            let decision = {
                let state = nav_app.state::<AppState>();
                let granted = lock(&state.granted_origins).clone();
                let approved = lock(&state.approved_hosts).clone();
                nav_decision(
                    target,
                    &nav_scope,
                    &NavCtx {
                        granted: &granted,
                        approved: &approved,
                    },
                )
            };
            match decision {
                Nav::Allow => true,
                Nav::External => {
                    if let Err(e) = open_external(target) {
                        log::warn!("cannot open a link in the browser: {e}");
                    }
                    false
                }
                Nav::Ask { host } => {
                    // Called on the UI thread: cancel now, ask elsewhere, go on if approved.
                    ask_off_origin(&nav_app, &nav_scope, target.clone(), host);
                    false
                }
                Nav::Block => {
                    log::warn!("blocked a navigation to a {} URL", target.scheme());
                    false
                }
            }
        })
        .on_new_window(|target, _features| {
            // `window.open` / target=_blank: never a new shell window, only the browser.
            if external_decision(&target) == Nav::External {
                if let Err(e) = open_external(&target) {
                    log::warn!("cannot open a link in the browser: {e}");
                }
            }
            NewWindowResponse::Deny
        })
        // The native file-drop handler swallows HTML5 drag and drop on Windows (reordering rows,
        // columns, tree items). A file dropped on the window is now a navigation to a `file:`
        // URL, which `on_navigation` blocks.
        .disable_drag_drop_handler()
        .title("TickerGlass")
        .inner_size(1440.0, 900.0)
        .min_inner_size(900.0, 600.0)
        .visible(false)
        .on_page_load(move |_, payload| {
            sync_title(&handle, &title_scope, payload.url());
            if payload.event() == PageLoadEvent::Finished {
                apply_zoom(&handle);
                reveal_main(&handle);
            }
        })
        .build()
        .map_err(|e| e.to_string())?;
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(15));
        reveal_main(&handle);
    });
    Ok(())
}

/// Remote mode: names the site in the title while the window is on another one than the server.
fn sync_title(app: &AppHandle, scope: &NavScope, current: &Url) {
    let NavScope::Remote { server } = scope else {
        return;
    };
    let title = window_title(server, current);
    if let Some(main) = app.get_webview_window(MAIN) {
        if main.title().ok().as_deref() != Some(title.as_str()) {
            if let Err(e) = main.set_title(&title) {
                log::debug!("cannot set the window title: {e}");
            }
        }
    }
}

/// The window was sent to a secure page on another site. The navigation is already cancelled
/// (the caller is the UI thread); the question is asked on a thread of its own, one at a time,
/// and an approval is saved for this server and followed.
fn ask_off_origin(app: &AppHandle, scope: &NavScope, target: Url, host: String) {
    let NavScope::Remote { server } = scope else {
        return;
    };
    let state = app.state::<AppState>();
    if state.nav_prompt_open.swap(true, Ordering::SeqCst) {
        log::info!("another site was asked for already: this navigation is cancelled");
        return;
    }
    log::info!("asking before opening {host}, which is not the server");
    let app = app.clone();
    let server = server.clone();
    let spawned = std::thread::Builder::new()
        .name("nav-confirm".into())
        .spawn(move || {
            let state = app.state::<AppState>();
            let server_host = server.host_str().unwrap_or_default();
            let mut dialog = app
                .dialog()
                .message(off_origin_message(server_host, &host))
                .title("Open another website?")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Continue".into(),
                    "Cancel".into(),
                ));
            if let Some(main) = app.get_webview_window(MAIN) {
                dialog = dialog.parent(&main);
            }
            let approved = dialog.blocking_show();
            state.nav_prompt_open.store(false, Ordering::SeqCst);
            if !approved {
                log::info!("the user declined to open {host}");
                return;
            }
            let origin = server.origin().ascii_serialization();
            // Only while this server is still the one on screen.
            if lock(&state.ipc_origin).as_deref() != Some(origin.as_str()) {
                return;
            }
            if let Err(e) = AppConfig::update(&state.config_file, |c| {
                approve_host(c, &origin, &host);
            }) {
                log::warn!("cannot save the approved site: {e}");
            }
            {
                let mut approved_hosts = lock(&state.approved_hosts);
                if !approved_hosts.contains(&host) {
                    approved_hosts.push(host.clone());
                }
            }
            log::info!("the user approved opening {host}");
            if let Some(main) = app.get_webview_window(MAIN) {
                if let Err(e) = main.navigate(target) {
                    log::warn!("cannot open the approved site: {e}");
                }
            }
        });
    if let Err(e) = spawned {
        state.nav_prompt_open.store(false, Ordering::SeqCst);
        log::warn!("cannot ask about another site: {e}");
    }
}

/// Puts the remembered page zoom on the main window: a reload or a recreated window starts at
/// 100% again otherwise.
fn apply_zoom(app: &AppHandle) {
    let zoom = *crate::runtime::lock(&app.state::<AppState>().zoom);
    if let Some(main) = app.get_webview_window(MAIN) {
        if let Err(e) = main.set_zoom(zoom) {
            log::warn!("cannot restore the page zoom: {e}");
        }
    }
}

fn reveal_main(app: &AppHandle) {
    let Some(main) = app.get_webview_window(MAIN) else {
        return;
    };
    if hidden_start(app) {
        log::info!("started hidden: the main window stays in the menu bar");
    } else if let Err(e) = main.show().and_then(|_| main.set_focus()) {
        log::warn!("cannot show the main window: {e}");
    }
    if let Some(splash) = app.get_webview_window(SPLASH) {
        if let Err(e) = splash.close() {
            log::warn!("cannot close the splash window: {e}");
        }
    }
}

/// What a `Ready` on `port` means for the main window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MainWindow {
    /// It is open on that port.
    Keep,
    Open,
    /// It is open on a port the service left: replace it.
    Reopen,
}

pub fn main_window_step(opened_on: Option<u16>, port: u16) -> MainWindow {
    match opened_on {
        None => MainWindow::Open,
        Some(p) if p == port => MainWindow::Keep,
        Some(_) => MainWindow::Reopen,
    }
}

/// Whether the replacement should stay out of sight: the user has the app hidden in the menu bar
/// (no window showing) and has a tray icon to bring it back.
pub fn reopen_hidden(tray_ok: bool, main_visible: bool, splash_exists: bool) -> bool {
    tray_ok && !main_visible && !splash_exists
}

/// The service came back on another port: removes the main window, which shows the old one, so
/// that `open_main` can follow. A splash (unseen if the app was hidden) stays up meanwhile.
pub fn drop_main_for_reopen(app: &AppHandle) {
    let state = app.state::<AppState>();
    let hidden = reopen_hidden(
        state.tray_ok.load(Ordering::SeqCst),
        app.get_webview_window(MAIN)
            .is_some_and(|w| w.is_visible().unwrap_or(true)),
        app.get_webview_window(SPLASH).is_some(),
    );
    state.start_hidden.store(hidden, Ordering::SeqCst);
    if let Err(e) = stand_in_splash(app, !hidden) {
        log::error!("cannot show the splash window: {e}");
    }
    destroy_main(app);
}

/// The background service failed after the app was open: swap back to the splash (which shows
/// the error and the "Show logs" button).
pub fn back_to_splash(app: &AppHandle) {
    // The user has to see the error, even after a hidden login start.
    app.state::<AppState>()
        .start_hidden
        .store(false, Ordering::SeqCst);
    if let Err(e) = show_splash(app) {
        log::error!("cannot show the splash window: {e}");
        return;
    }
    destroy_main(app);
}

/// Removes the main window (and the right to call commands from it). Destroy, not close: a
/// close is a "close to the menu bar" and would only hide it. Callers keep another window open
/// (splash, chooser): the app ends when the last one goes.
pub fn destroy_main(app: &AppHandle) {
    *lock(&app.state::<AppState>().ipc_origin) = None;
    if let Some(main) = app.get_webview_window(MAIN) {
        if let Err(e) = main.destroy() {
            log::warn!("cannot close the main window: {e}");
            let _ = main.hide();
        }
    }
}

/// "Back to TickerGlass" (View menu, tray) is offered in remote mode only.
pub fn back_available(mode: Option<Mode>) -> bool {
    mode == Some(Mode::Remote)
}

/// Remote mode, View → "Back to TickerGlass": returns the main window to the server's page
/// (after a sign-in redirect or a link that left it). Nothing in local mode.
pub fn go_home(app: &AppHandle) {
    let state = app.state::<AppState>();
    if *lock(&state.active_mode) != Some(Mode::Remote) {
        return;
    }
    let Some(origin) = lock(&state.ipc_origin).clone() else {
        return;
    };
    let Some(main) = app.get_webview_window(MAIN) else {
        return;
    };
    // From Rust, not by running script in the page: the page may be a site that is not ours.
    match Url::parse(&format!("{origin}/")) {
        Ok(target) => {
            if let Err(e) = main.navigate(target) {
                log::warn!("cannot go back to the server: {e}");
            }
        }
        Err(e) => log::warn!("cannot go back to the server: {e}"),
    }
    show_main(app);
}

/// Brings the main window forward (menu bar, Dock click, "Show TickerGlass"); the splash when
/// the app window is not there. Also ends a hidden login start.
pub fn show_main(app: &AppHandle) {
    app.state::<AppState>()
        .start_hidden
        .store(false, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    if let Err(e) = app.show() {
        log::debug!("cannot unhide the app: {e}");
    }
    focus_any(app);
}

/// Raises whatever window there is; without one, the splash (built off the calling thread).
pub fn focus_any(app: &AppHandle) {
    let chooser = app.get_webview_window(CHOOSER);
    let main = app.get_webview_window(MAIN);
    let splash = app.get_webview_window(SPLASH);
    match front_choice(chooser.is_some(), main.is_some(), splash.is_some()) {
        Front::NewSplash => off_main_thread(app, "show-splash", |app| {
            // `show_splash` looks again, so a second click does not build a second one.
            if app.get_webview_window(CHOOSER).is_some() || app.get_webview_window(MAIN).is_some() {
                focus_any(&app);
            } else if let Err(e) = show_splash(&app) {
                log::error!("cannot show the splash window: {e}");
            }
        }),
        Front::Chooser | Front::Main | Front::Splash => {
            let window: Option<WebviewWindow> = chooser.or(main).or(splash);
            if let Some(w) = window {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }
    }
}

/// Opens one of our own fixed http(s) links (help menu) in the browser.
pub fn open_url(url: &str) {
    match Url::parse(url) {
        Ok(u) => {
            if let Err(e) = open_external(&u) {
                log::warn!("cannot open a link in the browser: {e}");
            }
        }
        Err(e) => log::warn!("bad link: {e}"),
    }
}

/// Opens an http(s) or mailto URL in the system's default handler.
fn open_external(url: &Url) -> Result<(), String> {
    if external_decision(url) != Nav::External {
        return Err(format!("refusing to open a {} URL", url.scheme()));
    }
    open_with_system(url.as_str().as_ref())
}

/// Opens a folder in the system file manager.
pub fn reveal_dir(dir: &Path) -> Result<(), String> {
    open_with_system(dir.as_os_str())
}

fn open_with_system(target: &OsStr) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("open");
    #[cfg(target_os = "windows")]
    let mut cmd = Command::new("explorer");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = Command::new("xdg-open");
    let mut child = cmd
        .arg(target)
        .spawn()
        .map_err(|e| format!("cannot open {}: {e}", target.to_string_lossy()))?;
    // Reap the helper so it does not linger as a zombie.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hidden_start_needs_a_tray_icon() {
        assert!(effective_hidden(true, true));
        assert!(!effective_hidden(true, false));
        assert!(!effective_hidden(false, true));
    }

    #[test]
    fn bringing_the_app_forward_always_shows_something() {
        assert_eq!(front_choice(true, true, true), Front::Chooser);
        assert_eq!(front_choice(true, false, false), Front::Chooser);
        assert_eq!(front_choice(false, true, true), Front::Main);
        assert_eq!(front_choice(false, true, false), Front::Main);
        assert_eq!(front_choice(false, false, true), Front::Splash);
        assert_eq!(front_choice(false, false, false), Front::NewSplash);
    }

    #[test]
    fn racing_threads_build_one_window() {
        use std::sync::atomic::{AtomicBool, AtomicUsize};
        let gate = Mutex::new(());
        let exists = AtomicBool::new(false);
        let builds = AtomicUsize::new(0);
        let start = std::sync::Barrier::new(8);
        std::thread::scope(|s| {
            for _ in 0..8 {
                s.spawn(|| {
                    start.wait();
                    find_or_build(
                        &gate,
                        || exists.load(Ordering::SeqCst).then_some(()),
                        || {
                            std::thread::sleep(Duration::from_millis(20));
                            builds.fetch_add(1, Ordering::SeqCst);
                            exists.store(true, Ordering::SeqCst);
                            Ok::<(), ()>(())
                        },
                    )
                    .unwrap();
                });
            }
        });
        assert_eq!(builds.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_new_port_replaces_the_main_window() {
        assert_eq!(main_window_step(None, 47821), MainWindow::Open);
        assert_eq!(main_window_step(Some(47821), 47821), MainWindow::Keep);
        assert_eq!(main_window_step(Some(47821), 50000), MainWindow::Reopen);
    }

    #[test]
    fn only_an_app_hidden_in_the_tray_is_reopened_unseen() {
        assert!(reopen_hidden(true, false, false));
        assert!(!reopen_hidden(true, true, false), "on screen");
        assert!(!reopen_hidden(true, false, true), "still loading");
        assert!(!reopen_hidden(false, false, false), "no way back");
    }

    #[test]
    fn wait_for_returns_when_done_or_times_out() {
        let mut n = 0;
        let ok = wait_for(
            || {
                n += 1;
                n >= 3
            },
            Duration::from_millis(1),
            Duration::from_secs(2),
        );
        assert!(ok);
        assert!(!wait_for(
            || false,
            Duration::from_millis(1),
            Duration::from_millis(20)
        ));
    }

    fn nav(url: &str) -> Nav {
        nav_decision(
            &Url::parse(url).unwrap(),
            &NavScope::Local { port: 47821 },
            &NavCtx::default(),
        )
    }

    fn remote(server: &str) -> NavScope {
        NavScope::Remote {
            server: Url::parse(server).unwrap(),
        }
    }

    fn rnav(server: &str, url: &str) -> Nav {
        nav_decision(
            &Url::parse(url).unwrap(),
            &remote(server),
            &NavCtx::default(),
        )
    }

    fn ask(host: &str) -> Nav {
        Nav::Ask { host: host.into() }
    }

    #[test]
    fn only_the_local_origin_is_allowed() {
        assert_eq!(nav("http://127.0.0.1:47821/"), Nav::Allow);
        assert_eq!(
            nav("http://127.0.0.1:47821/__desktop_boot?t=abc"),
            Nav::Allow
        );
        assert_eq!(nav("http://127.0.0.1:47821/charts/AAPL?x=1#y"), Nav::Allow);
    }

    #[test]
    fn other_ports_hosts_and_schemes_are_not_the_app() {
        assert_eq!(nav("http://127.0.0.1:47822/"), Nav::External);
        assert_eq!(nav("http://localhost:47821/"), Nav::External);
        assert_eq!(nav("http://127.0.0.1.evil.example:47821/"), Nav::External);
        assert_eq!(nav("http://user@evil.example:47821/"), Nav::External);
        assert_eq!(nav("https://127.0.0.1:47821/"), Nav::External);
        assert_eq!(nav("http://127.0.0.1/"), Nav::External, "port 80");
        assert_eq!(nav("https://example.com/a"), Nav::External);
        assert_eq!(nav("mailto:someone@example.com"), Nav::External);
    }

    #[test]
    fn remote_allows_the_servers_own_host() {
        let s = "https://tg.example.com";
        assert_eq!(
            rnav(s, "https://tg.example.com/charts/AAPL?x=1#y"),
            Nav::Allow
        );
        assert_eq!(
            rnav(
                "https://tg.example.com:8443",
                "https://tg.example.com:8443/"
            ),
            Nav::Allow
        );
        assert_eq!(
            rnav("https://tg.example.com:8443", "https://tg.example.com/"),
            Nav::Allow
        );
    }

    #[test]
    fn remote_asks_before_another_secure_site_until_it_is_approved() {
        let s = "https://tg.example.com";
        // Single sign-on or a phishing page: the window cannot tell, so the user is asked.
        assert_eq!(
            rnav(s, "https://login.microsoftonline.com/tenant/oauth2"),
            ask("login.microsoftonline.com")
        );
        assert_eq!(
            rnav(s, "https://tg.example.com.evil.example/"),
            ask("tg.example.com.evil.example")
        );
        assert_eq!(
            rnav(s, "https://xn--mnchen-3ya.example/"),
            ask("xn--mnchen-3ya.example")
        );
        let approved = vec!["auth.example.com".to_string()];
        let ctx = NavCtx {
            granted: &[],
            approved: &approved,
        };
        let go = |u: &str| nav_decision(&Url::parse(u).unwrap(), &remote(s), &ctx);
        assert_eq!(
            go("https://auth.example.com/?rd=https://tg.example.com"),
            Nav::Allow
        );
        assert_eq!(go("https://other.example.com/"), ask("other.example.com"));
        // An approval is for the host, not for its sub-domains.
        assert_eq!(go("https://x.auth.example.com/"), ask("x.auth.example.com"));
    }

    #[test]
    fn an_origin_granted_earlier_is_refused_once_it_is_not_the_current_one() {
        let granted = vec![
            "http://127.0.0.1:47821".to_string(),
            "https://old.example.com".to_string(),
            "https://tg.example.com".to_string(),
        ];
        let ctx = NavCtx {
            granted: &granted,
            approved: &["old.example.com".to_string()],
        };
        let at = |scope: &NavScope, u: &str| nav_decision(&Url::parse(u).unwrap(), scope, &ctx);
        let s = remote("https://tg.example.com");
        // The current one stays reachable; an old grant is not, even if approved.
        assert_eq!(at(&s, "https://tg.example.com/x"), Nav::Allow);
        assert_eq!(at(&s, "https://old.example.com/"), Nav::Block);
        // A plain-http LAN server could otherwise be sent to the local origin it once had.
        let lan = remote("http://192.168.1.20:8000");
        assert_eq!(at(&lan, "http://127.0.0.1:47821/"), Nav::Block);
        assert_eq!(at(&lan, "http://192.168.1.20:8000/"), Nav::Allow);
        // And local mode refuses the server it was connected to before.
        let local = NavScope::Local { port: 47821 };
        assert_eq!(at(&local, "http://127.0.0.1:47821/"), Nav::Allow);
        assert_eq!(at(&local, "https://tg.example.com/"), Nav::Block);
    }

    #[test]
    fn the_title_names_another_site() {
        let server = Url::parse("https://tg.example.com").unwrap();
        let at = |u: &str| window_title(&server, &Url::parse(u).unwrap());
        assert_eq!(at("https://tg.example.com/charts"), "TickerGlass");
        assert_eq!(at("https://tg.example.com:8443/"), "TickerGlass");
        assert_eq!(
            at("https://auth.example.org/login"),
            "TickerGlass — auth.example.org"
        );
        assert_eq!(at("about:blank"), "TickerGlass");
    }

    #[test]
    fn the_question_shows_both_spellings_of_a_look_alike_name() {
        let plain = off_origin_message("tg.example.com", "auth.example.org");
        assert!(plain.contains("tg.example.com") && plain.contains("auth.example.org"));
        assert!(!plain.contains("written as"));
        let idn = off_origin_message("tg.example.com", "xn--mnchen-3ya.example");
        assert!(
            idn.contains("münchen.example (written as xn--mnchen-3ya.example)"),
            "{idn}"
        );
    }

    #[test]
    fn approvals_are_kept_per_server_without_duplicates() {
        let mut cfg = AppConfig::default();
        approve_host(&mut cfg, "https://a.example", "sso.example");
        approve_host(&mut cfg, "https://a.example", "sso.example");
        approve_host(&mut cfg, "https://b.example", "sso.example");
        assert_eq!(cfg.approved_hosts["https://a.example"], vec!["sso.example"]);
        assert_eq!(cfg.approved_hosts.len(), 2);
    }

    #[test]
    fn back_to_tickerglass_is_for_remote_mode() {
        assert!(back_available(Some(Mode::Remote)));
        assert!(!back_available(Some(Mode::Local)));
        assert!(!back_available(None));
    }

    #[test]
    fn remote_sends_cleartext_pages_to_the_browser() {
        let s = "https://tg.example.com";
        assert_eq!(rnav(s, "http://tg.example.com/"), Nav::External);
        assert_eq!(
            rnav(s, "http://192.168.1.5/"),
            Nav::External,
            "https server, http portal"
        );
        assert_eq!(rnav(s, "http://evil.example/"), Nav::External);
        assert_eq!(rnav(s, "mailto:a@b.example"), Nav::External);
    }

    #[test]
    fn a_lan_server_may_use_a_lan_portal_but_not_a_public_http_page() {
        let s = "http://192.168.1.20:8000";
        assert_eq!(rnav(s, "http://192.168.1.20:8000/x"), Nav::Allow);
        assert_eq!(
            rnav(s, "http://192.168.1.20:9091/auth"),
            Nav::Allow,
            "portal on the LAN"
        );
        assert_eq!(rnav(s, "http://authelia.local/"), Nav::Allow);
        assert_eq!(rnav(s, "http://evil.example/"), Nav::External);
        assert_eq!(rnav(s, "http://8.8.8.8/"), Nav::External);
        assert_eq!(rnav(s, "https://idp.example.com/"), ask("idp.example.com"));
    }

    #[test]
    fn remote_never_allows_local_files_or_scripts() {
        for u in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,hi",
            "tauri://localhost/index.html",
            "ipc://localhost/x",
            "about:blank",
            "blob:https://tg.example.com/1",
            "ftp://example.com/",
        ] {
            assert_eq!(rnav("https://tg.example.com", u), Nav::Block, "{u}");
        }
    }

    #[test]
    fn capability_is_pinned_to_the_exact_origin() {
        use tauri::ipc::RuntimeCapability;
        use tauri::utils::acl::capability::CapabilityFile;
        let CapabilityFile::Capability(c) = main_capability(47821).build() else {
            panic!("a single capability");
        };
        assert_eq!(c.identifier, "main-47821");
        assert_eq!(c.windows, vec!["main".to_string()]);
        assert!(!c.local);
        assert_eq!(
            c.remote.expect("remote").urls,
            vec!["http://127.0.0.1:47821".to_string()]
        );
        let perms: Vec<String> = c
            .permissions
            .iter()
            .map(|p| p.identifier().get().to_string())
            .collect();
        assert_eq!(perms, MAIN_PERMISSIONS);
        let other = main_capability(47822).build();
        let CapabilityFile::Capability(o) = other else {
            panic!()
        };
        assert_ne!(o.identifier, "main-47821");
        assert_eq!(o.remote.unwrap().urls, vec!["http://127.0.0.1:47822"]);
    }

    const MAIN_PERMISSIONS: [&str; 10] = [
        "notification:allow-is-permission-granted",
        "notification:allow-request-permission",
        "notification:allow-notify",
        "allow-save-file",
        "allow-get-desktop-prefs",
        "allow-set-desktop-prefs",
        "allow-open-mode-chooser",
        "allow-view-action",
        "core:event:allow-listen",
        "core:event:allow-unlisten",
    ];

    #[test]
    fn the_update_capability_is_local_and_exactly_two_commands() {
        use tauri::ipc::RuntimeCapability;
        use tauri::utils::acl::capability::CapabilityFile;
        let CapabilityFile::Capability(c) = update_capability(47821).build() else {
            panic!("a single capability");
        };
        assert_eq!(c.identifier, "main-update-47821");
        assert!(!c.local);
        assert_eq!(
            c.remote.expect("remote").urls,
            vec!["http://127.0.0.1:47821".to_string()]
        );
        let perms: Vec<String> = c
            .permissions
            .iter()
            .map(|p| p.identifier().get().to_string())
            .collect();
        assert_eq!(perms, ["allow-check-update", "allow-install-update"]);
        // The shared main/remote permission set has no update command.
        assert!(!MAIN_PERMISSIONS.iter().any(|p| p.contains("update")));
    }

    #[test]
    fn the_remote_capability_has_the_same_permissions_pinned_to_the_server() {
        use tauri::ipc::RuntimeCapability;
        use tauri::utils::acl::capability::CapabilityFile;
        let server = Url::parse("https://tg.example.com:8443/").unwrap();
        let CapabilityFile::Capability(c) = remote_capability(0, &server).build() else {
            panic!("a single capability");
        };
        assert_eq!(c.identifier, "main-remote-0");
        assert_eq!(c.windows, vec!["main".to_string()]);
        assert!(!c.local, "no bundled page gets it");
        assert_eq!(
            c.remote.expect("remote").urls,
            vec!["https://tg.example.com:8443".to_string()]
        );
        let perms: Vec<String> = c
            .permissions
            .iter()
            .map(|p| p.identifier().get().to_string())
            .collect();
        assert_eq!(perms, MAIN_PERMISSIONS);
        // Nothing that starts or stops services, changes the mode, or shows the logs.
        for forbidden in [
            "allow-get-status",
            "allow-show-logs",
            "allow-retry-start",
            "allow-choose-mode",
            "allow-test-server",
            "allow-open-chooser",
            "allow-use-local-instead",
            "core:default",
        ] {
            assert!(!perms.iter().any(|p| p == forbidden), "{forbidden}");
        }
        let other = Url::parse("http://192.168.1.20:8000/").unwrap();
        let CapabilityFile::Capability(o) = remote_capability(1, &other).build() else {
            panic!()
        };
        assert_ne!(o.identifier, c.identifier);
    }

    #[test]
    fn capability_patterns_match_exactly_the_server_origin() {
        use std::str::FromStr;
        use tauri::utils::url::UrlPattern;
        let matches = |server: &str, probe: &str| {
            let pattern = UrlPattern::from_str(&origin_pattern(&Url::parse(server).unwrap()))
                .unwrap_or_else(|e| panic!("{server}: {e}"));
            pattern.test(&Url::parse(probe).unwrap())
        };
        for (server, inside, outside) in [
            (
                "https://tg.example.com",
                "https://tg.example.com/charts?x=1#y",
                &[
                    "https://tg.example.com.evil.example/",
                    "https://evil.tg.example.com/",
                    "http://tg.example.com/",
                    "https://tg.example.com:8443/",
                    "https://tgxexample.com/",
                ][..],
            ),
            (
                "https://tg.example.com:8443",
                "https://tg.example.com:8443/",
                &["https://tg.example.com/", "https://tg.example.com:8444/"][..],
            ),
            (
                "http://192.168.1.20:8000",
                "http://192.168.1.20:8000/a/b",
                &[
                    "http://192.168.1.21:8000/",
                    "http://192.168.1.20:8001/",
                    "http://192.168.1.2:8000/",
                ][..],
            ),
            (
                "http://nas.local:5000",
                "http://nas.local:5000/",
                &["http://nas.local:5001/", "http://xnas.local:5000/"][..],
            ),
            (
                "http://[fd12:3456::1]:8000",
                "http://[fd12:3456::1]:8000/x",
                &["http://[fd12:3456::2]:8000/", "http://[fd12:3456::1]:8001/"][..],
            ),
            (
                "http://localhost:8000",
                "http://localhost:8000/",
                &["http://127.0.0.1:8000/", "http://localhost:8001/"][..],
            ),
            (
                "https://my_nas+x.example.com",
                "https://my_nas+x.example.com/",
                &[
                    "https://my_nasss+x.example.com/",
                    "https://my_nasx.example.com/",
                ][..],
            ),
        ] {
            assert!(matches(server, inside), "{server} should match {inside}");
            for o in outside {
                assert!(!matches(server, o), "{server} must not match {o}");
            }
        }
    }

    #[test]
    fn the_origin_check_is_exact() {
        let o = |u: &str| origin_of(&Url::parse(u).unwrap());
        assert_eq!(o("https://tg.example.com/a?b#c"), "https://tg.example.com");
        assert_eq!(o("https://tg.example.com:443/"), "https://tg.example.com");
        assert_ne!(o("https://tg.example.com.evil/"), "https://tg.example.com");
        assert_ne!(o("http://tg.example.com/"), "https://tg.example.com");
        assert_eq!(o("data:text/html,x"), "null");
        assert_eq!(
            remote("https://tg.example.com/").origin(),
            "https://tg.example.com"
        );
        assert_eq!(
            NavScope::Local { port: 47821 }.origin(),
            "http://127.0.0.1:47821"
        );
    }

    #[test]
    fn marker_script_is_frozen_json_without_secrets() {
        let s = desktop_marker_script(Mode::Local);
        assert!(s.contains("__TICKERGLASS_DESKTOP__"));
        assert!(s.contains("Object.freeze({"));
        assert!(s.contains("\"mode\":\"local\""));
        assert!(s.contains(&format!("\"version\":\"{}\"", crate::runtime::APP_VERSION)));
        assert!(!s.to_lowercase().contains("token"));
        assert!(desktop_marker_script(Mode::Remote).contains("\"mode\":\"remote\""));
    }

    #[test]
    fn dangerous_schemes_are_blocked_not_opened() {
        for u in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,hi",
            "tauri://localhost/index.html",
            "about:blank",
            "ftp://example.com/",
        ] {
            assert_eq!(nav(u), Nav::Block, "{u}");
        }
        assert!(open_external(&Url::parse("file:///etc/passwd").unwrap()).is_err());
    }
}
