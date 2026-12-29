mod common;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use ahrena_vpn_helper::log::{Logger, MemorySink};
use ahrena_vpn_helper::protocol::State;
use ahrena_vpn_helper::redact::SecretRegistry;
use ahrena_vpn_helper::replacement::{Retirement, StartOutcome};
use ahrena_vpn_helper::supervisor::Supervisor;
use common::replacement::{Exits, Image};
use common::{federated_profile, profile, session_dirs, wait_for};

struct Harness {
    supervisor: Arc<Supervisor>,
    retirement: Arc<Retirement>,
    replaced: Arc<AtomicBool>,
    exits: Arc<AtomicUsize>,
    sink: Arc<MemorySink>,
    work_root: std::path::PathBuf,
    _tmp: tempfile::TempDir,
}

fn harness() -> Harness {
    let env = common::env();
    let supervisor = Arc::new(env.supervisor);
    let replaced = Arc::new(AtomicBool::new(false));
    let exits = Arc::new(AtomicUsize::new(0));
    let retirement = Arc::new(Retirement::new(
        Box::new(Image(Arc::clone(&replaced))),
        Arc::clone(&supervisor),
        Box::new(Exits(Arc::clone(&exits))),
        Logger::new(env.sink.clone(), SecretRegistry::default()),
    ));
    Harness {
        supervisor,
        retirement,
        replaced,
        exits,
        sink: env.sink,
        work_root: env.work_root,
        _tmp: env._tmp,
    }
}

impl Harness {
    fn replace(&self) {
        self.replaced.store(true, Ordering::SeqCst);
    }

    fn exits(&self) -> usize {
        self.exits.load(Ordering::SeqCst)
    }

    fn connect(&self) {
        let outcome = self.retirement.start(&profile("connect.test"));
        assert!(matches!(outcome, StartOutcome::Ran(Ok(()))));
        wait_for(&self.supervisor, State::Connected);
    }

    fn disconnect(&self) {
        self.supervisor.stop().expect("stop");
        wait_for(&self.supervisor, State::Idle);
    }
}

#[test]
fn an_unchanged_executable_keeps_serving() {
    let h = harness();
    assert!(!h.retirement.exit_if_due());
    h.connect();
    h.disconnect();
    assert!(!h.retirement.exit_if_due());
    assert_eq!(h.exits(), 0);
}

#[test]
fn a_replaced_executable_exits_when_idle() {
    let h = harness();
    h.replace();
    assert!(h.retirement.exit_if_due());
    assert_eq!(h.exits(), 1);
    let lines = h.sink.lines();
    assert!(
        lines
            .iter()
            .any(|l| l.contains("executable replaced; exiting")),
        "{lines:?}"
    );
}

#[test]
fn a_replaced_executable_waits_for_the_session_to_end() {
    let h = harness();
    h.connect();
    h.replace();
    assert!(!h.retirement.exit_if_due());
    assert_eq!(h.exits(), 0);
    h.disconnect();
    assert!(h.retirement.exit_if_due());
    assert_eq!(h.exits(), 1);
}

#[test]
fn a_start_after_replacement_is_refused_and_exits_once_answered() {
    let h = harness();
    h.replace();
    let outcome = h.retirement.start(&profile("connect.test"));
    assert!(matches!(outcome, StartOutcome::Refused(_)));
    assert!(!h.retirement.exit_if_due(), "the reply is not written yet");
    assert_eq!(h.exits(), 0);
    drop(outcome);
    assert_eq!(h.exits(), 1);
    assert_eq!(h.supervisor.status().state, State::Idle);
    assert!(session_dirs(&h.work_root).is_empty());
}

/// #1013/AC-1
#[test]
fn a_start_after_replacement_stops_an_engine_stuck_reconnecting_and_exits() {
    let h = harness();
    let outcome = h.retirement.start(&profile("reconnecting.test"));
    assert!(matches!(outcome, StartOutcome::Ran(Ok(()))));
    wait_for(&h.supervisor, State::Connecting);
    h.replace();
    assert!(!h.retirement.exit_if_due(), "the engine still runs");
    let outcome = h.retirement.start(&profile("connect.test"));
    assert!(matches!(outcome, StartOutcome::Refused(_)));
    drop(outcome);
    wait_for(&h.supervisor, State::Idle);
    assert!(h.retirement.exit_if_due());
    assert_eq!(h.exits(), 1);
    assert!(session_dirs(&h.work_root).is_empty());
}

#[test]
fn a_start_after_replacement_stops_an_engine_waiting_for_a_sign_in_and_exits() {
    let h = harness();
    let outcome = h.retirement.start(&federated_profile("federated.test"));
    assert!(matches!(outcome, StartOutcome::Ran(Ok(()))));
    wait_for(&h.supervisor, State::AwaitingInput);
    h.replace();
    let outcome = h.retirement.start(&profile("connect.test"));
    assert!(matches!(outcome, StartOutcome::Refused(_)));
    drop(outcome);
    wait_for(&h.supervisor, State::Idle);
    assert!(h.retirement.exit_if_due());
    assert_eq!(h.exits(), 1);
}

/// #1013/AC-2
#[test]
fn a_start_refused_during_a_session_leaves_the_session_alone() {
    let h = harness();
    h.connect();
    h.replace();
    let outcome = h.retirement.start(&profile("connect.test"));
    assert!(matches!(outcome, StartOutcome::Refused(_)));
    drop(outcome);
    assert_eq!(h.exits(), 0);
    assert_eq!(h.supervisor.status().state, State::Connected);
    h.disconnect();
}

#[test]
fn an_engine_that_fails_its_checks_does_not_make_the_helper_exit() {
    let env = common::env();
    env.signature.reject.store(true, Ordering::SeqCst);
    let exits = Arc::new(AtomicUsize::new(0));
    let retirement = Retirement::new(
        Box::new(Image(Arc::default())),
        Arc::new(env.supervisor),
        Box::new(Exits(Arc::clone(&exits))),
        Logger::new(env.sink, SecretRegistry::default()),
    );
    let outcome = retirement.start(&profile("connect.test"));
    assert!(matches!(outcome, StartOutcome::Ran(Err(_))));
    assert!(!retirement.exit_if_due());
    assert_eq!(exits.load(Ordering::SeqCst), 0);
}

#[test]
fn the_watcher_notices_a_replacement_without_any_request() {
    let h = harness();
    Arc::clone(&h.retirement).watch(Duration::from_millis(10));
    h.replace();
    let deadline = Instant::now() + Duration::from_secs(10);
    while h.exits() == 0 {
        assert!(Instant::now() < deadline, "never asked to exit");
        std::thread::sleep(Duration::from_millis(10));
    }
}
