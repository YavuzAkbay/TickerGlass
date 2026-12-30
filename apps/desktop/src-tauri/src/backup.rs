//! Backup of the database before the first start of a new app version (the API's migrations run
//! at startup and there is no downgrade). Uses SQLite's online backup API, which is consistent
//! even for a database in WAL mode, and verifies the copy with `PRAGMA quick_check`.
//!
//! If the new version fails to start and the user retries, the recent copy for the same
//! `from -> to` pair (taken before any migration touched the database) is kept instead of adding
//! copies of a half-migrated file. The same update later (after a downgrade, or
//! [`RETRY_WINDOW`] on) gets a new copy: the database may hold weeks of new data. Pruning only compares
//! backups with the same from-version and never deletes the oldest of them.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{backup::Backup, Connection, OpenFlags};

/// Backups kept per from-version (the oldest plus the newest ones).
const KEEP_PER_FROM: usize = 3;
/// Cap over all from-versions; unprotected (non-oldest) copies go first.
const KEEP_TOTAL: usize = 10;
/// How long a copy counts as belonging to the update that is being retried.
const RETRY_WINDOW: Duration = Duration::from_secs(24 * 60 * 60);
const PREFIX: &str = "pre-update-";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackupOutcome {
    Created(PathBuf),
    /// A recent copy for the same from/to versions is there: it is kept as is.
    AlreadyExists(PathBuf),
}

/// True when the database exists and was last started by a different version.
pub fn needs_backup(last_version: Option<&str>, current: &str, db_exists: bool) -> bool {
    db_exists && last_version != Some(current)
}

/// Copies `db` to `<backups_dir>/pre-update-<from>-to-<to>-<unix ts>.db` (unless that pair has a
/// copy that is still current, see [`current_copy`]), checks it, and prunes old copies.
pub fn backup_database(
    db: &Path,
    backups_dir: &Path,
    from: Option<&str>,
    to: &str,
) -> Result<BackupOutcome, String> {
    crate::config::ensure_private_dir(backups_dir)
        .map_err(|e| format!("cannot create {}: {e}", backups_dir.display()))?;
    let from = sanitize(from.unwrap_or("unknown"));
    let to = sanitize(to);
    let entries = list(backups_dir).map_err(|e| format!("cannot list the backups: {e}"))?;
    if let Some(existing) = current_copy(&entries, &from, &to, SystemTime::now()) {
        return Ok(BackupOutcome::AlreadyExists(existing.path.clone()));
    }
    let mut ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Never write over a copy made within the same second.
    let (name, dest) = loop {
        let name = format!("{PREFIX}{from}-to-{to}-{ts}.db");
        let dest = backups_dir.join(&name);
        if !dest.exists() {
            break (name, dest);
        }
        ts += 1;
    };
    let tmp = backups_dir.join(format!("{name}.part"));
    let made = copy_with_backup_api(db, &tmp)
        .and_then(|()| quick_check(&tmp))
        .map_err(|e| format!("backup of {} failed: {e}", db.display()));
    if let Err(e) = made {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    restrict(&tmp);
    fs::rename(&tmp, &dest).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("cannot finish {}: {e}", dest.display())
    })?;
    // The backup itself is good; failing to tidy up must not block the update.
    if let Err(e) = prune(backups_dir, &from) {
        log::warn!("cannot prune old backups: {e}");
    }
    Ok(BackupOutcome::Created(dest))
}

/// The newest copy of the `from -> to` pair, if it still stands for an immediate retry: made
/// less than [`RETRY_WINDOW`] ago, with no copy of another pair since (that would mean another
/// version, e.g. the downgraded one, has run and started an update of its own).
fn current_copy<'a>(
    entries: &'a [Entry],
    from: &str,
    to: &str,
    now: SystemTime,
) -> Option<&'a Entry> {
    let same_pair = |b: &&Entry| b.from == from && b.to == to;
    let newest = entries
        .iter()
        .filter(same_pair)
        .max_by_key(|b| b.modified)?;
    // A time slightly ahead of the clock (coarse file times) is recent too.
    let age = now
        .duration_since(newest.modified)
        .unwrap_or_else(|ahead| ahead.duration());
    let overtaken = entries
        .iter()
        .any(|b| !same_pair(&b) && b.modified > newest.modified);
    (age < RETRY_WINDOW && !overtaken).then_some(newest)
}

