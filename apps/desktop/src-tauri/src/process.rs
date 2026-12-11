//! The real [`Spawner`]: starts the bundled API and alerts executables, pumps their output into
//! log files, and tracks them with pid files and process groups (job objects on Windows).

use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::config::ensure_private_dir;
use crate::logs::{redact, RotatingLog, MAX_LOG_BYTES};
use crate::orphans::pid_file;
use crate::sidecar::{Clock, ExitInfo, Kind, SidecarChild, Spawner};

pub struct SystemClock {
    start: std::time::Instant,
}

impl SystemClock {
    pub fn new() -> Self {
        Self {
            start: std::time::Instant::now(),
        }
    }
}

impl Clock for SystemClock {
    fn now(&self) -> Duration {
        self.start.elapsed()
    }
    fn sleep(&self, d: Duration) {
        std::thread::sleep(d);
    }
}

/// Everything needed to start the sidecars (resolved once at boot).
#[derive(Debug, Clone)]
pub struct Launch {
    pub api_exe: PathBuf,
    pub node_exe: PathBuf,
    pub alerts_dir: PathBuf,
    pub web_dist: PathBuf,
    pub data_dir: PathBuf,
    pub run_dir: PathBuf,
    pub log_dir: PathBuf,
    pub db_url: String,
    pub desktop_token: String,
    pub alerts_token: String,
}

/// Environment variables passed through from the user's session (everything else is dropped so a
/// stray `DATABASE_URL` or `.env`-style variable cannot redirect the sidecars). Proxy settings
/// are kept: market data providers need them behind corporate networks.
/// On Windows, Python, Node and the TLS stacks also need the system and profile folders.
#[cfg(windows)]
const PASS_THROUGH_OS: &[&str] = &[
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "TEMP",
    "TMP",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "USERPROFILE",
    "USERNAME",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
];
#[cfg(not(windows))]
const PASS_THROUGH_OS: &[&str] = &[];

const PASS_THROUGH: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "TZ",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
];

impl Launch {
    pub fn api_env(&self, port: u16) -> Vec<(String, String)> {
        vec![
            ("WEB_DIST_DIR".into(), self.web_dist.display().to_string()),
            ("TG_DESKTOP".into(), "1".into()),
            ("TG_DESKTOP_TOKEN".into(), self.desktop_token.clone()),
            ("API_HOST".into(), "127.0.0.1".into()),
            ("API_PORT".into(), port.to_string()),
            ("DATABASE_URL".into(), self.db_url.clone()),
            ("ALERTS_INTERNAL_TOKEN".into(), self.alerts_token.clone()),
            ("TG_PARENT_STDIN".into(), "1".into()),
            ("PYTHONUNBUFFERED".into(), "1".into()),
        ]
    }

    pub fn alerts_env(&self, api_port: u16) -> Vec<(String, String)> {
        vec![
            ("API_URL".into(), format!("http://127.0.0.1:{api_port}")),
            ("ALERTS_INTERNAL_TOKEN".into(), self.alerts_token.clone()),
            ("TG_DESKTOP_TOKEN".into(), self.desktop_token.clone()),
            ("TG_PARENT_STDIN".into(), "1".into()),
        ]
    }

    fn secrets(&self) -> Arc<Vec<String>> {
        Arc::new(vec![self.desktop_token.clone(), self.alerts_token.clone()])
    }
}

pub struct ProcSpawner {
    launch: Launch,
}

impl ProcSpawner {
    pub fn new(launch: Launch) -> Self {
        Self { launch }
    }
}

impl Spawner for ProcSpawner {
    type Child = ProcChild;

