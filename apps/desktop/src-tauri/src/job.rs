//! Windows Job Objects: the counterpart of the Unix process groups in `process.rs`.
//!
//! Each sidecar is put in its own job created with `KILL_ON_JOB_CLOSE`. The only handle to that
//! job is held by the shell, so when the shell exits (even by a crash or a Task Manager kill) the
//! kernel closes the handle and kills the sidecar together with every process it started (the
//! alerts service's script child, for example). A per-process memory cap is also set, so a
//! runaway sidecar fails its allocations (and is restarted by the supervisor) instead of eating
//! the machine's RAM.

use std::io;
use std::mem::{size_of, zeroed};
use std::os::windows::io::AsRawHandle;
use std::process::Child;

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
};

/// Committed memory one sidecar process may use before its allocations fail. Far above what the
/// API (~300 MB) or the alerts service (scripts are capped at 768 MB) use in practice.
pub const PROCESS_MEMORY_LIMIT: usize = 2 * 1024 * 1024 * 1024;

/// An owned job handle. Dropping it kills every process still in the job.
pub struct Job(HANDLE);

// SAFETY: a job handle is a kernel object handle; it may be used and closed from any thread.
unsafe impl Send for Job {}

impl Job {
    /// Creates an anonymous job that kills its processes when closed and caps each process's
    /// committed memory at `memory_limit` bytes.
    pub fn new(memory_limit: usize) -> io::Result<Self> {
        // SAFETY: null attributes and name create an unnamed job with default security.
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Job(handle);
        // SAFETY: an all-zero JOBOBJECT_EXTENDED_LIMIT_INFORMATION is a valid "no limits" value.
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
        info.ProcessMemoryLimit = memory_limit;
        // SAFETY: `info` is valid for the size passed, the handle is the job created above.
        let ok = unsafe {
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }

    /// Puts a freshly spawned child in the job. Processes it starts later join the job too.
    pub fn assign(&self, child: &Child) -> io::Result<()> {
        // SAFETY: both handles are valid: the job is ours, the child handle lives in `child`.
        let ok = unsafe { AssignProcessToJobObject(self.0, child.as_raw_handle() as HANDLE) };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Kills every process in the job (the sidecar and anything it started).
    pub fn terminate(&self) {
        // SAFETY: the handle is a valid job handle.
        if unsafe { TerminateJobObject(self.0, 1) } == 0 {
            log::warn!(
                "cannot terminate a sidecar job: {}",
                io::Error::last_os_error()
            );
        }
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        // SAFETY: the handle is owned by this value and closed exactly once.
        unsafe { CloseHandle(self.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    fn sleeper() -> Child {
        // `ping -n 30` waits ~30 s without needing a console or any input.
        Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .unwrap()
    }

    fn wait_exit(child: &mut Child) -> bool {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(5) {
            if child.try_wait().unwrap().is_some() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    #[test]
    fn terminate_kills_the_assigned_process() {
        let job = Job::new(PROCESS_MEMORY_LIMIT).unwrap();
        let mut child = sleeper();
        job.assign(&child).unwrap();
        job.terminate();
        assert!(wait_exit(&mut child));
    }

    #[test]
    fn closing_the_job_kills_the_assigned_process() {
        let job = Job::new(PROCESS_MEMORY_LIMIT).unwrap();
        let mut child = sleeper();
        job.assign(&child).unwrap();
        drop(job);
        assert!(wait_exit(&mut child));
    }
}