fn sanitize(v: &str) -> String {
    v.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn restrict(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(e) = fs::set_permissions(path, fs::Permissions::from_mode(0o600)) {
            log::warn!("cannot restrict {}: {e}", path.display());
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

fn copy_with_backup_api(src: &Path, dest: &Path) -> Result<(), rusqlite::Error> {
    let src = Connection::open_with_flags(src, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut dst = Connection::open(dest)?;
    {
        let backup = Backup::new(&src, &mut dst)?;
        backup.run_to_completion(256, Duration::from_millis(5), None)?;
    }
    // The copy inherits WAL mode; a single self-contained file (no -wal/-shm beside it) is what
    // a restore wants.
    dst.pragma_update(None, "journal_mode", "DELETE")?;
    Ok(())
}

/// `PRAGMA quick_check` on the copy: anything but a single `ok` row is a failed backup.
fn quick_check(path: &Path) -> Result<(), rusqlite::Error> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut stmt = conn.prepare("PRAGMA quick_check")?;
    let rows: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<Result<_, _>>()?;
    if rows.len() == 1 && rows[0] == "ok" {
        Ok(())
    } else {
        Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
            Some(format!("quick_check: {}", rows.join("; "))),
        ))
    }
}

struct Entry {
    path: PathBuf,
    from: String,
    to: String,
    modified: SystemTime,
}

/// `pre-update-<from>-to-<to>-<digits>.db` files in `dir`.
fn list(dir: &Path) -> io::Result<Vec<Entry>> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let Some(stem) = name
            .strip_prefix(PREFIX)
            .and_then(|n| n.strip_suffix(".db"))
        else {
            continue;
        };
        let Some((rest, ts)) = stem.rsplit_once('-') else {
            continue;
        };
        if ts.is_empty() || !ts.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Some((from, to)) = rest.split_once("-to-") else {
            continue;
        };
        out.push(Entry {
            path: entry.path(),
            from: from.to_string(),
            to: to.to_string(),
            modified: entry.metadata()?.modified()?,
        });
    }
    Ok(out)
}