    fn spawn(&mut self, kind: Kind, port: u16) -> io::Result<ProcChild> {
        let l = &self.launch;
        let (name, mut cmd, env) = match kind {
            Kind::Api => {
                let mut c = Command::new(&l.api_exe);
                c.current_dir(&l.data_dir);
                ("api", c, l.api_env(port))
            }
            Kind::Alerts => {
                let mut c = Command::new(&l.node_exe);
                c.args(["--no-node-snapshot", "alerts-launch.mjs"]);
                c.current_dir(&l.alerts_dir);
                ("alerts", c, l.alerts_env(port))
            }
        };
        cmd.env_clear();
        for key in PASS_THROUGH.iter().chain(PASS_THROUGH_OS) {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
        cmd.envs(env);
        // stdin stays open (held by the child handle) for as long as we live: the sidecar stops
        // when it closes. Own process group, so one signal reaches the whole tree.
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // Both sidecars are console programs: without this each would open a console window.
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        // On Windows a job object (kill-on-close, created below) replaces the process group.
        #[cfg(windows)]
        let job = crate::job::Job::new(crate::job::PROCESS_MEMORY_LIMIT)?;
        // The pid file lives in the run dir: it must exist before the sidecar does.
        ensure_private_dir(&l.run_dir)?;
        let mut child = cmd.spawn().map_err(|e| {
            io::Error::new(
                e.kind(),
                format!("{}: {e}", cmd.get_program().to_string_lossy()),
            )
        })?;
        #[cfg(windows)]
        if let Err(e) = job.assign(&child) {
            // Without the job the sidecar could outlive a crashed shell: do not run it like that.
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::new(
                e.kind(),
                format!("cannot put the {name} sidecar in a job object: {e}"),
            ));
        }
        let pid = child.id();
        let pid_path = pid_file(&l.run_dir, name);
        if let Err(e) = fs::write(&pid_path, pid.to_string()) {
            // Without the pid file an orphan could not be found later: do not leave one.
            #[cfg(unix)]
            signal_group(pid, libc::SIGKILL);
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::new(
                e.kind(),
                format!("cannot write {}: {e}", pid_path.display()),
            ));
        }
        log::info!("started the {name} sidecar (pid {pid})");

        let ready = Arc::new(AtomicU32::new(0));
        let activity = Arc::new(AtomicU64::new(0));
        let secrets = l.secrets();
        let log = RotatingLog::open(&l.log_dir.join(format!("{name}.log")), MAX_LOG_BYTES)
            .map(|f| Arc::new(Mutex::new(f)))
            .map_err(|e| log::warn!("cannot open the {name} log: {e}"))
            .ok();
        if let Some(out) = child.stdout.take() {
            let watch = (kind == Kind::Api).then(|| ready.clone());
            pump(
                out,
                log.clone(),
                secrets.clone(),
                watch,
                activity.clone(),
                name,
            );
        }
        if let Some(err) = child.stderr.take() {
            pump(err, log, secrets, None, activity.clone(), name);
        }
        let stdin = child.stdin.take();
        Ok(ProcChild {
            child,
            stdin,
            #[cfg(windows)]
            job,
            ready,
            activity,
            pid_path,
        })
    }

    fn health(&mut self, port: u16) -> bool {
        health_check(port)
    }
}

/// Parses `TG_READY port=<n>` (the API's one-line readiness announcement).
pub fn parse_ready_port(line: &str) -> Option<u16> {
    line.trim()
        .strip_prefix("TG_READY port=")?
        .trim()
        .parse()
        .ok()
        .filter(|p| *p != 0)
}

/// Longest log line kept; the rest of a longer line is dropped (a runaway line must not eat
/// memory or flood the log).
pub const MAX_LINE_BYTES: usize = 64 * 1024;
const TRUNCATED: &str = " ...[line truncated]";

/// Reads one line into `buf` (cleared first), keeping at most `cap` bytes of it; the remainder
/// of an over-long line is consumed and discarded. `None` at end of input; `Some(truncated)`.
fn read_line_capped<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    cap: usize,
) -> io::Result<Option<bool>> {
    buf.clear();
    let mut truncated = false;
    let mut any = false;
    loop {
        let chunk = match reader.fill_buf() {
            Ok(c) => c,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if chunk.is_empty() {
            break;
        }
        any = true;
        let (used, done) = match chunk.iter().position(|b| *b == b'\n') {
            Some(i) => (i + 1, true),
            None => (chunk.len(), false),
        };
        let room = cap.saturating_sub(buf.len());
        let take = used.min(room);
        buf.extend_from_slice(&chunk[..take]);
        if take < used && !(done && take + 1 == used) {
            truncated = true;
        }
        reader.consume(used);
        if done {
            break;
        }
    }
    if !any {
        return Ok(None);
    }
    if truncated {
        buf.extend_from_slice(TRUNCATED.as_bytes());
    }
    Ok(Some(truncated))
}

fn pump<R: Read + Send + 'static>(
    reader: R,
    log: Option<Arc<Mutex<RotatingLog>>>,
    secrets: Arc<Vec<String>>,
    ready: Option<Arc<AtomicU32>>,
    activity: Arc<AtomicU64>,
    name: &'static str,
) {
    let spawned = std::thread::Builder::new()
        .name(format!("{name}-output"))
        .spawn(move || {
            let mut reader = BufReader::new(reader);
            let mut buf = Vec::new();
            loop {
                match read_line_capped(&mut reader, &mut buf, MAX_LINE_BYTES) {
                    Ok(None) | Err(_) => return,
                    Ok(Some(_)) => {}
                }
                activity.fetch_add(1, Ordering::Relaxed);
                let line = String::from_utf8_lossy(&buf);
                let line = redact(line.trim_end_matches(['\r', '\n']), &secrets);
                if let (Some(ready), Some(port)) = (&ready, parse_ready_port(&line)) {
                    ready.store(u32::from(port), Ordering::SeqCst);
                }
                if let Some(log) = &log {
                    let mut f = log.lock().unwrap_or_else(|e| e.into_inner());
                    if let Err(e) = f.write_line(&line) {
                        log::warn!("cannot write the {name} log: {e}");
                    }
                }
            }
        });
    if let Err(e) = spawned {
        log::warn!("cannot start the {name} output thread: {e}");
    }
}

