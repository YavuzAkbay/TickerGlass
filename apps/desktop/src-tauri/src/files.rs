//! `save_file`: the web app hands over a file's bytes; the user picks where it goes in a native
//! save dialog (the dialog plugin is used from here only, it has no JS permission) and we write it.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::window::MAIN;

/// Largest backup (`.db`, `.db.gz`, `.db.gz.enc`: the server database snapshot) we accept.
pub const MAX_BACKUP_BYTES: usize = 512 * 1024 * 1024;
/// Largest of everything else (CSV, XLSX, PNG, JSON, TXT: all well under a few MB in practice).
pub const MAX_SAVE_BYTES: usize = 64 * 1024 * 1024;
/// What the web app produces (`saveFile` call sites); anything else is refused. Lowercase.
pub const ALLOWED_EXTENSIONS: &[&str] = &["json", "csv", "txt", "png", "xlsx", "db", "gz", "enc"];
const BACKUP_EXTENSIONS: &[&str] = &["db", "gz", "enc"];
const MAX_NAME_BYTES: usize = 255;
/// Header that carries the (URI-encoded) suggested file name next to the raw body.
const NAME_HEADER: &str = "x-tg-filename";

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SaveOutcome {
    Saved,
    Cancelled,
}

/// A plain file name: no path parts, no control characters, not empty, not `.`/`..`.
pub fn validate_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("the file name is empty".into());
    }
    if name.len() > MAX_NAME_BYTES {
        return Err("the file name is too long".into());
    }
    if name == "." || name == ".." || name.ends_with(['.', ' ']) {
        return Err("invalid file name".into());
    }
    if name
        .chars()
        .any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'))
    {
        return Err("the file name has characters that are not allowed".into());
    }
    // Windows device names are reserved with or without an extension (`CON`, `nul.txt`).
    let stem = name.split('.').next().unwrap_or("").trim_end();
    let upper = stem.to_ascii_uppercase();
    let reserved = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|p| {
            upper
                .strip_prefix(p)
                .is_some_and(|n| matches!(n.as_bytes(), [b'1'..=b'9']))
        });
    if reserved {
        return Err("that file name is reserved by the system".into());
    }
    Ok(name)
}

/// The lowercase extension of `name` when it is one we save, else an error.
pub fn allowed_extension(name: &str) -> Result<String, String> {
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if ALLOWED_EXTENSIONS.contains(&ext.as_str()) {
        Ok(ext)
    } else {
        Err("this kind of file cannot be saved".into())
    }
}

/// The size limit for a file with extension `ext` (from `allowed_extension`).
pub fn size_limit(ext: &str) -> usize {
    if BACKUP_EXTENSIONS.contains(&ext) {
        MAX_BACKUP_BYTES
    } else {
        MAX_SAVE_BYTES
    }
}

pub fn check_size(len: usize, ext: &str) -> Result<(), String> {
    let limit = size_limit(ext);
    if len > limit {
        Err(format!("the file is larger than {} MB", limit >> 20))
    } else {
        Ok(())
    }
}

/// One save dialog at a time: set while a dialog is open, cleared when it closes.
static DIALOG_OPEN: AtomicBool = AtomicBool::new(false);

struct DialogGuard;

impl DialogGuard {
    fn acquire() -> Result<Self, String> {
        if DIALOG_OPEN.swap(true, Ordering::SeqCst) {
            Err("busy".into())
        } else {
            Ok(Self)
        }
    }
}

impl Drop for DialogGuard {
    fn drop(&mut self) {
        DIALOG_OPEN.store(false, Ordering::SeqCst);
    }
}

fn decode_name(raw: &str) -> Result<String, String> {
    // Percent-decoding (the JS side uses encodeURIComponent so any Unicode survives a header).
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = raw
                .get(i + 1..i + 3)
                .filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or_else(|| "invalid file name encoding".to_string())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "invalid file name encoding")?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "invalid file name encoding".into())
}

