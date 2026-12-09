//! The sidecar supervisor: a state machine that owns the API process and the alerts process.
//!
//! ```text
//! Starting -> WaitingReady -> Ready -> (API exits) -> Restarting(n) -> WaitingReady ...
//!                 |                                        |
//!                 +-- ready timeout / exit code 3 ---------+--> Failed
//! ```
//!
//! It never touches the OS itself: processes come from a [`Spawner`] and time from a [`Clock`],
//! so the crash policy can be unit-tested with fakes. [`Supervisor::tick`] is called a few times
//! a second by the runtime.
//!
//! Policy: the API is restarted after a crash at most [`Policy::max_restarts`] times within
//! [`Policy::window`]; one more crash is `Failed`. It must print `TG_READY` and answer
//! `/api/health`: it gets [`Policy::ready_timeout`] of silence (every output line from the API
//! restarts that clock, because migrations and a first launch can take minutes) and at most
//! [`Policy::ready_max`] in all. Exit code 3 is the API's "startup failed" code (bad config,
//! failed migration, or a port that cannot be bound).
//!
//! Ports: an API that dies before it is ready while it was asked for a fixed port is retried
//! once on port 0 (the OS picks one): the port may have been taken between our check and its
//! bind, or after a crash. After a crash the API is restarted on the port it served on first.
//! Only if the attempt on port 0 also dies does exit code 3 mean `Failed`. The alerts service
//! starts after the API is `Ready`; its failure is never fatal (it is retried by the same crash
//! policy, then given up on).

use std::collections::VecDeque;
use std::io;
use std::time::Duration;

/// The API's exit code for a failed startup (`tickerglass_api.__main__`).
pub const EXIT_STARTUP_FAILED: i32 = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
    /// Created, nothing spawned yet.
    Starting,
    /// The API is spawned; waiting for `TG_READY` and a healthy `/api/health`.
    WaitingReady,
    Ready,
    /// The API crashed; the nth restart in the current window is pending.
    Restarting(u32),
    Failed(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Api,
    Alerts,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExitInfo {
    pub code: Option<i32>,
    pub signal: Option<i32>,
}

pub trait Clock {
    /// Monotonic time since some fixed origin.
    fn now(&self) -> Duration;
    fn sleep(&self, d: Duration);
}

pub trait SidecarChild {
    fn try_wait(&mut self) -> io::Result<Option<ExitInfo>>;
    /// The port from the `TG_READY port=<n>` line, once printed (API only).
    fn ready_port(&self) -> Option<u16>;
    /// Number of output lines seen so far (a sign of life while the API is starting up).
    fn output_count(&self) -> u64;
    /// Asks the process (and its group) to stop gracefully.
    fn terminate(&mut self);
    /// Kills the process (and its group).
    fn kill(&mut self);
    /// Called after the leader exited: kills what is left in its process group.
    fn kill_remnants(&mut self);
}

pub trait Spawner {
    type Child: SidecarChild;
    /// `port` is what the API should bind (0 = any) or, for alerts, the API's actual port.
    fn spawn(&mut self, kind: Kind, port: u16) -> io::Result<Self::Child>;
    /// True when `GET /api/health` on `127.0.0.1:port` answers 200.
    fn health(&mut self, port: u16) -> bool;
}

#[derive(Debug, Clone)]
pub struct Policy {
    /// How long the starting API may stay silent (no output, not ready).
    pub ready_timeout: Duration,
    /// Upper bound for the whole wait, however much it prints.
    pub ready_max: Duration,
    pub max_restarts: u32,
    pub window: Duration,
    pub stop_grace: Duration,
    pub restart_backoff: Duration,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            ready_timeout: Duration::from_secs(90),
            ready_max: Duration::from_secs(600),
            max_restarts: 3,
            window: Duration::from_secs(60),
            stop_grace: Duration::from_secs(5),
            restart_backoff: Duration::from_millis(500),
        }
    }
}

