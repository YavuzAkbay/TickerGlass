//! Background alert notifications (Phase 3b). A hidden or occluded webview is throttled, so the
//! web app cannot be trusted to announce an alert that fires while the window is out of sight.
//! This opens its own WebSocket to the bundled API's `/ws`, subscribes to the `alerts` topic like
//! the web app does (`{"op":"events","topics":["alerts"]}`) and posts native notifications.
//!
//! The web app stops sending native notifications itself in the desktop shell (it keeps its
//! toasts and sound), so this is the only sender: no duplicates.
//!
//! The connection authenticates with the per-launch desktop token in `X-TG-Desktop-Token`
//! (the guard accepts that header without an `Origin`) and the loopback `Host`. The token is
//! never logged. Fires that happen while the socket is down (an API restart) are not replayed
//! here; the web app's own catch-up covers its toasts and the alerts log.

use std::collections::VecDeque;
use std::io::ErrorKind;
use std::net::{SocketAddr, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::{NotificationExt, PermissionState};
use tungstenite::client::IntoClientRequest;
use tungstenite::http::HeaderValue;
use tungstenite::{Error as WsError, HandshakeError, Message};

use crate::runtime::{lock, AppState};
use crate::window::MAIN;

/// Reconnect delays, the same ladder as the web app's stream (`quotes/stream.ts`).
pub const BACKOFF_MS: [u64; 6] = [1000, 2000, 4000, 8000, 16_000, 30_000];
/// A connection that stayed open this long resets the backoff.
const STABLE_AFTER: Duration = Duration::from_secs(10);
const PING_EVERY: Duration = Duration::from_secs(25);
/// Nothing at all (not even a pong) for this long: the connection is dead.
const SILENCE_LIMIT: Duration = Duration::from_secs(75);
const POLL: Duration = Duration::from_millis(1000);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// How many recent fire keys are remembered to drop a repeated frame.
const SEEN_CAP: usize = 64;

pub fn backoff(attempt: u32) -> Duration {
    let i = (attempt as usize).min(BACKOFF_MS.len() - 1);
    Duration::from_millis(BACKOFF_MS[i])
}

/// Where the API listens right now (set by the runtime when it is ready, cleared otherwise).
#[derive(Clone, PartialEq, Eq)]
pub struct Target {
    pub port: u16,
    pub token: String,
}

/// One fired alert, as far as a notification needs it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fired {
    /// The alert log id (for logging only: SQLite reuses it after a log clear or prune).
    pub id: i64,
    /// The de-dup key: the entry's `fireId` (unique per log), else the log id as a fallback.
    pub key: String,
    pub title: String,
    pub body: String,
    /// The alert's own "desktop notification" choice (`notifyBrowser`; the web default is off).
    pub wants_native: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Frame {
    #[serde(rename = "type")]
    kind: String,
    entry: Option<Entry>,
    /// The fire id when the API puts it on the frame rather than in the entry.
    fire_id: Option<String>,
    #[serde(default)]
    notify_browser: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: i64,
    fire_id: Option<String>,
    #[serde(default)]
    alert_name: String,
    #[serde(default)]
    message: String,
}

/// The `alert.fired` frames of a text message; anything else (pongs, `alerts.changed`, junk) is
/// `None`. Title and body are what the web app shows: the alert's name and the rendered message.
pub fn parse_frame(text: &str) -> Option<Fired> {
    let frame: Frame = serde_json::from_str(text).ok()?;
    if frame.kind != "alert.fired" {
        return None;
    }
    let entry = frame.entry?;
    let title = if entry.alert_name.trim().is_empty() {
        "TickerGlass".to_string()
    } else {
        entry.alert_name
    };
    let key = entry
        .fire_id
        .or(frame.fire_id)
        .filter(|k| !k.is_empty())
        .unwrap_or_else(|| format!("id:{}", entry.id));
    Some(Fired {
        id: entry.id,
        key,
        title,
        body: entry.message,
        wants_native: frame.notify_browser,
    })
}

/// The main window as the notification rule sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowView {
    pub visible: bool,
    pub focused: bool,
    pub minimized: bool,
}

