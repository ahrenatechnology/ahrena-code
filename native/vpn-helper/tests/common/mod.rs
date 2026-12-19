#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use ahrena_vpn_helper::engine_path::check_engine_file;
use ahrena_vpn_helper::log::{Logger, MemorySink};
use ahrena_vpn_helper::protocol::{State, StatusReport};
use ahrena_vpn_helper::redact::SecretRegistry;
use ahrena_vpn_helper::supervisor::{Supervisor, SupervisorConfig};

pub struct Env {
    pub _tmp: tempfile::TempDir,
    pub work_root: PathBuf,
    pub sink: Arc<MemorySink>,
    pub supervisor: Supervisor,
    pub engine: PathBuf,
}

pub fn env() -> Env {
    env_with(Duration::from_secs(10))
}

pub fn env_with(connect_timeout: Duration) -> Env {
    let tmp = tempfile::tempdir().expect("tempdir");
    let work_root = tmp.path().join("w");
    let engine_path = PathBuf::from(env!("CARGO_BIN_EXE_fake-engine"));
    let engine = check_engine_file(&engine_path).expect("fake engine is a valid engine file");
    let sink = Arc::new(MemorySink::default());
    let logger = Logger::new(sink.clone(), SecretRegistry::default());
    let config = SupervisorConfig::new(
        engine.clone(),
        work_root.clone(),
        connect_timeout,
        Duration::from_secs(3),
    );
    let supervisor = Supervisor::new(config, logger).expect("supervisor");
    Env {
        _tmp: tmp,
        work_root,
        sink,
        supervisor,
        engine: engine.as_path().to_path_buf(),
    }
}

pub fn profile(host: &str) -> String {
    format!(
        "client\ndev tun\nproto udp\nremote {host} 1194\n<key>\n-----BEGIN PRIVATE KEY-----\n\
         MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n-----END PRIVATE KEY-----\n</key>\n"
    )
}

pub fn federated_profile(host: &str) -> String {
    format!(
        "{}auth-user-pass\nauth-federate\nauth-retry interact\n",
        profile(host)
    )
}

pub fn wait_for(supervisor: &Supervisor, want: State) -> StatusReport {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let status = supervisor.status();
        if status.state == want {
            return status;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for {want:?}, last {status:?}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

pub fn wait_for_log(sink: &MemorySink, needle: &str) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !sink.lines().iter().any(|l| l.contains(needle)) {
        assert!(
            Instant::now() < deadline,
            "timed out waiting for log line {needle:?}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

pub fn session_dirs(work_root: &Path) -> Vec<PathBuf> {
    match std::fs::read_dir(work_root) {
        Ok(entries) => entries.map(|e| e.expect("entry").path()).collect(),
        Err(_) => Vec::new(),
    }
}

pub fn env_in(existing: &Env) -> Supervisor {
    let config = SupervisorConfig::new(
        check_engine_file(&existing.engine).expect("engine"),
        existing.work_root.clone(),
        Duration::from_secs(10),
        Duration::from_secs(3),
    );
    Supervisor::new(
        config,
        Logger::new(existing.sink.clone(), SecretRegistry::default()),
    )
    .expect("supervisor")
}