/// Within the backups of `from`: keep the oldest (the pre-migration copy of the oldest data) and
/// the newest ones, [`KEEP_PER_FROM`] in all. Then, if more than [`KEEP_TOTAL`] files remain,
/// drop the oldest unprotected ones first, protected ones only as a last resort.
fn prune(dir: &Path, from: &str) -> io::Result<()> {
    let mut all = list(dir)?;
    all.sort_by(|a, b| {
        a.modified
            .cmp(&b.modified)
            .then_with(|| a.path.cmp(&b.path))
    });
    let mut doomed: Vec<PathBuf> = Vec::new();
    let same: Vec<usize> = (0..all.len()).filter(|i| all[*i].from == from).collect();
    if same.len() > KEEP_PER_FROM {
        // sorted oldest first: index 0 is protected, the last KEEP_PER_FROM - 1 are the newest
        let cut = same.len() - (KEEP_PER_FROM - 1);
        doomed.extend(same[1..cut].iter().map(|i| all[*i].path.clone()));
    }
    let mut left: Vec<&Entry> = all.iter().filter(|e| !doomed.contains(&e.path)).collect();
    if left.len() > KEEP_TOTAL {
        let protected = |e: &Entry| {
            all.iter()
                .find(|o| o.from == e.from)
                .is_some_and(|oldest| oldest.path == e.path)
        };
        left.sort_by_key(|e| (protected(e), e.modified));
        let extra = left.len() - KEEP_TOTAL;
        doomed.extend(left.iter().take(extra).map(|e| e.path.clone()));
    }
    for path in doomed {
        fs::remove_file(path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::logs::testutil::TempDir;

    fn make_db(path: &Path) {
        let c = Connection::open(path).unwrap();
        c.pragma_update(None, "journal_mode", "WAL").unwrap();
        c.execute_batch("CREATE TABLE t(x INTEGER); INSERT INTO t VALUES (42);")
            .unwrap();
        // The connection stays open while the file is backed up: data may still sit in the WAL.
        std::mem::forget(c);
    }

    fn created(o: BackupOutcome) -> PathBuf {
        match o {
            BackupOutcome::Created(p) => p,
            other => panic!("expected a new backup, got {other:?}"),
        }
    }

    fn touch(dir: &Path, name: &str, secs: u64) {
        let p = dir.join(name);
        fs::write(&p, "x").unwrap();
        fs::File::options()
            .write(true)
            .open(&p)
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(secs))
            .unwrap();
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    #[test]
    fn decides_when_to_back_up() {
        assert!(needs_backup(None, "0.4.2", true));
        assert!(needs_backup(Some("0.4.1"), "0.4.2", true));
        assert!(!needs_backup(Some("0.4.2"), "0.4.2", true));
        assert!(!needs_backup(None, "0.4.2", false));
    }

    #[test]
    fn backs_up_a_wal_database_consistently() {
        let dir = TempDir::new("bak");
        let db = dir.0.join("tickerglass.db");
        make_db(&db);
        let out =
            created(backup_database(&db, &dir.0.join("backups"), Some("0.4.1"), "0.4.2").unwrap());
        let name = out.file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.starts_with("pre-update-0.4.1-to-0.4.2-"), "{name}");
        let copy = Connection::open(&out).unwrap();
        let x: i64 = copy.query_row("SELECT x FROM t", [], |r| r.get(0)).unwrap();
        assert_eq!(x, 42);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&out).unwrap().permissions().mode() & 0o777,
                0o600
            );
            let m = fs::metadata(dir.0.join("backups")).unwrap();
            assert_eq!(m.permissions().mode() & 0o777, 0o700);
        }
    }

    #[test]
    fn a_second_attempt_for_the_same_versions_keeps_the_first_backup() {
        let dir = TempDir::new("bak");
        let db = dir.0.join("tickerglass.db");
        make_db(&db);
        let backups = dir.0.join("backups");
        let first = created(backup_database(&db, &backups, Some("0.4.1"), "0.4.2").unwrap());
        // The failed launch half-migrated the database in the meantime.
        Connection::open(&db)
            .unwrap()
            .execute_batch("INSERT INTO t VALUES (99);")
            .unwrap();
        for _ in 0..5 {
            let again = backup_database(&db, &backups, Some("0.4.1"), "0.4.2").unwrap();
            assert_eq!(again, BackupOutcome::AlreadyExists(first.clone()));
        }
        assert_eq!(names(&backups).len(), 1);
        let copy = Connection::open(&first).unwrap();
        let n: i64 = copy
            .query_row("SELECT count(*) FROM t", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1, "still the pre-migration data");
        // A different target version is a new pair.
        assert!(matches!(
            backup_database(&db, &backups, Some("0.4.1"), "0.4.3").unwrap(),
            BackupOutcome::Created(_)
        ));
    }

    #[test]
    fn a_pair_is_not_confused_with_a_longer_version() {
        let dir = TempDir::new("bak");
        let db = dir.0.join("tickerglass.db");
        make_db(&db);
        let backups = dir.0.join("backups");
        touch(
            &backups_dir(&backups),
            "pre-update-0.4.1-to-0.4.2-1-111.db",
            5,
        );
        assert!(matches!(
            backup_database(&db, &backups, Some("0.4.1"), "0.4.2").unwrap(),
            BackupOutcome::Created(_)
        ));
    }

    #[test]
    fn the_same_update_weeks_later_makes_a_fresh_backup() {
        let dir = TempDir::new("bak");
        let db = dir.0.join("tickerglass.db");
        make_db(&db);
        let backups = backups_dir(&dir.0.join("backups"));
        // The copy of the first time this update ran; then a downgrade and weeks of use.
        let weeks_ago = SystemTime::now() - Duration::from_secs(21 * 24 * 60 * 60);
        let old = "pre-update-0.4.1-to-0.4.2-111.db";
        touch(&backups, old, 0);
        set_time(&backups.join(old), weeks_ago);
        let fresh = created(backup_database(&db, &backups, Some("0.4.1"), "0.4.2").unwrap());
        assert_eq!(names(&backups).len(), 2);
        assert!(backups.join(old).exists());
        // An immediate retry keeps the fresh one.
        assert_eq!(
            backup_database(&db, &backups, Some("0.4.1"), "0.4.2").unwrap(),
            BackupOutcome::AlreadyExists(fresh)
        );
    }

    #[test]
    fn a_downgrade_in_between_makes_the_copy_stale_at_once() {
        let dir = TempDir::new("bak");
        let db = dir.0.join("tickerglass.db");
        make_db(&db);
        let backups = backups_dir(&dir.0.join("backups"));
        let now = SystemTime::now();
        for (name, age) in [
            ("pre-update-0.4.1-to-0.4.2-111.db", 120),
            // Made when 0.4.1 was started again after 0.4.2.
            ("pre-update-0.4.2-to-0.4.1-222.db", 60),
        ] {
            touch(&backups, name, 0);
            set_time(&backups.join(name), now - Duration::from_secs(age));
        }
        created(backup_database(&db, &backups, Some("0.4.1"), "0.4.2").unwrap());
        assert_eq!(names(&backups).len(), 3);
    }

    #[test]
    fn a_crash_loop_neither_piles_up_copies_nor_loses_the_good_ones() {
        let dir = TempDir::new("bak");
        let db = dir.0.join("tickerglass.db");
        make_db(&db);
        let backups = backups_dir(&dir.0.join("backups"));
        let original = "pre-update-0.4.1-to-0.4.2-111.db";
        touch(&backups, original, 1_000);
        let fresh = created(backup_database(&db, &backups, Some("0.4.1"), "0.4.2").unwrap());
        for i in 0..10 {
            // Each failed launch leaves the database different.
            Connection::open(&db)
                .unwrap()
                .execute("INSERT INTO t VALUES (?1)", [i])
                .unwrap();
            assert_eq!(
                backup_database(&db, &backups, Some("0.4.1"), "0.4.2").unwrap(),
                BackupOutcome::AlreadyExists(fresh.clone())
            );
        }
        assert_eq!(names(&backups).len(), 2);
        assert!(backups.join(original).exists() && fresh.exists());
    }

    fn set_time(path: &Path, to: SystemTime) {
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(to)
            .unwrap();
    }

    fn backups_dir(p: &Path) -> PathBuf {
        fs::create_dir_all(p).unwrap();
        p.to_path_buf()
    }

    #[test]
    fn quick_check_accepts_a_database_and_rejects_garbage() {
        let dir = TempDir::new("bak");
        let good = dir.0.join("good.db");
        make_db(&good);
        quick_check(&good).unwrap();
        let bad = dir.0.join("bad.db");
        fs::write(&bad, vec![0xAB; 8192]).unwrap();
        assert!(quick_check(&bad).is_err());
    }

    #[test]
    fn a_corrupt_database_fails_the_backup_and_leaves_no_files() {
        let dir = TempDir::new("bak");
        let db = dir.0.join("tickerglass.db");
        fs::write(&db, vec![0xAB; 8192]).unwrap();
        let backups = dir.0.join("backups");
        let err = backup_database(&db, &backups, Some("0.4.1"), "0.4.2").unwrap_err();
        assert!(err.contains("failed"), "{err}");
        assert!(names(&backups).is_empty());
    }

    #[test]
    fn prune_keeps_the_oldest_and_the_newest_of_the_same_from_version() {
        let dir = TempDir::new("bak");
        let b = backups_dir(&dir.0.join("backups"));
        for (i, to) in ["a", "b", "c", "d", "e"].iter().enumerate() {
            touch(
                &b,
                &format!("pre-update-1.0-to-{to}-{i}.db"),
                1_000 + i as u64,
            );
        }
        touch(&b, "pre-update-0.9-to-1.0-7.db", 10);
        touch(&b, "unrelated.db", 1);
        prune(&b, "1.0").unwrap();
        assert_eq!(
            names(&b),
            vec![
                "pre-update-0.9-to-1.0-7.db",
                "pre-update-1.0-to-a-0.db",
                "pre-update-1.0-to-d-3.db",
                "pre-update-1.0-to-e-4.db",
                "unrelated.db"
            ]
        );
    }

    #[test]
    fn prune_never_touches_other_from_versions_below_the_total_cap() {
        let dir = TempDir::new("bak");
        let b = backups_dir(&dir.0.join("backups"));
        for i in 0..6 {
            touch(
                &b,
                &format!("pre-update-0.{i}-to-0.{}-{i}.db", i + 1),
                100 + i,
            );
        }
        prune(&b, "0.5").unwrap();
        assert_eq!(names(&b).len(), 6);
    }

    #[test]
    fn prune_total_cap_drops_unprotected_copies_first() {
        let dir = TempDir::new("bak");
        let b = backups_dir(&dir.0.join("backups"));
        // 3 from-versions x 4 copies would be pruned per version; here: 12 versions, 1 copy each
        // is all protected, so the cap falls back to the oldest protected ones.
        for i in 0..12 {
            touch(&b, &format!("pre-update-v{i}-to-w-{i}.db"), 100 + i);
        }
        prune(&b, "v11").unwrap();
        let left = names(&b);
        assert_eq!(left.len(), KEEP_TOTAL);
        assert!(!left.contains(&"pre-update-v0-to-w-0.db".to_string()));
        assert!(left.contains(&"pre-update-v11-to-w-11.db".to_string()));
    }

    #[test]
    fn a_missing_database_is_an_error_not_a_panic() {
        let dir = TempDir::new("bak");
        let err = backup_database(&dir.0.join("nope.db"), &dir.0.join("b"), None, "1").unwrap_err();
        assert!(err.contains("failed"), "{err}");
        assert!(fs::read_dir(dir.0.join("b")).unwrap().next().is_none());
    }
}