impl WindowView {
    /// Nothing known (no window yet, or it cannot be asked): treated as out of sight.
    pub const GONE: Self = Self {
        visible: false,
        focused: false,
        minimized: false,
    };
    fn in_front(self) -> bool {
        self.visible && self.focused && !self.minimized
    }
}

/// Native notification only when the user is not looking at the app (the web app's rule is "tab
/// hidden"; toasts cover the visible case), the alert asked for it and notifications are not
/// paused.
pub fn should_notify(fired: &Fired, paused: bool, window: WindowView) -> bool {
    fired.wants_native && !paused && !window.in_front()
}

/// Remembers the last few fire keys so a repeated frame notifies once.
#[derive(Default)]
pub struct Seen {
    keys: VecDeque<String>,
}

impl Seen {
    /// True the first time `key` is seen.
    pub fn first_time(&mut self, key: &str) -> bool {
        if self.keys.iter().any(|k| k == key) {
            return false;
        }
        if self.keys.len() == SEEN_CAP {
            self.keys.pop_front();
        }
        self.keys.push_back(key.to_string());
        true
    }

    /// Forgets everything (a new connection: a log clear may have reused ids since).
    pub fn clear(&mut self) {
        self.keys.clear();
    }
}

fn window_view(app: &AppHandle) -> WindowView {
    let Some(w) = app.get_webview_window(MAIN) else {
        return WindowView::GONE;
    };
    WindowView {
        visible: w.is_visible().unwrap_or(false),
        focused: w.is_focused().unwrap_or(false),
        minimized: w.is_minimized().unwrap_or(false),
    }
}

/// Starts the listener thread (once, from setup). It runs until the app is quitting.
pub fn spawn(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("alerts-ws".into())
        .spawn(move || run(&app));
    if let Err(e) = spawned {
        log::error!("cannot start the alert listener: {e}");
    }
}

fn quitting(app: &AppHandle) -> bool {
    let s = app.state::<AppState>();
    s.quitting.load(Ordering::SeqCst) || s.exit_started.load(Ordering::SeqCst)
}

fn target(app: &AppHandle) -> Option<Target> {
    lock(&app.state::<AppState>().alerts_target).clone()
}

