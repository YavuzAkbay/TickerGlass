//! App configuration persisted in the data directory, the per-launch/persistent secrets and the
//! port choice. Everything here is plain std so it is unit-testable.

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

/// The port the app tries first. The webview origin includes the port, so a fixed port keeps
/// `localStorage` (layouts, settings) across launches.
pub const PREFERRED_PORT: u16 = 47821;

/// Where the shell keeps its files.
#[derive(Debug, Clone)]
pub struct Paths {
    pub data_dir: PathBuf,
    pub log_dir: PathBuf,
}

impl Paths {
    pub fn db_file(&self) -> PathBuf {
        self.data_dir.join("tickerglass.db")
    }
    pub fn config_file(&self) -> PathBuf {
        self.data_dir.join("desktop.json")
    }
    pub fn alerts_token_file(&self) -> PathBuf {
        self.data_dir.join(".alerts_token")
    }
    pub fn run_dir(&self) -> PathBuf {
        self.data_dir.join("run")
    }
    pub fn backups_dir(&self) -> PathBuf {
        self.data_dir.join("backups")
    }
}

/// What the user can change in Settings → Desktop (start at login is the OS's own state: the
/// login item, not stored here).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopPrefs {
    /// Closing the window hides it to the menu bar and keeps the services (and alerts) running.
    pub keep_running_in_background: bool,
    /// Alert notifications from the background listener are muted (the app still evaluates).
    pub pause_notifications: bool,
    /// The one-time "still running in the menu bar" notification has been shown.
    pub background_hint_shown: bool,
}

impl Default for DesktopPrefs {
    fn default() -> Self {
        Self {
            keep_running_in_background: true,
            pause_notifications: false,
            background_hint_shown: false,
        }
    }
}

/// Where the app's data and server live.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// The bundled API and alerts service run on this computer (the recommended way).
    Local,
    /// The window shows an existing self-hosted server (`AppConfig::server_url`).
    Remote,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Local => "local",
            Mode::Remote => "remote",
        }
    }
}

/// An unknown `mode` (a newer or hand-edited file) reads as "not chosen" instead of discarding
/// the whole file, so the chooser asks again and the preferences survive.
fn lenient_mode<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Mode>, D::Error> {
    let v = serde_json::Value::deserialize(d)?;
    Ok(serde_json::from_value(v).ok())
}

/// Whether the file has a `mode` that is neither absent/null nor a known mode.
fn mode_is_unreadable(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|v| v.get("mode").cloned())
        .is_some_and(|m| !m.is_null() && serde_json::from_value::<Mode>(m).is_err())
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    /// Chosen in the first-run chooser; `None` until then (see `mode::startup`).
    #[serde(
        deserialize_with = "lenient_mode",
        skip_serializing_if = "Option::is_none"
    )]
    pub mode: Option<Mode>,
    /// The origin of the self-hosted server (`https://host[:port]`). Kept when the user switches
    /// back to local so the chooser can offer it again.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_url: Option<String>,
    /// A `mode` value is present but not one this version knows (a newer or hand-edited file):
    /// not saved, set by `load`; `mode::startup` asks instead of guessing.
    #[serde(skip)]
    pub mode_unreadable: bool,
    /// Hosts the user allowed the window to open when the server sent it there (single sign-on),
    /// per server origin. Anything else off the server's host asks first.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub approved_hosts: BTreeMap<String, Vec<String>>,
    /// The port to try first on every launch (default [`PREFERRED_PORT`]). Never overwritten by
    /// a fallback port: that one is transient. Older versions stored the port that last worked
    /// in `port`; that field is ignored (and dropped on the next save), so a remembered fallback
    /// port cannot stick.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preferred_port: Option<u16>,
    /// The app version that last started successfully (drives backup-before-migration).
    pub last_version: Option<String>,
    #[serde(flatten)]
    pub prefs: DesktopPrefs,
}

/// Serialises read-modify-write of `desktop.json` (the boot thread, the settings command and
/// the tray all save it).
static CONFIG_LOCK: Mutex<()> = Mutex::new(());

impl AppConfig {
    /// Loads the file fresh, applies `change` and saves, so one writer never overwrites what
    /// another saved a moment ago.
    pub fn update(path: &Path, change: impl FnOnce(&mut Self)) -> io::Result<Self> {
        let _guard = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut cfg = Self::load(path);
        change(&mut cfg);
        cfg.save(path)?;
        Ok(cfg)
    }

    /// A missing file is the first launch; an unreadable or corrupt one is logged and replaced
    /// by the defaults (the file is only a cache of preferences, never user data).
    pub fn load(path: &Path) -> Self {
        match fs::read_to_string(path) {
            Ok(text) => serde_json::from_str::<Self>(&text)
                .map(|mut cfg| {
                    cfg.mode_unreadable = cfg.mode.is_none() && mode_is_unreadable(&text);
                    cfg
                })
                .unwrap_or_else(|e| {
                    log::warn!("ignoring corrupt {}: {e}", path.display());
                    Self::default()
                }),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Self::default(),
            Err(e) => {
                log::warn!("cannot read {}: {e}", path.display());
                Self::default()
            }
        }
    }

