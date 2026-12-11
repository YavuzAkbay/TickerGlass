//! Cleanup of sidecars left behind by a shell that was killed (SIGKILL, crash, power loss).
//!
//! The sidecars also stop by themselves when the shell dies (their stdin pipe closes, see
//! `sidecars/launcher.py` and `alerts-launch.mjs`), so this is the second line of defence. Each
//! running sidecar has a pid file in the run directory. On launch a recorded pid is killed only
//! if the process behind it is really one of our bundled executables: pids are reused, and
//! signalling an unrelated process would be far worse than leaving an orphan.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

const GRACE: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    /// The pid runs exactly the expected executable: stop it.
    Kill,
    /// Nothing runs under that pid any more.
    NotRunning,
    /// The pid now belongs to something else (pid reuse): leave it alone.
    Foreign(PathBuf),
}

/// `live_exe` is the executable path of the process with the recorded pid, if there is one.
pub fn decide(live_exe: Option<&Path>, expected: &Path) -> Decision {
    match live_exe {
        None => Decision::NotRunning,
        Some(p) if same_file(p, expected) => Decision::Kill,
        Some(p) => Decision::Foreign(p.to_path_buf()),
    }
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

/// The OS side, injectable for tests.
pub trait ProcessOps {
    fn exe_path(&self, pid: u32) -> Option<PathBuf>;
    fn is_alive(&self, pid: u32) -> bool;
    /// SIGTERM to the process group led by `pid` (or to `pid` alone when it leads no group).
    fn terminate_group(&self, pid: u32);
    fn kill_group(&self, pid: u32);
    fn sleep(&self, d: Duration);
}

#[derive(Debug, PartialEq, Eq)]
pub struct Report {
    pub name: String,
    pub pid: u32,
    pub decision: Decision,
}

pub fn pid_file(run_dir: &Path, name: &str) -> PathBuf {
    run_dir.join(format!("{name}.pid"))
}

/// For each `(name, expected executable)`: reads `<run_dir>/<name>.pid`, stops the recorded
/// process if it is ours, and removes the file.
pub fn cleanup_stale(
    run_dir: &Path,
    expected: &[(&str, PathBuf)],
    ops: &dyn ProcessOps,
    own_pid: u32,
) -> Vec<Report> {
    let mut reports = Vec::new();
    for (name, exe) in expected {
        let file = pid_file(run_dir, name);
        let Ok(text) = fs::read_to_string(&file) else {
            continue;
        };
        let _ = fs::remove_file(&file);
        let Ok(pid) = text.trim().parse::<u32>() else {
            log::warn!("ignoring an invalid pid file for {name}");
            continue;
        };
        if pid <= 1 || pid == own_pid {
            continue;
        }
        let decision = decide(ops.exe_path(pid).as_deref(), exe);
        if decision == Decision::Kill {
            log::warn!("stopping the stale {name} sidecar (pid {pid}) left by a previous run");
            stop(ops, pid);
        }
        reports.push(Report {
            name: (*name).to_string(),
            pid,
            decision,
        });
    }
    reports
}

fn stop(ops: &dyn ProcessOps, pid: u32) {
    ops.terminate_group(pid);
    let mut waited = Duration::ZERO;
    while waited < GRACE {
        if !ops.is_alive(pid) {
            return;
        }
        ops.sleep(POLL);
        waited += POLL;
    }
    log::warn!("stale sidecar pid {pid} ignored SIGTERM, killing it");
    ops.kill_group(pid);
}

/// The real thing. On Unix, when the recorded pid is not a group leader (ESRCH from `killpg`) the
/// single process is signalled instead. On Windows sidecars live in kill-on-close job objects, so
/// an orphan is rare (only if a job could not be closed); it is ended with `TerminateProcess`,
/// since a process we hold no stdin pipe to cannot be asked to stop gracefully.
pub struct SysOps;

#[cfg(unix)]
impl ProcessOps for SysOps {
    fn exe_path(&self, pid: u32) -> Option<PathBuf> {
        exe_path_of(pid)
    }

    fn is_alive(&self, pid: u32) -> bool {
        // SAFETY: signal 0 only checks that the process exists.
        let r = unsafe { libc::kill(pid as libc::pid_t, 0) };
        r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }

    fn terminate_group(&self, pid: u32) {
        crate::process::signal_group_or_process(pid, libc::SIGTERM);
    }

    fn kill_group(&self, pid: u32) {
        crate::process::signal_group_or_process(pid, libc::SIGKILL);
    }

    fn sleep(&self, d: Duration) {
        std::thread::sleep(d);
    }
}

#[cfg(windows)]
impl ProcessOps for SysOps {
    fn exe_path(&self, pid: u32) -> Option<PathBuf> {
        win::exe_path_of(pid)
    }

    fn is_alive(&self, pid: u32) -> bool {
        win::is_alive(pid)
    }

    fn terminate_group(&self, pid: u32) {
        win::terminate(pid);
    }

    fn kill_group(&self, pid: u32) {
        win::terminate(pid);
    }

    fn sleep(&self, d: Duration) {
        std::thread::sleep(d);
    }
}

#[cfg(windows)]
mod win {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use std::path::PathBuf;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, QueryFullProcessImageNameW, TerminateProcess,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
    };

    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            // SAFETY: the handle came from OpenProcess and is closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    fn open(pid: u32, access: u32) -> Option<Handle> {
        // SAFETY: plain call; a null result means no such process or no access.
        let h = unsafe { OpenProcess(access, 0, pid) };
        (!h.is_null()).then_some(Handle(h))
    }

    pub fn exe_path_of(pid: u32) -> Option<PathBuf> {
        let h = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
        let mut buf = vec![0u16; 32_768];
        let mut len = buf.len() as u32;
        // SAFETY: `buf` is valid for `len` UTF-16 units; `len` is updated to the length written.
        let ok = unsafe {
            QueryFullProcessImageNameW(h.0, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len)
        };
        if ok == 0 {
            return None;
        }
        buf.truncate(len as usize);
        Some(PathBuf::from(OsString::from_wide(&buf)))
    }

    pub fn is_alive(pid: u32) -> bool {
        let Some(h) = open(pid, PROCESS_QUERY_LIMITED_INFORMATION) else {
            return false;
        };
        let mut code = 0u32;
        // SAFETY: valid process handle and out pointer.
        let ok = unsafe { GetExitCodeProcess(h.0, &mut code) };
        ok != 0 && code == STILL_ACTIVE as u32
    }

    pub fn terminate(pid: u32) {
        if let Some(h) = open(pid, PROCESS_TERMINATE) {
            // SAFETY: valid process handle with PROCESS_TERMINATE access.
            if unsafe { TerminateProcess(h.0, 1) } == 0 {
                log::warn!(
                    "cannot stop process {pid}: {}",
                    std::io::Error::last_os_error()
                );
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn exe_path_of(pid: u32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let mut buf = vec![0u8; 4096];
    // SAFETY: the buffer is valid for `buf.len()` bytes.
    let n = unsafe { libc::proc_pidpath(pid as i32, buf.as_mut_ptr().cast(), buf.len() as u32) };
    if n <= 0 {
        return None;
    }
    buf.truncate(n as usize);
    Some(PathBuf::from(std::ffi::OsString::from_vec(buf)))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn exe_path_of(pid: u32) -> Option<PathBuf> {
    fs::read_link(format!("/proc/{pid}/exe")).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::logs::testutil::TempDir;
    use std::cell::RefCell;
    use std::collections::HashMap;

    struct FakeOps {
        exes: HashMap<u32, PathBuf>,
        alive_after_term: bool,
        calls: RefCell<Vec<String>>,
    }
    impl ProcessOps for FakeOps {
        fn exe_path(&self, pid: u32) -> Option<PathBuf> {
            self.exes.get(&pid).cloned()
        }
        fn is_alive(&self, pid: u32) -> bool {
            self.exes.contains_key(&pid) && self.alive_after_term
        }
        fn terminate_group(&self, pid: u32) {
            self.calls.borrow_mut().push(format!("term {pid}"));
        }
        fn kill_group(&self, pid: u32) {
            self.calls.borrow_mut().push(format!("kill {pid}"));
        }
        fn sleep(&self, _: Duration) {}
    }

    fn ops(exes: &[(u32, &str)], alive_after_term: bool) -> FakeOps {
        FakeOps {
            exes: exes.iter().map(|(p, e)| (*p, PathBuf::from(e))).collect(),
            alive_after_term,
            calls: RefCell::default(),
        }
    }

    #[test]
    fn decision_matrix() {
        let ours = Path::new("/App/Resources/api/tgapi/tgapi");
        assert_eq!(decide(None, ours), Decision::NotRunning);
        assert_eq!(decide(Some(ours), ours), Decision::Kill);
        assert_eq!(
            decide(Some(Path::new("/usr/bin/vim")), ours),
            Decision::Foreign(PathBuf::from("/usr/bin/vim"))
        );
    }

    #[test]
    fn kills_only_a_matching_executable_and_always_removes_the_file() {
        let dir = TempDir::new("orph");
        fs::write(pid_file(&dir.0, "api"), "4242\n").unwrap();
        fs::write(pid_file(&dir.0, "alerts"), "4343").unwrap();
        let expected = [
            ("api", PathBuf::from("/App/api/tgapi")),
            ("alerts", PathBuf::from("/App/alerts/node")),
        ];
        // pid 4242 is ours; pid 4343 was reused by an unrelated program.
        let o = ops(&[(4242, "/App/api/tgapi"), (4343, "/usr/bin/other")], false);
        let reports = cleanup_stale(&dir.0, &expected, &o, 1);
        assert_eq!(*o.calls.borrow(), vec!["term 4242"]);
        assert_eq!(reports.len(), 2);
        assert_eq!(reports[0].decision, Decision::Kill);
        assert!(matches!(reports[1].decision, Decision::Foreign(_)));
        assert!(!pid_file(&dir.0, "api").exists());
        assert!(!pid_file(&dir.0, "alerts").exists());
    }

    #[test]
    fn escalates_to_sigkill_when_sigterm_is_ignored() {
        let dir = TempDir::new("orph");
        fs::write(pid_file(&dir.0, "api"), "4242").unwrap();
        let o = ops(&[(4242, "/App/api/tgapi")], true);
        cleanup_stale(&dir.0, &[("api", PathBuf::from("/App/api/tgapi"))], &o, 1);
        assert_eq!(*o.calls.borrow(), vec!["term 4242", "kill 4242"]);
    }

    #[test]
    fn dead_pid_garbage_and_dangerous_pids_are_skipped() {
        let dir = TempDir::new("orph");
        let expected = [("api", PathBuf::from("/App/api/tgapi"))];
        let o = ops(&[(1, "/sbin/launchd"), (77, "/App/api/tgapi")], false);
        for content in ["999", "garbage", "1", "77", "0"] {
            fs::write(pid_file(&dir.0, "api"), content).unwrap();
            cleanup_stale(&dir.0, &expected, &o, 77);
            assert!(!pid_file(&dir.0, "api").exists());
        }
        assert!(o.calls.borrow().is_empty(), "never signal pid 0/1/own/dead");
    }
}
