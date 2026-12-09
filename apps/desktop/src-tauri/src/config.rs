//! App configuration persisted in the data directory, the per-launch/persistent secrets and the
//! port choice. Everything here is plain std so it is unit-testable.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};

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

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    /// The port to try first on every launch (default [`PREFERRED_PORT`]). Never overwritten by
    /// a fallback port: that one is transient. Older versions stored the port that last worked
    /// in `port`; that field is ignored (and dropped on the next save), so a remembered fallback
    /// port cannot stick.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preferred_port: Option<u16>,
    /// The app version that last started successfully (drives backup-before-migration).
    pub last_version: Option<String>,
}

impl AppConfig {
    /// A missing file is the first launch; an unreadable or corrupt one is logged and replaced
    /// by the defaults (the file is only a cache of preferences, never user data).
    pub fn load(path: &Path) -> Self {
        match fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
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
            preferred_port: Some(47821),
            last_version: Some("0.4.2".into()),
        };
        cfg.save(&path).unwrap();
        assert_eq!(AppConfig::load(&path), cfg);
        fs::write(&path, "{ not json").unwrap();
        assert_eq!(AppConfig::load(&path), AppConfig::default());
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