/// Sleeps up to `total`, in short steps, returning early when quitting or the target changed.
fn nap(app: &AppHandle, total: Duration, current: &Option<Target>) {
    let end = Instant::now() + total;
    while Instant::now() < end && !quitting(app) && &target(app) == current {
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn run(app: &AppHandle) {
    let mut seen = Seen::default();
    let mut attempt: u32 = 0;
    let mut announced_down = false;
    while !quitting(app) {
        let Some(t) = target(app) else {
            attempt = 0;
            std::thread::sleep(Duration::from_millis(300));
            continue;
        };
        seen.clear();
        let started = Instant::now();
        let mut opened = false;
        let result = session(
            &t,
            &mut || quitting(app) || target(app).as_ref() != Some(&t),
            &mut || {
                opened = true;
                announced_down = false;
                log::info!("alert listener connected to /ws on port {}", t.port);
            },
            &mut |text| {
                if let Some(fired) = parse_frame(text) {
                    deliver(app, &mut seen, &fired);
                }
            },
        );
        if started.elapsed() >= STABLE_AFTER {
            attempt = 0;
        }
        match result {
            Ok(()) => log::debug!("alert listener: connection ended"),
            Err(e) if !announced_down || opened => {
                announced_down = true;
                log::warn!("alert listener: {e}");
            }
            Err(e) => log::debug!("alert listener: {e}"),
        }
        let wait = backoff(attempt);
        attempt = attempt.saturating_add(1);
        nap(app, wait, &Some(t));
    }
}

fn deliver(app: &AppHandle, seen: &mut Seen, fired: &Fired) {
    if !seen.first_time(&fired.key) {
        return;
    }
    let paused = lock(&app.state::<AppState>().prefs).pause_notifications;
    if !should_notify(fired, paused, window_view(app)) {
        log::debug!(
            "alert {} not announced natively (window, pause or alert setting)",
            fired.id
        );
        return;
    }
    if !notifications_allowed(app) {
        return;
    }
    match app
        .notification()
        .builder()
        .title(&fired.title)
        .body(&fired.body)
        .show()
    {
        Ok(()) => log::info!("notification sent for alert log entry {}", fired.id),
        Err(e) => log::warn!("cannot show the notification: {e}"),
    }
}

/// Whether the OS lets us post notifications. When it does not, says so once (info) and the
/// caller skips; the check is repeated each time, so granting it later takes effect.
pub fn notifications_allowed(app: &AppHandle) -> bool {
    static WARNED: AtomicBool = AtomicBool::new(false);
    match app.notification().permission_state() {
        Ok(PermissionState::Granted) => true,
        other => {
            if !WARNED.swap(true, Ordering::SeqCst) {
                log::info!(
                    "notifications are not allowed by the system ({}); skipping them",
                    other.map_or_else(|e| e.to_string(), |s| s.to_string())
                );
            }
            false
        }
    }
}

/// One connection: connect, subscribe, then read until it ends. `stop` is polled about once a
/// second; `on_open` runs after the subscription is sent; `on_text` gets every text frame.
fn session(
    target: &Target,
    stop: &mut dyn FnMut() -> bool,
    on_open: &mut dyn FnMut(),
    on_text: &mut dyn FnMut(&str),
) -> Result<(), String> {
    let addr: SocketAddr = ([127, 0, 0, 1], target.port).into();
    let stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT)
        .map_err(|e| format!("cannot connect: {e}"))?;
    stream
        .set_read_timeout(Some(HANDSHAKE_TIMEOUT))
        .and_then(|()| stream.set_write_timeout(Some(HANDSHAKE_TIMEOUT)))
        .and_then(|()| stream.set_nodelay(true))
        .map_err(|e| format!("cannot set up the socket: {e}"))?;
    // `Host` comes from the URL: `127.0.0.1:<port>`, which the desktop guard allows.
    let mut request = format!("ws://127.0.0.1:{}/ws", target.port)
        .into_client_request()
        .map_err(|e| format!("bad request: {e}"))?;
    let token = HeaderValue::from_str(&target.token).map_err(|_| "bad token".to_string())?;
    request.headers_mut().insert("x-tg-desktop-token", token);
    let (mut socket, _) = tungstenite::client(request, &stream).map_err(|e| match e {
        HandshakeError::Failure(e) => format!("handshake refused: {}", redact(&e)),
        HandshakeError::Interrupted(_) => "handshake timed out".to_string(),
    })?;
    stream
        .set_read_timeout(Some(POLL))
        .map_err(|e| format!("cannot set up the socket: {e}"))?;
    socket
        .send(Message::text(r#"{"op":"events","topics":["alerts"]}"#))
        .map_err(|e| format!("cannot subscribe: {e}"))?;
    on_open();

    let mut last_rx = Instant::now();
    let mut last_ping = Instant::now();
    loop {
        if stop() {
            let _ = socket.close(None);
            return Ok(());
        }
        if last_ping.elapsed() >= PING_EVERY {
            last_ping = Instant::now();
            socket
                .send(Message::text(r#"{"op":"ping"}"#))
                .map_err(|e| format!("connection lost: {e}"))?;
        }
        match socket.read() {
            Ok(Message::Text(text)) => {
                last_rx = Instant::now();
                on_text(text.as_str());
            }
            Ok(Message::Close(_)) => return Ok(()),
            Ok(_) => last_rx = Instant::now(),
            Err(WsError::Io(e))
                if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
            {
                if last_rx.elapsed() >= SILENCE_LIMIT {
                    return Err("no answer from the API, reconnecting".into());
                }
            }
            Err(WsError::ConnectionClosed | WsError::AlreadyClosed) => return Ok(()),
            Err(e) => return Err(format!("connection lost: {}", redact(&e))),
        }
    }
}

/// An error's text without anything of the request (the token header is in it for some errors).
fn redact(e: &WsError) -> String {
    match e {
        WsError::Http(resp) => format!("HTTP {}", resp.status()),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::mpsc;

    const FIRED: &str = r#"{"type":"alert.fired","topic":"alerts","entry":{"id":7,"alertId":"a1","alertName":"AAPL above 200","symbol":"AAPL","message":"AAPL crossed 200.00","read":false},"alert":{"id":"a1","status":"active"},"notifyBrowser":true}"#;

    fn fired(wants: bool) -> Fired {
        Fired {
            id: 1,
            key: "k1".into(),
            title: "t".into(),
            body: "b".into(),
            wants_native: wants,
        }
    }
    const FRONT: WindowView = WindowView {
        visible: true,
        focused: true,
        minimized: false,
    };

    #[test]
    fn parses_a_fired_frame_with_the_web_apps_wording() {
        let f = parse_frame(FIRED).unwrap();
        assert_eq!(f.id, 7);
        assert_eq!(
            f.key, "id:7",
            "no fireId in the frame: falls back to the log id"
        );
        assert_eq!(f.title, "AAPL above 200");
        assert_eq!(f.body, "AAPL crossed 200.00");
        assert!(f.wants_native);
    }

    #[test]
    fn the_fire_id_is_the_key_from_the_entry_or_the_frame() {
        let entry = r#"{"type":"alert.fired","entry":{"id":7,"fireId":"f-1","alertName":"x","message":"m"}}"#;
        assert_eq!(parse_frame(entry).unwrap().key, "f-1");
        let frame = r#"{"type":"alert.fired","fireId":"f-2","entry":{"id":7,"alertName":"x","message":"m"}}"#;
        assert_eq!(parse_frame(frame).unwrap().key, "f-2");
    }

    #[test]
    fn a_reused_log_id_with_a_new_fire_id_is_not_a_repeat() {
        let first =
            r#"{"type":"alert.fired","entry":{"id":1,"fireId":"a","alertName":"x","message":"m"}}"#;
        let again =
            r#"{"type":"alert.fired","entry":{"id":1,"fireId":"b","alertName":"x","message":"m"}}"#;
        let mut seen = Seen::default();
        assert!(seen.first_time(&parse_frame(first).unwrap().key));
        assert!(seen.first_time(&parse_frame(again).unwrap().key));
        assert!(!seen.first_time(&parse_frame(again).unwrap().key));
    }

    #[test]
    fn clearing_forgets_what_was_seen() {
        let mut seen = Seen::default();
        assert!(seen.first_time("a"));
        seen.clear();
        assert!(seen.first_time("a"));
    }

    #[test]
    fn the_native_choice_defaults_to_off_like_the_web() {
        let text = r#"{"type":"alert.fired","entry":{"id":2,"alertName":"x","message":"m"}}"#;
        assert!(!parse_frame(text).unwrap().wants_native);
    }

    #[test]
    fn a_nameless_alert_gets_the_app_name() {
        let text = r#"{"type":"alert.fired","entry":{"id":2,"alertName":" ","message":"m"},"notifyBrowser":true}"#;
        assert_eq!(parse_frame(text).unwrap().title, "TickerGlass");
    }

    #[test]
    fn other_frames_and_junk_are_ignored() {
        for text in [
            r#"{"type":"pong"}"#,
            r#"{"type":"events","topics":["alerts"]}"#,
            r#"{"type":"alerts.changed","ids":["a"],"deleted":[]}"#,
            r#"{"type":"alert.fired"}"#,
            r#"{"type":"alert.fired","entry":{"id":"x"}}"#,
            r#"{"type":"alert.fired","entry":null}"#,
            "not json",
            "",
        ] {
            assert_eq!(parse_frame(text), None, "{text}");
        }
    }

    #[test]
    fn notifies_only_when_hidden_or_unfocused_not_paused_and_asked_for() {
        assert!(
            !should_notify(&fired(true), false, FRONT),
            "in front: toast only"
        );
        assert!(should_notify(&fired(true), false, WindowView::GONE));
        assert!(should_notify(
            &fired(true),
            false,
            WindowView {
                focused: false,
                ..FRONT
            }
        ));
        assert!(should_notify(
            &fired(true),
            false,
            WindowView {
                visible: false,
                ..FRONT
            }
        ));
        assert!(should_notify(
            &fired(true),
            false,
            WindowView {
                minimized: true,
                ..FRONT
            }
        ));
        assert!(
            !should_notify(&fired(true), true, WindowView::GONE),
            "paused"
        );
        assert!(
            !should_notify(&fired(false), false, WindowView::GONE),
            "alert opted out"
        );
    }

    #[test]
    fn a_repeated_fire_key_is_dropped_and_the_memory_is_bounded() {
        let mut seen = Seen::default();
        assert!(seen.first_time("1"));
        assert!(!seen.first_time("1"));
        assert!(seen.first_time("2"));
        for id in 100..100 + SEEN_CAP {
            assert!(seen.first_time(&id.to_string()));
        }
        assert!(seen.first_time("1"), "the oldest was forgotten");
        assert!(seen.keys.len() <= SEEN_CAP);
    }

    #[test]
    fn backoff_climbs_and_stops_at_thirty_seconds() {
        let secs: Vec<u64> = (0..9).map(|n| backoff(n).as_secs()).collect();
        assert_eq!(secs, [1, 2, 4, 8, 16, 30, 30, 30, 30]);
        assert_eq!(backoff(u32::MAX).as_secs(), 30);
    }

    #[test]
    fn a_session_authenticates_subscribes_and_reads_frames() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (seen_tx, seen_rx) = mpsc::channel::<(String, Option<String>, String)>();
        let server = std::thread::spawn(move || {
            let (conn, _) = listener.accept().unwrap();
            let mut ws = tungstenite::accept_hdr(
                conn,
                |req: &tungstenite::handshake::server::Request, resp| {
                    let h = |n: &str| {
                        req.headers()
                            .get(n)
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string)
                    };
                    seen_tx
                        .send((
                            h("host").unwrap_or_default(),
                            h("x-tg-desktop-token"),
                            h("origin").unwrap_or_default(),
                        ))
                        .unwrap();
                    Ok(resp)
                },
            )
            .unwrap();
            let sub = ws.read().unwrap();
            ws.send(Message::text(r#"{"type":"pong"}"#)).unwrap();
            ws.send(Message::text(FIRED)).unwrap();
            ws.send(Message::text(FIRED)).unwrap();
            let _ = ws.close(None);
            while ws.read().is_ok() {}
            sub.into_text().unwrap().to_string()
        });
        let t = Target {
            port,
            token: "tok123".into(),
        };
        let mut texts: Vec<String> = Vec::new();
        let mut opened = false;
        let r = session(&t, &mut || false, &mut || opened = true, &mut |s| {
            texts.push(s.into())
        });
        assert_eq!(r, Ok(()));
        assert!(opened);
        let (host, token, origin) = seen_rx.recv().unwrap();
        assert_eq!(host, format!("127.0.0.1:{port}"));
        assert_eq!(token.as_deref(), Some("tok123"));
        assert_eq!(origin, "", "no Origin header");
        assert_eq!(
            server.join().unwrap(),
            r#"{"op":"events","topics":["alerts"]}"#
        );
        assert_eq!(texts.len(), 3);
        let mut dedup = Seen::default();
        let fresh: Vec<_> = texts
            .iter()
            .filter_map(|t| parse_frame(t))
            .filter(|f| dedup.first_time(&f.key))
            .collect();
        assert_eq!(fresh.len(), 1, "the repeated frame notifies once");
    }

    #[test]
    fn a_refused_connection_is_an_error_without_the_token() {
        let port = {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        let t = Target {
            port,
            token: "supersecrettoken".into(),
        };
        let e = session(&t, &mut || false, &mut || {}, &mut |_| {}).unwrap_err();
        assert!(!e.contains("supersecrettoken"), "{e}");
    }

    #[test]
    fn a_session_stops_when_asked() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (conn, _) = listener.accept().unwrap();
            let mut ws = tungstenite::accept(conn).unwrap();
            while ws.read().is_ok() {}
        });
        let t = Target {
            port,
            token: "t".into(),
        };
        let mut polls = 0;
        let r = session(
            &t,
            &mut || {
                polls += 1;
                polls > 2
            },
            &mut || {},
            &mut |_| {},
        );
        assert_eq!(r, Ok(()));
        server.join().unwrap();
    }
}
