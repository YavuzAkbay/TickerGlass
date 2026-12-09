//! A tiny size-capped log file for the sidecars' output (`api.log`, `alerts.log`): when the
//! file passes the cap it moves to `<name>.1` (one generation), so a log never grows past
//! about twice the cap. The shell's own log is handled by tauri-plugin-log.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;

pub struct RotatingLog {
    path: PathBuf,
    file: File,
    size: u64,
    max: u64,
}

impl RotatingLog {
    pub fn open(path: &Path, max: u64) -> io::Result<Self> {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir)?;
        }
        let file = OpenOptions::new().create(true).append(true).open(path)?;
        let size = file.metadata()?.len();
        Ok(Self {
            path: path.to_path_buf(),
            file,
            size,
            max,
        })
    }

    pub fn write_line(&mut self, line: &str) -> io::Result<()> {
        if self.size >= self.max {
            self.rotate()?;
        }
        let mut buf = Vec::with_capacity(line.len() + 1);
        buf.extend_from_slice(line.as_bytes());
        buf.push(b'\n');
        self.file.write_all(&buf)?;
        self.size += buf.len() as u64;
        Ok(())
    }

    fn rotate(&mut self) -> io::Result<()> {
        let mut old = self.path.clone().into_os_string();
        old.push(".1");
        fs::rename(&self.path, PathBuf::from(old))?;
        self.file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        self.size = 0;
        Ok(())
    }
}

/// Replaces every secret in `line` with `***`, so a token can never reach a log file.
pub fn redact(line: &str, secrets: &[String]) -> String {
    let mut out = line.to_string();
    for s in secrets.iter().filter(|s| s.len() >= 8) {
        out = out.replace(s.as_str(), "***");
    }
    out
}

#[cfg(test)]
pub mod testutil {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// A unique temp directory removed on drop (no `tempfile` dependency).
    pub struct TempDir(pub PathBuf);

    impl TempDir {
        pub fn new(tag: &str) -> Self {
            static N: AtomicU32 = AtomicU32::new(0);
            let p = std::env::temp_dir().join(format!(
                "tg-desktop-test-{}-{}-{}",
                tag,
                std::process::id(),
                N.fetch_add(1, Ordering::SeqCst)
            ));
            std::fs::create_dir_all(&p).expect("create temp dir");
            Self(p)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testutil::TempDir;
    use super::*;

    #[test]
    fn rotates_past_the_cap_and_keeps_one_generation() {
        let dir = TempDir::new("log");
        let path = dir.0.join("api.log");
        let mut log = RotatingLog::open(&path, 20).unwrap();
        for i in 0..10 {
            log.write_line(&format!("line number {i}")).unwrap();
        }
        assert!(path.exists());
        assert!(dir.0.join("api.log.1").exists());
        assert!(!dir.0.join("api.log.2").exists());
        assert!(fs::metadata(&path).unwrap().len() <= 20 + 20);
    }

    #[test]
    fn reopening_appends_and_counts_existing_bytes() {
        let dir = TempDir::new("log");
        let path = dir.0.join("a.log");
        RotatingLog::open(&path, 1000)
            .unwrap()
            .write_line("first")
            .unwrap();
        let mut again = RotatingLog::open(&path, 1000).unwrap();
        again.write_line("second").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "first\nsecond\n");
    }

    #[test]
    fn redacts_secrets_but_not_short_noise() {
        let secrets = vec!["abcdef0123456789".to_string(), "x".to_string()];
        assert_eq!(
            redact("t=abcdef0123456789 x marks", &secrets),
            "t=*** x marks"
        );
    }
}