/// `GET /api/health` over a plain socket (no HTTP client dependency): true on a 200.
pub fn health_check(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let req =
        format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut head = [0u8; 16];
    let mut got = 0;
    while got < head.len() {
        match stream.read(&mut head[got..]) {
            Ok(0) | Err(_) => break,
            Ok(n) => got += n,
        }
    }
    head[..got].starts_with(b"HTTP/1.1 200") || head[..got].starts_with(b"HTTP/1.0 200")
}

pub struct ProcChild {
    child: Child,
    /// Held open for the child's whole life: closing it asks the sidecar to stop (its launcher
    /// watches for EOF), which is how a graceful stop works on Windows.
    #[cfg_attr(not(windows), allow(dead_code))]
    stdin: Option<ChildStdin>,
    #[cfg(windows)]
    job: crate::job::Job,
    ready: Arc<AtomicU32>,
    activity: Arc<AtomicU64>,
    pid_path: PathBuf,
}

impl SidecarChild for ProcChild {
    fn try_wait(&mut self) -> io::Result<Option<ExitInfo>> {
        let Some(status) = self.child.try_wait()? else {
            return Ok(None);
        };
        let _ = fs::remove_file(&self.pid_path);
        #[cfg(unix)]
        let signal = std::os::unix::process::ExitStatusExt::signal(&status);
        #[cfg(not(unix))]
        let signal = None;
        Ok(Some(ExitInfo {
            code: status.code(),
            signal,
        }))
    }

    fn ready_port(&self) -> Option<u16> {
        u16::try_from(self.ready.load(Ordering::SeqCst))
            .ok()
            .filter(|p| *p != 0)
    }

    fn output_count(&self) -> u64 {
        self.activity.load(Ordering::Relaxed)
    }

    fn kill_remnants(&mut self) {
        // The group id outlives the leader while any member runs; ESRCH (nobody left) is fine.
        #[cfg(unix)]
        signal_group(self.child.id(), libc::SIGKILL);
        #[cfg(windows)]
        self.job.terminate();
    }

    fn terminate(&mut self) {
        #[cfg(unix)]
        signal_group(self.child.id(), libc::SIGTERM);
        // Windows has no SIGTERM: closing stdin makes the launcher stop the server cleanly
        // (`sidecars/launcher.py`, `alerts-launch.mjs`); `kill` follows if that hangs.
        #[cfg(windows)]
        drop(self.stdin.take());
        #[cfg(not(any(unix, windows)))]
        let _ = self.child.kill();
    }

    fn kill(&mut self) {
        #[cfg(unix)]
        signal_group(self.child.id(), libc::SIGKILL);
        #[cfg(windows)]
        self.job.terminate();
        #[cfg(not(any(unix, windows)))]
        let _ = self.child.kill();
    }
}

/// Sends `sig` to the process group led by `pid` (children are spawned as group leaders).
/// Returns false when there is no such group (ESRCH); other errors are logged.
#[cfg(unix)]
pub fn signal_group(pid: u32, sig: libc::c_int) -> bool {
    if pid <= 1 {
        return false;
    }
    // SAFETY: plain syscall; the group id is a pid we spawned (or verified by executable path).
    let r = unsafe { libc::killpg(pid as libc::pid_t, sig) };
    if r == 0 {
        return true;
    }
    let e = io::Error::last_os_error();
    if e.raw_os_error() != Some(libc::ESRCH) {
        log::warn!("cannot signal process group {pid}: {e}");
    }
    false
}

