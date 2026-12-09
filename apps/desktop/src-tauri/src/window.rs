//! Windows: the offline splash (shown first and whenever the background service is not
//! available) and the main window that shows the app served by the local API.

use std::ffi::OsStr;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use tauri::ipc::CapabilityBuilder;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const SPLASH: &str = "splash";
pub const MAIN: &str = "main";

/// Creates the splash window (or shows the existing one).
pub fn show_splash(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window(SPLASH) {
        w.show()?;
        return w.set_focus();
    }
    WebviewWindowBuilder::new(app, SPLASH, WebviewUrl::App("index.html".into()))
        .title("TickerGlass")
        .inner_size(420.0, 300.0)
        .resizable(false)
        .maximizable(false)
        .center()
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
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Nav {
    /// The local app (`http://127.0.0.1:<port>`, which includes the boot path).
    Allow,
    /// A web or mail link: hand it to the system browser and cancel the navigation.
    External,
    /// Anything else (`file:`, `javascript:`, custom schemes ...): cancel.
    Block,
}

/// The navigation allowlist of the main window: it only ever shows the local API. Everything it
/// links to elsewhere opens in the user's browser, so a remote page never runs inside the shell.
pub fn nav_decision(url: &Url, port: u16) -> Nav {
    match url.scheme() {
        "http"
            if url.host_str() == Some("127.0.0.1") && url.port_or_known_default() == Some(port) =>
        {
            Nav::Allow
        }
        "http" | "https" | "mailto" => Nav::External,
        _ => Nav::Block,
    }
}

/// Defines `window.__TICKERGLASS_DESKTOP__` (frozen, no secrets) so the web app can tell it runs
/// in the desktop shell without needing IPC.
pub fn desktop_marker_script() -> String {
    let info = serde_json::json!({
        "version": crate::runtime::APP_VERSION,
        "platform": std::env::consts::OS,
        "mode": "local",
    });
    format!(
        "Object.defineProperty(window,'__TICKERGLASS_DESKTOP__',{{value:Object.freeze({info}),enumerable:true}});"
    )
}

/// The IPC capability of the main window: pinned to the exact origin the API is served on
/// (`http://127.0.0.1:<port>`, no wildcard port, no `localhost`). Native notifications and the
/// save-file command only: no fs, shell, dialog, sidecar control.
pub fn main_capability(port: u16) -> CapabilityBuilder {
    CapabilityBuilder::new(format!("main-{port}"))
        .local(false)
        .remote(format!("http://127.0.0.1:{port}"))
        .window(MAIN)
        .permission("notification:allow-is-permission-granted")
        .permission("notification:allow-request-permission")
        .permission("notification:allow-notify")
        .permission("allow-save-file")
}

/// Grants the main window IPC for `port`, once per port (capabilities cannot be removed at
/// runtime, so a restart on another port adds a new one). The old port keeps a grant that
/// nothing can use: the window only ever navigates to the current port (`nav_decision`) and is
/// closed and reopened when the service restarts.
fn grant_main_capability(app: &AppHandle, port: u16) -> tauri::Result<()> {
    static GRANTED: OnceLock<Mutex<HashSet<u16>>> = OnceLock::new();
    let mut granted = GRANTED
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if granted.contains(&port) {
        return Ok(());
    }
    app.add_capability(main_capability(port))?;
    granted.insert(port);
    Ok(())
}

/// Opens the main window on the app; the splash closes once the page has loaded (or after a
/// timeout, so a stuck page load never leaves the user without a window).
pub fn open_main(app: &AppHandle, url: Url) -> tauri::Result<()> {
    if let Some(existing) = app.get_webview_window(MAIN) {
        existing.show()?;
        return existing.set_focus();
    }
    let handle = app.clone();
    let port = url.port_or_known_default().unwrap_or(0);
    grant_main_capability(app, port)?;
    log::info!("main window capability registered for http://127.0.0.1:{port}");
    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(url))
        .initialization_script(desktop_marker_script())
        .on_navigation(move |target| match nav_decision(target, port) {
            Nav::Allow => true,
            Nav::External => {
                if let Err(e) = open_external(target) {
                    log::warn!("cannot open a link in the browser: {e}");
                }
                false
            }
            Nav::Block => {
                log::warn!("blocked a navigation to a {} URL", target.scheme());
                false
            }
        })
        .on_new_window(|target, _features| {
            // `window.open` / target=_blank: never a new shell window, only the browser.
            if nav_decision(&target, 0) == Nav::External {
                if let Err(e) = open_external(&target) {
                    log::warn!("cannot open a link in the browser: {e}");
                }
            }
            NewWindowResponse::Deny
        })
        .title("TickerGlass")
        .inner_size(1440.0, 900.0)
        .min_inner_size(900.0, 600.0)
        .visible(false)
        .on_page_load(move |_, payload| {
            if payload.event() == PageLoadEvent::Finished {
                reveal_main(&handle);
            }
        })
        .build()?;
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(15));
        reveal_main(&handle);
    });
    Ok(())
}

fn reveal_main(app: &AppHandle) {
    let Some(main) = app.get_webview_window(MAIN) else {
        return;
    };
    if let Err(e) = main.show().and_then(|_| main.set_focus()) {
        log::warn!("cannot show the main window: {e}");
    }
    if let Some(splash) = app.get_webview_window(SPLASH) {
        if let Err(e) = splash.close() {
            log::warn!("cannot close the splash window: {e}");
        }
    }
}

/// The background service failed after the app was open: swap back to the splash (which shows
/// the error and the "Show logs" button).
pub fn back_to_splash(app: &AppHandle) {
    if let Err(e) = show_splash(app) {
        log::error!("cannot show the splash window: {e}");
        return;
    }
    if let Some(main) = app.get_webview_window(MAIN) {
        if let Err(e) = main.close() {
            log::warn!("cannot close the main window: {e}");
        }
    }
}

/// A second launch asked us to come forward.
pub fn focus_any(app: &AppHandle) {
    let window: Option<WebviewWindow> = app
        .get_webview_window(MAIN)
        .or_else(|| app.get_webview_window(SPLASH));
    if let Some(w) = window {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Opens an http(s) or mailto URL in the system's default handler.
fn open_external(url: &Url) -> Result<(), String> {
    if nav_decision(url, 0) != Nav::External {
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

    fn nav(url: &str) -> Nav {
        nav_decision(&Url::parse(url).unwrap(), 47821)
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
        assert_eq!(
            perms,
            [
                "notification:allow-is-permission-granted",
                "notification:allow-request-permission",
                "notification:allow-notify",
                "allow-save-file"
            ]
        );
        let other = main_capability(47822).build();
        let CapabilityFile::Capability(o) = other else {
            panic!()
        };
        assert_ne!(o.identifier, "main-47821");
        assert_eq!(o.remote.unwrap().urls, vec!["http://127.0.0.1:47822"]);
    }

    #[test]
    fn marker_script_is_frozen_json_without_secrets() {
        let s = desktop_marker_script();
        assert!(s.contains("__TICKERGLASS_DESKTOP__"));
        assert!(s.contains("Object.freeze({"));
        assert!(s.contains("\"mode\":\"local\""));
        assert!(s.contains(&format!("\"version\":\"{}\"", crate::runtime::APP_VERSION)));
        assert!(!s.to_lowercase().contains("token"));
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