/// Raw request: the body is the file, the header `x-tg-filename` the suggested name.
#[tauri::command]
pub async fn save_file(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<SaveOutcome, String> {
    if window.label() != MAIN {
        return Err("not available here".into());
    }
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file bytes as the request body".into());
    };
    let raw_name = request
        .headers()
        .get(NAME_HEADER)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "missing file name".to_string())?;
    let name = decode_name(raw_name)?;
    let name = validate_name(&name)?.to_string();
    let ext = allowed_extension(&name)?;
    check_size(bytes.len(), &ext)?;

    let guard = DialogGuard::acquire()?;
    let dialog_window = window.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard; // held until the dialog closes
        app.dialog()
            .file()
            .set_parent(&dialog_window)
            .set_file_name(&name)
            .add_filter(ext.to_ascii_uppercase(), &[ext.as_str()])
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("the save dialog failed: {e}"))?;
    let Some(picked) = picked else {
        return Ok(SaveOutcome::Cancelled);
    };
    let path = picked
        .into_path()
        .map_err(|e| format!("cannot use the chosen location: {e}"))?;
    // Written from the request's own buffer (no copy of up to hundreds of MB).
    write_file(&path, bytes)?;
    log::info!("saved a file ({} bytes)", bytes.len());
    Ok(SaveOutcome::Saved)
}

fn write_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    std::fs::write(path, bytes).map_err(|e| format!("cannot write the file: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_names_pass() {
        assert_eq!(
            validate_name("my list.layout.json"),
            Ok("my list.layout.json")
        );
        assert_eq!(validate_name("  a.csv "), Ok("a.csv"));
        assert!(validate_name("Çay – 日本.txt").is_ok());
    }

    #[test]
    fn bad_names_fail() {
        for n in [
            "", "  ", ".", "..", "a/b", "a\\b", "../x", "a\0b", "a\nb", "c:x",
        ] {
            assert!(validate_name(n).is_err(), "{n:?}");
        }
        assert!(validate_name(&"x".repeat(256)).is_err());
        assert!(validate_name(&"x".repeat(255)).is_ok());
    }

    #[test]
    fn windows_reserved_and_trailing_dot_names_fail() {
        for n in [
            "CON", "con.txt", "Prn.csv", "AUX.json", "nul.png", "COM1.txt", "lpt9.csv", "com5",
            "a.", "x.csv.", "CON .txt",
        ] {
            assert!(validate_name(n).is_err(), "{n:?}");
        }
        for n in [
            "COM0.txt",
            "COM10.txt",
            "console.txt",
            "LPT.csv",
            "a.con",
            "icon.png",
        ] {
            assert!(validate_name(n).is_ok(), "{n:?}");
        }
    }

    #[test]
    fn extension_allowlist() {
        for n in [
            "a.json",
            "a.CSV",
            "a.Txt",
            "a.png",
            "a.xlsx",
            "a.db",
            "a.db.gz",
            "a.db.gz.enc",
        ] {
            assert!(allowed_extension(n).is_ok(), "{n}");
        }
        for n in [
            "a.exe",
            "a",
            "a.sh",
            "a.html",
            ".json",
            "a.json.exe",
            "a.app",
            "a.bat",
        ] {
            assert!(allowed_extension(n).is_err(), "{n}");
        }
        assert_eq!(allowed_extension("a.PNG").unwrap(), "png");
    }

    #[test]
    fn size_caps_per_extension() {
        assert!(check_size(0, "csv").is_ok());
        assert!(check_size(MAX_SAVE_BYTES, "csv").is_ok());
        assert!(check_size(MAX_SAVE_BYTES + 1, "csv").is_err());
        assert!(check_size(MAX_SAVE_BYTES + 1, "png").is_err());
        assert!(check_size(MAX_BACKUP_BYTES, "db").is_ok());
        assert!(check_size(MAX_BACKUP_BYTES, "enc").is_ok());
        assert!(check_size(MAX_BACKUP_BYTES + 1, "gz").is_err());
    }

    #[test]
    fn only_one_dialog_at_a_time() {
        let first = DialogGuard::acquire().unwrap();
        assert_eq!(DialogGuard::acquire().err().as_deref(), Some("busy"));
        drop(first);
        assert!(DialogGuard::acquire().is_ok());
    }

    #[test]
    fn name_header_decoding() {
        assert_eq!(decode_name("a%20b%2Ec").unwrap(), "a b.c");
        assert_eq!(decode_name("%C3%87ay").unwrap(), "Çay");
        assert!(decode_name("%zz").is_err());
        assert!(decode_name("%4").is_err());
        assert!(decode_name("%FF").is_err());
        assert!(decode_name("%+4").is_err(), "no sign in the hex digits");
        assert!(decode_name("%4+").is_err());
        assert!(decode_name("%-1").is_err());
    }

    #[test]
    fn writes_bytes() {
        let dir = std::env::temp_dir().join(format!("tg-save-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("x.bin");
        write_file(&p, &[1, 2, 3]).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), vec![1, 2, 3]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