/// Signals a process we only know by pid (a leftover from a previous run): its group if it
/// leads one, else the process alone (it may not be a group leader).
#[cfg(unix)]
pub fn signal_group_or_process(pid: u32, sig: libc::c_int) {
    if pid <= 1 || signal_group(pid, sig) {
        return;
    }
    // SAFETY: plain syscall on a pid whose executable was verified by the caller.
    let r = unsafe { libc::kill(pid as libc::pid_t, sig) };
    if r != 0 {
        let e = io::Error::last_os_error();
        if e.raw_os_error() != Some(libc::ESRCH) {
            log::warn!("cannot signal process {pid}: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_ready_line() {
        assert_eq!(parse_ready_port("TG_READY port=47821"), Some(47821));
        assert_eq!(parse_ready_port("  TG_READY port=1234\r\n"), Some(1234));
        assert_eq!(parse_ready_port("TG_READY port=0"), None);
        assert_eq!(parse_ready_port("TG_READY port=99999"), None);
        assert_eq!(parse_ready_port("INFO TG_READY port=1"), None);
        assert_eq!(parse_ready_port("TG_READY"), None);
    }

    #[test]
    fn long_lines_are_capped_and_the_next_line_survives() {
        let mut data = vec![b'a'; 200];
        data.extend_from_slice(b"\nshort\nlast");
        let mut r = io::Cursor::new(data);
        let mut buf = Vec::new();
        assert_eq!(read_line_capped(&mut r, &mut buf, 50).unwrap(), Some(true));
        let text = String::from_utf8(buf.clone()).unwrap();
        assert!(text.starts_with(&"a".repeat(50)), "{text}");
        assert!(text.ends_with("[line truncated]"));
        assert_eq!(text.len(), 50 + TRUNCATED.len());
        assert_eq!(read_line_capped(&mut r, &mut buf, 50).unwrap(), Some(false));
        assert_eq!(buf, b"short\n");
        assert_eq!(read_line_capped(&mut r, &mut buf, 50).unwrap(), Some(false));
        assert_eq!(buf, b"last");
        assert_eq!(read_line_capped(&mut r, &mut buf, 50).unwrap(), None);
    }

    #[test]
    fn a_line_of_exactly_the_cap_is_not_truncated() {
        let mut r = io::Cursor::new(b"abcde\nxyz\n".to_vec());
        let mut buf = Vec::new();
        assert_eq!(read_line_capped(&mut r, &mut buf, 6).unwrap(), Some(false));
        assert_eq!(buf, b"abcde\n");
        assert_eq!(read_line_capped(&mut r, &mut buf, 4).unwrap(), Some(false));
        assert_eq!(buf, b"xyz\n");
    }

    fn launch() -> Launch {
        Launch {
            api_exe: "/r/api/tgapi/tgapi".into(),
            node_exe: "/r/alerts/node".into(),
            alerts_dir: "/r/alerts".into(),
            web_dist: "/r/web".into(),
            data_dir: "/d".into(),
            run_dir: "/d/run".into(),
            log_dir: "/l".into(),
            db_url: "sqlite:////d/tickerglass.db".into(),
            desktop_token: "t".repeat(64),
            alerts_token: "a".repeat(64),
        }
    }

    #[test]
    fn api_env_matches_the_backend_contract() {
        let env: std::collections::HashMap<_, _> = launch().api_env(0).into_iter().collect();
        assert_eq!(env["TG_DESKTOP"], "1");
        assert_eq!(env["API_HOST"], "127.0.0.1");
        assert_eq!(env["API_PORT"], "0");
        assert_eq!(env["WEB_DIST_DIR"], "/r/web");
        assert_eq!(env["DATABASE_URL"], "sqlite:////d/tickerglass.db");
        assert_eq!(env["TG_DESKTOP_TOKEN"].len(), 64);
        assert_eq!(env["ALERTS_INTERNAL_TOKEN"].len(), 64);
    }

    #[test]
    fn alerts_env_points_at_the_actual_api_port() {
        let env: std::collections::HashMap<_, _> = launch().alerts_env(50123).into_iter().collect();
        assert_eq!(env["API_URL"], "http://127.0.0.1:50123");
        assert_eq!(env["TG_DESKTOP_TOKEN"], "t".repeat(64));
    }

    #[test]
    fn health_check_reads_a_200_and_rejects_others() {
        use std::net::TcpListener;
        for (reply, want) in [
            ("HTTP/1.1 200 OK\r\n\r\n{}", true),
            ("HTTP/1.1 403 Forbidden\r\n\r\n", false),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let t = std::thread::spawn(move || {
                let (mut s, _) = listener.accept().unwrap();
                let mut buf = [0u8; 512];
                let n = s.read(&mut buf).unwrap();
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                s.write_all(reply.as_bytes()).unwrap();
                req
            });
            assert_eq!(health_check(port), want);
            let req = t.join().unwrap();
            assert!(req.starts_with("GET /api/health HTTP/1.1"));
            assert!(req.contains(&format!("Host: 127.0.0.1:{port}")));
        }
    }

    #[test]
    fn health_check_is_false_when_nothing_listens() {
        let port = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        assert!(!health_check(port));
    }
}