impl Policy {
    /// `slow_start`: the first launch or a new app version (database migration, Gatekeeper
    /// scanning the freshly installed bundle) gets a longer silence allowance.
    pub fn for_boot(slow_start: bool) -> Self {
        Self {
            ready_timeout: Duration::from_secs(if slow_start { 300 } else { 90 }),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlertsState {
    Off,
    Running,
    /// Crashed; restarts at the given clock time.
    Backoff(Duration),
    GaveUp,
}

pub struct Supervisor<S: Spawner, C: Clock> {
    spawner: S,
    clock: C,
    policy: Policy,
    state: State,
    changes: Vec<State>,
    requested_port: u16,
    api_port: Option<u16>,
    api: Option<S::Child>,
    alerts: Option<S::Child>,
    alerts_state: AlertsState,
    api_crashes: VecDeque<Duration>,
    alerts_crashes: VecDeque<Duration>,
    ready_deadline: Duration,
    /// When the current wait for readiness began.
    wait_started: Duration,
    seen_output: u64,
    /// The last launch asked for this port (0 = any).
    attempt_port: u16,
    /// The next launch uses port 0 (the fixed port could not be bound).
    use_any_port: bool,
    restart_at: Duration,
    stopped: bool,
}

impl<S: Spawner, C: Clock> Supervisor<S, C> {
    /// `requested_port`: the port the API should bind (0 = let the OS choose).
    pub fn new(spawner: S, clock: C, policy: Policy, requested_port: u16) -> Self {
        Self {
            spawner,
            clock,
            policy,
            state: State::Starting,
            changes: Vec::new(),
            requested_port,
            api_port: None,
            api: None,
            alerts: None,
            alerts_state: AlertsState::Off,
            api_crashes: VecDeque::new(),
            alerts_crashes: VecDeque::new(),
            ready_deadline: Duration::ZERO,
            wait_started: Duration::ZERO,
            seen_output: 0,
            attempt_port: requested_port,
            use_any_port: false,
            restart_at: Duration::ZERO,
            stopped: false,
        }
    }

    #[cfg(test)]
    pub fn state(&self) -> &State {
        &self.state
    }

    /// The port the API actually serves on (known once it was `Ready`).
    pub fn api_port(&self) -> Option<u16> {
        self.api_port
    }

    #[cfg(test)]
    pub fn alerts_state(&self) -> AlertsState {
        self.alerts_state
    }

    /// Spawns the API. Returns the state changes it caused.
    pub fn start(&mut self) -> Vec<State> {
        if self.state == State::Starting && !self.stopped {
            self.launch_api();
        }
        std::mem::take(&mut self.changes)
    }

    /// Advances the machine; returns the state changes since the last call.
    pub fn tick(&mut self) -> Vec<State> {
        if !self.stopped {
            match self.state.clone() {
                State::Starting | State::Failed(_) => {}
                State::WaitingReady => self.step_waiting(),
                State::Ready => self.step_ready(),
                State::Restarting(_) => {
                    if self.clock.now() >= self.restart_at {
                        self.launch_api();
                    }
                }
            }
        }
        std::mem::take(&mut self.changes)
    }

    /// Stops alerts, then the API (SIGTERM, wait up to the grace period, then kill). The machine
    /// does nothing afterwards.
    pub fn shutdown(&mut self) {
        self.stopped = true;
        self.stop_alerts();
        if let Some(mut api) = self.api.take() {
            stop_child(&self.clock, &mut api, self.policy.stop_grace);
        }
    }

    fn set(&mut self, state: State) {
        if self.state != state {
            self.state = state.clone();
            self.changes.push(state);
        }
    }

    fn launch_api(&mut self) {
        let port = if self.use_any_port {
            0
        } else {
            self.api_port.unwrap_or(self.requested_port)
        };
        self.attempt_port = port;
        match self.spawner.spawn(Kind::Api, port) {
            Ok(child) => {
                self.api = Some(child);
                let now = self.clock.now();
                self.wait_started = now;
                self.seen_output = 0;
                self.ready_deadline = now + self.policy.ready_timeout;
                self.set(State::WaitingReady);
            }
            Err(e) => {
                log::error!("cannot start the API: {e}");
                self.set(State::Failed(format!(
                    "The background service could not be started ({e})"
                )));
            }
        }
    }

    fn api_exit(&mut self) -> Option<ExitInfo> {
        match self.api.as_mut()?.try_wait() {
            Ok(exit) => exit,
            Err(e) => {
                log::warn!("cannot poll the API process: {e}");
                None
            }
        }
    }

    fn step_waiting(&mut self) {
        if let Some(exit) = self.api_exit() {
            self.on_api_exit(exit, false);
            return;
        }
        let now = self.clock.now();
        if let Some(count) = self.api.as_ref().map(|c| c.output_count()) {
            if count != self.seen_output {
                self.seen_output = count;
                self.ready_deadline = now + self.policy.ready_timeout;
            }
        }
        if let Some(port) = self.api.as_ref().and_then(|c| c.ready_port()) {
            if self.spawner.health(port) {
                self.api_port = Some(port);
                self.use_any_port = false;
                self.alerts_crashes.clear();
                self.set(State::Ready);
                self.start_alerts();
                return;
            }
        }
        let out_of_time = now >= self.ready_deadline
            || now.saturating_sub(self.wait_started) >= self.policy.ready_max;
        if out_of_time {
            log::error!(
                "the API was not ready ({:?} without news, {:?} in all)",
                self.policy.ready_timeout,
                now.saturating_sub(self.wait_started)
            );
            if let Some(mut api) = self.api.take() {
                stop_child(&self.clock, &mut api, self.policy.stop_grace);
            }
            self.set(State::Failed(format!(
                "The background service did not start (no progress for {} seconds)",
                self.policy.ready_timeout.as_secs()
            )));
        }
    }

    fn step_ready(&mut self) {
        if let Some(exit) = self.api_exit() {
            self.on_api_exit(exit, true);
            return;
        }
        match self.alerts_state {
            AlertsState::Running => {
                let exit = self
                    .alerts
                    .as_mut()
                    .and_then(|c| c.try_wait().unwrap_or(None));
                if let Some(exit) = exit {
                    log::warn!("the alerts service exited ({exit:?})");
                    self.alerts = None;
                    self.on_alerts_failure();
                }
            }
            AlertsState::Backoff(at) if self.clock.now() >= at => self.start_alerts(),
            _ => {}
        }
    }

    fn on_api_exit(&mut self, exit: ExitInfo, was_ready: bool) {
        log::error!("the API exited ({exit:?})");
        if let Some(mut api) = self.api.take() {
            api.kill_remnants();
        }
        self.stop_alerts();
        let retry_any_port = !was_ready && self.attempt_port != 0 && !self.use_any_port;
        if retry_any_port {
            log::warn!(
                "the API died before it was ready on port {}: retrying on a free port",
                self.attempt_port
            );
            self.use_any_port = true;
        } else if exit.code == Some(EXIT_STARTUP_FAILED) {
            self.set(State::Failed(
                "The background service could not start (see the logs)".into(),
            ));
            return;
        }
        let now = self.clock.now();
        let crashes = record_crash(&mut self.api_crashes, now, self.policy.window);
        if crashes > self.policy.max_restarts as usize {
            self.set(State::Failed(
                "The background service keeps crashing (see the logs)".into(),
            ));
        } else {
            self.restart_at = now + self.policy.restart_backoff * crashes as u32;
            self.set(State::Restarting(crashes as u32));
        }
    }

    fn start_alerts(&mut self) {
        let Some(port) = self.api_port else { return };
        match self.spawner.spawn(Kind::Alerts, port) {
            Ok(child) => {
                self.alerts = Some(child);
                self.alerts_state = AlertsState::Running;
            }
            Err(e) => {
                log::error!("cannot start the alerts service: {e}");
                self.on_alerts_failure();
            }
        }
    }

    fn on_alerts_failure(&mut self) {
        let now = self.clock.now();
        let crashes = record_crash(&mut self.alerts_crashes, now, self.policy.window);
        if crashes > self.policy.max_restarts as usize {
            log::error!("the alerts service keeps failing: giving up (the app keeps running)");
            self.alerts_state = AlertsState::GaveUp;
        } else {
            self.alerts_state =
                AlertsState::Backoff(now + self.policy.restart_backoff * crashes as u32);
        }
    }

    fn stop_alerts(&mut self) {
        if let Some(mut alerts) = self.alerts.take() {
            stop_child(&self.clock, &mut alerts, self.policy.stop_grace);
        }
        self.alerts_state = AlertsState::Off;
    }
}

/// Records a crash at `now`, forgets those older than `window`, returns how many remain.
fn record_crash(crashes: &mut VecDeque<Duration>, now: Duration, window: Duration) -> usize {
    crashes.push_back(now);
    while crashes
        .front()
        .is_some_and(|t| now.saturating_sub(*t) >= window)
    {
        crashes.pop_front();
    }
    crashes.len()
}

/// SIGTERM, wait up to `grace`, then kill (and wait briefly for the corpse). Whatever the leader
/// left behind in its process group is killed at the end.
fn stop_child<C: Clock, T: SidecarChild>(clock: &C, child: &mut T, grace: Duration) {
    const POLL: Duration = Duration::from_millis(50);
    child.terminate();
    let start = clock.now();
    while clock.now().saturating_sub(start) < grace {
        if matches!(child.try_wait(), Ok(Some(_))) {
            child.kill_remnants();
            return;
        }
        clock.sleep(POLL);
    }
    log::warn!("a sidecar ignored SIGTERM for {grace:?}, killing it");
    child.kill();
    for _ in 0..20 {
        if matches!(child.try_wait(), Ok(Some(_))) {
            break;
        }
        clock.sleep(POLL);
    }
    child.kill_remnants();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    #[derive(Clone, Default)]
    struct FakeClock(Rc<RefCell<Duration>>);
    impl FakeClock {
        fn advance(&self, d: Duration) {
            *self.0.borrow_mut() += d;
        }
    }
    impl Clock for FakeClock {
        fn now(&self) -> Duration {
            *self.0.borrow()
        }
        fn sleep(&self, d: Duration) {
            self.advance(d);
        }
    }

    #[derive(Default)]
    struct ChildState {
        exit: Option<ExitInfo>,
        port: Option<u16>,
        terminated: bool,
        killed: bool,
        remnants_killed: bool,
        output: u64,
        ignore_term: bool,
    }
    #[derive(Clone, Default)]
    struct FakeChild(Rc<RefCell<ChildState>>);
    impl SidecarChild for FakeChild {
        fn try_wait(&mut self) -> io::Result<Option<ExitInfo>> {
            let mut s = self.0.borrow_mut();
            if s.exit.is_none() && (s.killed || (s.terminated && !s.ignore_term)) {
                s.exit = Some(ExitInfo {
                    code: None,
                    signal: Some(15),
                });
            }
            Ok(s.exit)
        }
        fn ready_port(&self) -> Option<u16> {
            self.0.borrow().port
        }
        fn output_count(&self) -> u64 {
            self.0.borrow().output
        }
        fn kill_remnants(&mut self) {
            self.0.borrow_mut().remnants_killed = true;
        }
        fn terminate(&mut self) {
            self.0.borrow_mut().terminated = true;
        }
        fn kill(&mut self) {
            self.0.borrow_mut().killed = true;
        }
    }

    #[derive(Default)]
    struct World {
        spawned: Vec<(Kind, u16, FakeChild)>,
        healthy: bool,
        fail_spawn: Option<Kind>,
        /// Port a new API child prints as ready (None = never ready).
        api_ready_port: Option<u16>,
        ignore_term: bool,
    }
    #[derive(Clone, Default)]
    struct FakeSpawner(Rc<RefCell<World>>);
    impl Spawner for FakeSpawner {
        type Child = FakeChild;
        fn spawn(&mut self, kind: Kind, port: u16) -> io::Result<FakeChild> {
            let mut w = self.0.borrow_mut();
            if w.fail_spawn == Some(kind) {
                return Err(io::Error::other("boom"));
            }
            let child = FakeChild::default();
            {
                let mut s = child.0.borrow_mut();
                s.ignore_term = w.ignore_term;
                if kind == Kind::Api {
                    s.port = w.api_ready_port;
                }
            }
            w.spawned.push((kind, port, child.clone()));
            Ok(child)
        }
        fn health(&mut self, _port: u16) -> bool {
            self.0.borrow().healthy
        }
    }

    impl FakeSpawner {
        fn children(&self, kind: Kind) -> Vec<FakeChild> {
            self.0
                .borrow()
                .spawned
                .iter()
                .filter(|(k, _, _)| *k == kind)
                .map(|(_, _, c)| c.clone())
                .collect()
        }
        fn last(&self, kind: Kind) -> FakeChild {
            self.children(kind).pop().expect("a child of that kind")
        }
        fn requested_ports(&self, kind: Kind) -> Vec<u16> {
            self.0
                .borrow()
                .spawned
                .iter()
                .filter(|(k, _, _)| *k == kind)
                .map(|(_, p, _)| *p)
                .collect()
        }
    }

    fn crash(child: &FakeChild, code: i32) {
        child.0.borrow_mut().exit = Some(ExitInfo {
            code: Some(code),
            signal: None,
        });
    }

    fn setup(
        port_ready: Option<u16>,
    ) -> (Supervisor<FakeSpawner, FakeClock>, FakeSpawner, FakeClock) {
        let spawner = FakeSpawner::default();
        {
            let mut w = spawner.0.borrow_mut();
            w.healthy = true;
            w.api_ready_port = port_ready;
        }
        let clock = FakeClock::default();
        let sup = Supervisor::new(spawner.clone(), clock.clone(), Policy::default(), 47821);
        (sup, spawner, clock)
    }

    fn ready(sup: &mut Supervisor<FakeSpawner, FakeClock>) {
        sup.start();
        sup.tick();
        assert_eq!(sup.state(), &State::Ready);
    }

    #[test]
    fn happy_path_starts_the_api_then_alerts() {
        let (mut sup, sp, _) = setup(Some(47821));
        assert_eq!(sup.start(), vec![State::WaitingReady]);
        assert_eq!(sp.requested_ports(Kind::Api), vec![47821]);
        assert_eq!(sup.tick(), vec![State::Ready]);
        assert_eq!(sup.api_port(), Some(47821));
        assert_eq!(sp.requested_ports(Kind::Alerts), vec![47821]);
        assert_eq!(sup.alerts_state(), AlertsState::Running);
        assert!(sup.tick().is_empty());
    }

    #[test]
    fn waits_for_both_the_ready_line_and_health() {
        let (mut sup, sp, clock) = setup(None);
        sup.start();
        clock.advance(Duration::from_secs(1));
        assert!(sup.tick().is_empty());
        sp.last(Kind::Api).0.borrow_mut().port = Some(50001);
        sp.0.borrow_mut().healthy = false;
        assert!(sup.tick().is_empty());
        sp.0.borrow_mut().healthy = true;
        assert_eq!(sup.tick(), vec![State::Ready]);
        assert_eq!(sup.api_port(), Some(50001));
    }

    #[test]
    fn ready_timeout_fails_and_kills_the_api() {
        let (mut sup, sp, clock) = setup(None);
        sup.start();
        clock.advance(Duration::from_secs(89));
        assert!(sup.tick().is_empty());
        clock.advance(Duration::from_secs(2));
        let changes = sup.tick();
        assert!(matches!(changes.as_slice(), [State::Failed(m)] if m.contains("90 seconds")));
        assert!(sp.last(Kind::Api).0.borrow().terminated);
        assert!(sp.children(Kind::Alerts).is_empty());
        assert!(sup.tick().is_empty(), "Failed is terminal");
    }

    #[test]
    fn output_keeps_the_ready_deadline_moving_up_to_the_hard_cap() {
        let (mut sup, sp, clock) = setup(None);
        sup.start();
        let api = sp.last(Kind::Api);
        for i in 1..=5 {
            clock.advance(Duration::from_secs(80));
            api.0.borrow_mut().output = i;
            assert!(sup.tick().is_empty(), "still waiting after {i} x 80 s");
        }
        // 400 s in, silent now: the 90 s of silence run out at 490 s.
        clock.advance(Duration::from_secs(85));
        assert!(sup.tick().is_empty());
        clock.advance(Duration::from_secs(10));
        assert!(matches!(sup.tick().as_slice(), [State::Failed(_)]));

        // A chatty API still stops at the hard cap (600 s).
        let (mut sup, sp, clock) = setup(None);
        sup.start();
        let api = sp.last(Kind::Api);
        for i in 1..=8 {
            clock.advance(Duration::from_secs(80));
            api.0.borrow_mut().output = i;
            sup.tick();
        }
        assert!(matches!(sup.state(), State::Failed(_)), "640 s > 600 s");
    }

    #[test]
    fn a_slow_start_policy_allows_five_minutes_of_silence() {
        assert_eq!(
            Policy::for_boot(true).ready_timeout,
            Duration::from_secs(300)
        );
        assert_eq!(
            Policy::for_boot(false).ready_timeout,
            Duration::from_secs(90)
        );
        let spawner = FakeSpawner::default();
        let clock = FakeClock::default();
        let mut sup = Supervisor::new(spawner, clock.clone(), Policy::for_boot(true), 47821);
        sup.start();
        clock.advance(Duration::from_secs(299));
        assert!(sup.tick().is_empty());
        clock.advance(Duration::from_secs(2));
        assert!(matches!(sup.tick().as_slice(), [State::Failed(m)] if m.contains("300 seconds")));
    }

    #[test]
    fn a_bind_failure_on_the_fixed_port_is_retried_once_on_port_zero() {
        let (mut sup, sp, clock) = setup(None);
        sup.start();
        crash(&sp.last(Kind::Api), EXIT_STARTUP_FAILED);
        assert_eq!(sup.tick(), vec![State::Restarting(1)]);
        clock.advance(Duration::from_secs(1));
        assert_eq!(sup.tick(), vec![State::WaitingReady]);
        assert_eq!(sp.requested_ports(Kind::Api), vec![47821, 0]);
        sp.last(Kind::Api).0.borrow_mut().port = Some(50077);
        assert_eq!(sup.tick(), vec![State::Ready]);
        assert_eq!(sup.api_port(), Some(50077));
    }

    #[test]
    fn any_pre_ready_crash_on_a_fixed_port_retries_on_port_zero() {
        let (mut sup, sp, clock) = setup(None);
        sup.start();
        crash(&sp.last(Kind::Api), 1);
        assert_eq!(sup.tick(), vec![State::Restarting(1)]);
        clock.advance(Duration::from_secs(1));
        sup.tick();
        assert_eq!(sp.requested_ports(Kind::Api), vec![47821, 0]);
    }

    #[test]
    fn startup_failure_on_port_zero_is_fatal_without_more_retries() {
        let (mut sup, sp, clock) = setup(None);
        sup.start();
        crash(&sp.last(Kind::Api), EXIT_STARTUP_FAILED);
        sup.tick();
        clock.advance(Duration::from_secs(1));
        sup.tick();
        crash(&sp.last(Kind::Api), EXIT_STARTUP_FAILED);
        assert!(matches!(sup.tick().as_slice(), [State::Failed(_)]));
        assert_eq!(sp.children(Kind::Api).len(), 2);
    }

    #[test]
    fn a_requested_port_zero_that_fails_to_start_is_fatal_at_once() {
        let spawner = FakeSpawner::default();
        let clock = FakeClock::default();
        let mut sup = Supervisor::new(spawner.clone(), clock, Policy::default(), 0);
        sup.start();
        crash(&spawner.last(Kind::Api), EXIT_STARTUP_FAILED);
        assert!(matches!(sup.tick().as_slice(), [State::Failed(_)]));
        assert_eq!(spawner.children(Kind::Api).len(), 1);
    }

    #[test]
    fn after_a_crash_the_same_port_is_tried_first_then_port_zero() {
        let (mut sup, sp, clock) = setup(Some(50002));
        ready(&mut sup);
        crash(&sp.last(Kind::Api), 1);
        sup.tick();
        clock.advance(Duration::from_secs(1));
        sup.tick();
        // the restart cannot bind 50002 (someone took it) and dies before it is ready
        sp.last(Kind::Api).0.borrow_mut().port = None;
        crash(&sp.last(Kind::Api), EXIT_STARTUP_FAILED);
        assert_eq!(sup.tick(), vec![State::Restarting(2)]);
        clock.advance(Duration::from_secs(2));
        sup.tick();
        assert_eq!(sp.requested_ports(Kind::Api), vec![47821, 50002, 0]);
    }

    #[test]
    fn restarts_on_the_actual_port_after_a_crash_and_restarts_alerts() {
        let (mut sup, sp, clock) = setup(Some(50002));
        ready(&mut sup);
        crash(&sp.last(Kind::Api), 1);
        assert_eq!(sup.tick(), vec![State::Restarting(1)]);
        assert!(
            sp.last(Kind::Alerts).0.borrow().terminated,
            "alerts stop with the API"
        );
        assert_eq!(sup.alerts_state(), AlertsState::Off);
        assert!(sup.tick().is_empty(), "backoff not over");
        clock.advance(Duration::from_millis(600));
        assert_eq!(sup.tick(), vec![State::WaitingReady]);
        assert_eq!(sp.requested_ports(Kind::Api), vec![47821, 50002]);
        assert_eq!(sup.tick(), vec![State::Ready]);
        assert_eq!(sp.children(Kind::Alerts).len(), 2);
    }

    #[test]
    fn crash_loop_fails_after_three_restarts_within_a_minute() {
        let (mut sup, sp, clock) = setup(Some(47821));
        ready(&mut sup);
        for n in 1..=3 {
            crash(&sp.last(Kind::Api), 1);
            assert_eq!(sup.tick(), vec![State::Restarting(n)]);
            clock.advance(Duration::from_secs(3));
            sup.tick(); // WaitingReady
            assert_eq!(sup.tick(), vec![State::Ready]);
        }
        crash(&sp.last(Kind::Api), 1);
        assert!(
            matches!(sup.tick().as_slice(), [State::Failed(m)] if m.contains("keeps crashing"))
        );
        assert_eq!(sp.children(Kind::Api).len(), 4);
        clock.advance(Duration::from_secs(120));
        assert!(sup.tick().is_empty());
    }

    #[test]
    fn spaced_out_crashes_never_trip_the_loop_guard() {
        let (mut sup, sp, clock) = setup(Some(47821));
        ready(&mut sup);
        for _ in 0..6 {
            crash(&sp.last(Kind::Api), 1);
            assert_eq!(sup.tick(), vec![State::Restarting(1)]);
            clock.advance(Duration::from_secs(61));
            sup.tick();
            assert_eq!(sup.tick(), vec![State::Ready]);
        }
    }

    #[test]
    fn an_alerts_spawn_failure_is_not_fatal() {
        let (mut sup, sp, clock) = setup(Some(47821));
        sp.0.borrow_mut().fail_spawn = Some(Kind::Alerts);
        sup.start();
        assert_eq!(sup.tick(), vec![State::Ready]);
        assert!(matches!(sup.alerts_state(), AlertsState::Backoff(_)));
        for _ in 0..10 {
            clock.advance(Duration::from_secs(2));
            assert!(sup.tick().is_empty());
        }
        assert_eq!(sup.state(), &State::Ready);
        assert_eq!(sup.alerts_state(), AlertsState::GaveUp);
    }

    #[test]
    fn a_crashing_alerts_service_is_restarted_without_touching_the_api() {
        let (mut sup, sp, clock) = setup(Some(47821));
        ready(&mut sup);
        crash(&sp.last(Kind::Alerts), 1);
        assert!(sup.tick().is_empty());
        assert!(matches!(sup.alerts_state(), AlertsState::Backoff(_)));
        clock.advance(Duration::from_secs(1));
        assert!(sup.tick().is_empty());
        assert_eq!(sup.alerts_state(), AlertsState::Running);
        assert_eq!(sp.children(Kind::Alerts).len(), 2);
        assert_eq!(sp.children(Kind::Api).len(), 1);
    }

    #[test]
    fn an_api_spawn_failure_is_failed() {
        let (mut sup, sp, _) = setup(None);
        sp.0.borrow_mut().fail_spawn = Some(Kind::Api);
        assert!(matches!(sup.start().as_slice(), [State::Failed(m)] if m.contains("boom")));
    }

    #[test]
    fn shutdown_terminates_alerts_then_api() {
        let (mut sup, sp, _) = setup(Some(47821));
        ready(&mut sup);
        sup.shutdown();
        assert!(sp.last(Kind::Alerts).0.borrow().terminated);
        assert!(sp.last(Kind::Api).0.borrow().terminated);
        assert!(!sp.last(Kind::Api).0.borrow().killed);
        assert!(
            sp.last(Kind::Api).0.borrow().remnants_killed,
            "the group is swept after the leader exits"
        );
        assert!(sp.last(Kind::Alerts).0.borrow().remnants_killed);
        assert!(sup.tick().is_empty());
    }

    #[test]
    fn shutdown_kills_what_ignores_sigterm_after_the_grace_period() {
        let (mut sup, sp, clock) = setup(Some(47821));
        sp.0.borrow_mut().ignore_term = true;
        ready(&mut sup);
        let before = clock.now();
        sup.shutdown();
        assert!(sp.last(Kind::Api).0.borrow().killed);
        assert!(sp.last(Kind::Alerts).0.borrow().killed);
        assert!(
            clock.now() - before >= Duration::from_secs(10),
            "5 s grace each"
        );
    }
}
