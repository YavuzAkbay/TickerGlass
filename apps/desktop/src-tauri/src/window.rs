//! Windows: the offline splash (shown first and whenever the background service is not
//! available) and the main window that shows the app served by the local API.

use std::ffi::OsStr;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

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

/// Opens the main window on the app; the splash closes once the page has loaded (or after a
/// timeout, so a stuck page load never leaves the user without a window).
pub fn open_main(app: &AppHandle, url: Url) -> tauri::Result<()> {
    if let Some(existing) = app.get_webview_window(MAIN) {
        existing.show()?;
        return existing.set_focus();
    }
    let handle = app.clone();
    let port = url.port_or_known_default().unwrap_or(0);
    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(url))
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