    pub fn save(&self, path: &Path) -> io::Result<()> {
        let json = serde_json::to_string_pretty(self).map_err(io::Error::other)?;
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, json)?;
        fs::rename(&tmp, path)
    }
}

/// `n` random bytes from the OS as lowercase hex.
pub fn random_hex(n: usize) -> io::Result<String> {
    let mut buf = vec![0u8; n];
    getrandom::fill(&mut buf).map_err(|e| io::Error::other(format!("no random bytes: {e}")))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

/// The alerts service's credential for the API: generated once, kept in `path` (mode 0600).
pub fn load_or_create_alerts_token(path: &Path) -> io::Result<String> {
    if let Ok(text) = fs::read_to_string(path) {
        let token = text.trim().to_string();
        if token.len() >= 32 && token.bytes().all(|b| b.is_ascii_alphanumeric()) {
            restrict(path)?;
            return Ok(token);
        }
        log::warn!("the alerts token file is invalid, creating a new one");
        fs::remove_file(path)?;
    }
    let token = random_hex(32)?;
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(path)?;
    file.write_all(token.as_bytes())?;
    Ok(token)
}

fn restrict(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

pub fn port_is_free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// Creates `path` (and parents) and, on Unix, restricts it to the owner (0700): it holds the
/// database, backups and pid files.
pub fn ensure_private_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// What to ask the API to bind.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PortPlan {
    /// The preferred port, free right now.
    Fixed(u16),
    /// That port is taken: let the OS choose (`API_PORT=0`) for this launch only; the next
    /// launch tries the preferred port again.
    Fallback { wanted: u16 },
}

/// The port to try first: the configured one when it is unprivileged, else the default.
pub fn wanted_port(preferred: Option<u16>) -> u16 {
    preferred.filter(|p| *p >= 1024).unwrap_or(PREFERRED_PORT)
}

pub fn plan_port(preferred: Option<u16>, is_free: impl Fn(u16) -> bool) -> PortPlan {
    let wanted = wanted_port(preferred);
    if is_free(wanted) {
        PortPlan::Fixed(wanted)
    } else {
        PortPlan::Fallback { wanted }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::logs::testutil::TempDir;

    #[test]
    fn uses_the_preferred_port_on_first_launch() {
        assert_eq!(plan_port(None, |_| true), PortPlan::Fixed(PREFERRED_PORT));
    }

    #[test]
    fn uses_a_configured_preferred_port() {
        assert_eq!(plan_port(Some(50000), |_| true), PortPlan::Fixed(50000));
    }

    #[test]
    fn falls_back_when_the_port_is_busy() {
        assert_eq!(
            plan_port(None, |_| false),
            PortPlan::Fallback {
                wanted: PREFERRED_PORT
            }
        );
        assert_eq!(
            plan_port(Some(50000), |p| p != 50000),
            PortPlan::Fallback { wanted: 50000 }
        );
    }

    #[test]
    fn ignores_a_privileged_remembered_port() {
        assert_eq!(
            plan_port(Some(80), |_| true),
            PortPlan::Fixed(PREFERRED_PORT)
        );
    }

    #[test]
    fn config_round_trips_and_tolerates_junk() {
        let dir = TempDir::new("cfg");
        let path = dir.0.join("desktop.json");
        assert_eq!(AppConfig::load(&path), AppConfig::default());
        let cfg = AppConfig {
            mode: Some(Mode::Remote),
            server_url: Some("https://nas.local:8443".into()),
            mode_unreadable: false,
            approved_hosts: BTreeMap::from([(
                "https://nas.local:8443".to_string(),
                vec!["sso.example.com".to_string()],
            )]),
            preferred_port: Some(47821),
            last_version: Some("0.4.2".into()),
            prefs: DesktopPrefs {
                keep_running_in_background: false,
                pause_notifications: true,
                background_hint_shown: true,
            },
        };
        cfg.save(&path).unwrap();
        assert_eq!(AppConfig::load(&path), cfg);
        fs::write(&path, "{ not json").unwrap();
        assert_eq!(AppConfig::load(&path), AppConfig::default());
    }

    #[test]
    fn an_unknown_mode_reads_as_not_chosen_and_keeps_the_rest() {
        let dir = TempDir::new("cfg");
        let path = dir.0.join("desktop.json");
        fs::write(
            &path,
            r#"{"mode": "hybrid", "pauseNotifications": true, "serverUrl": "https://a.example"}"#,
        )
        .unwrap();
        let cfg = AppConfig::load(&path);
        assert_eq!(cfg.mode, None);
        assert!(
            cfg.mode_unreadable,
            "an unknown mode is not the same as no mode"
        );
        assert!(cfg.prefs.pause_notifications);
        fs::write(&path, r#"{"mode": "remote"}"#).unwrap();
        assert_eq!(AppConfig::load(&path).mode, Some(Mode::Remote));
        assert!(!AppConfig::load(&path).mode_unreadable);
        fs::write(&path, r#"{"mode": 7}"#).unwrap();
        let cfg = AppConfig::load(&path);
        assert_eq!(cfg.mode, None);
        assert!(cfg.mode_unreadable);
        for absent in [r#"{}"#, r#"{"mode": null}"#] {
            fs::write(&path, absent).unwrap();
            assert!(!AppConfig::load(&path).mode_unreadable, "{absent}");
        }
    }

    #[test]
    fn a_legacy_port_field_is_ignored_and_dropped_on_save() {
        let dir = TempDir::new("cfg");
        let path = dir.0.join("desktop.json");
        // Written by an older build: the port that "last worked" (here a fallback port).
        fs::write(&path, r#"{"port": 50123, "lastVersion": "0.4.1"}"#).unwrap();
        let cfg = AppConfig::load(&path);
        assert_eq!(cfg.preferred_port, None);
        assert_eq!(cfg.last_version.as_deref(), Some("0.4.1"));
        assert_eq!(
            plan_port(cfg.preferred_port, |_| true),
            PortPlan::Fixed(PREFERRED_PORT)
        );
        cfg.save(&path).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(!text.contains("\"port\""), "{text}");
    }

    #[test]
    fn prefs_default_when_the_file_predates_them() {
        let dir = TempDir::new("cfg");
        let path = dir.0.join("desktop.json");
        // Written by Phase 2/3 builds: no preference fields at all.
        fs::write(&path, r#"{"preferredPort": 50000, "lastVersion": "0.4.2"}"#).unwrap();
        let cfg = AppConfig::load(&path);
        assert_eq!(cfg.preferred_port, Some(50000));
        assert_eq!(cfg.last_version.as_deref(), Some("0.4.2"));
        assert_eq!(cfg.prefs, DesktopPrefs::default());
        assert!(cfg.prefs.keep_running_in_background);
        assert!(!cfg.prefs.pause_notifications);
        // One field set, the others keep their defaults (not zero values).
        fs::write(&path, r#"{"pauseNotifications": true}"#).unwrap();
        let cfg = AppConfig::load(&path);
        assert!(cfg.prefs.pause_notifications);
        assert!(cfg.prefs.keep_running_in_background);
    }

    #[test]
    fn update_keeps_other_fields_and_other_writers_changes() {
        let dir = TempDir::new("cfg");
        let path = dir.0.join("desktop.json");
        AppConfig::update(&path, |c| c.last_version = Some("0.4.2".into())).unwrap();
        AppConfig::update(&path, |c| c.prefs.pause_notifications = true).unwrap();
        // A boot that only knows `last_version` must not undo the preference.
        AppConfig::update(&path, |c| c.last_version = Some("0.5.0".into())).unwrap();
        let cfg = AppConfig::load(&path);
        assert_eq!(cfg.last_version.as_deref(), Some("0.5.0"));
        assert!(cfg.prefs.pause_notifications);
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"keepRunningInBackground\": true"), "{text}");
    }

    #[test]
    fn a_fallback_launch_leaves_the_preferred_port_alone() {
        // The runtime only ever saves `last_version`; the plan for the next launch is unchanged.
        let cfg = AppConfig::default();
        assert!(matches!(
            plan_port(cfg.preferred_port, |_| false),
            PortPlan::Fallback { .. }
        ));
        assert_eq!(
            plan_port(cfg.preferred_port, |_| true),
            PortPlan::Fixed(PREFERRED_PORT)
        );
    }

    #[cfg(unix)]
    #[test]
    fn private_dirs_are_mode_0700() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("priv");
        let d = dir.0.join("a").join("b");
        ensure_private_dir(&d).unwrap();
        ensure_private_dir(&d).unwrap();
        assert_eq!(
            fs::metadata(&d).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }

    #[test]
    fn random_hex_has_the_right_shape_and_differs() {
        let a = random_hex(32).unwrap();
        let b = random_hex(32).unwrap();
        assert_eq!(a.len(), 64);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn alerts_token_is_created_once_with_mode_0600() {
        let dir = TempDir::new("tok");
        let path = dir.0.join(".alerts_token");
        let first = load_or_create_alerts_token(&path).unwrap();
        assert_eq!(first.len(), 64);
        assert_eq!(load_or_create_alerts_token(&path).unwrap(), first);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn a_short_token_file_is_replaced() {
        let dir = TempDir::new("tok");
        let path = dir.0.join(".alerts_token");
        fs::write(&path, "short").unwrap();
        let token = load_or_create_alerts_token(&path).unwrap();
        assert_eq!(token.len(), 64);
        assert_eq!(fs::read_to_string(&path).unwrap(), token);
    }
}
