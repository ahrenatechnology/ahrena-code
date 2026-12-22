#![allow(dead_code)]

pub mod replacement;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use ahrena_vpn_helper::engine_install::{
    EngineGuard, EngineIdentity, EnginePolicy, EngineSignature,
};
use ahrena_vpn_helper::engine_path::{EngineError, check_engine_file};
use ahrena_vpn_helper::log::{Logger, MemorySink};
use ahrena_vpn_helper::protocol::{State, StatusReport};
use ahrena_vpn_helper::redact::SecretRegistry;
use ahrena_vpn_helper::supervisor::{Supervisor, SupervisorConfig};

/// Stands in for the Security framework: a file's identity is a checksum of
/// its content, and `verdict` can be flipped to refuse every file.
#[derive(Default)]
pub struct ContentSignature {
    pub reject: std::sync::atomic::AtomicBool,
}

pub struct Shared(pub Arc<ContentSignature>);

impl EngineSignature for Shared {
    fn verify(&self, path: &Path) -> Result<EngineIdentity, EngineError> {
        if self.0.reject.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(EngineError::SignatureInvalid);
        }
        let bytes = std::fs::read(path).map_err(|e| EngineError::Install(e.kind()))?;
        let sum = bytes.iter().fold(0u64, |acc, b| {
            acc.wrapping_mul(31).wrapping_add(u64::from(*b))
        });
        Ok(EngineIdentity::new(sum.to_be_bytes().to_vec()))
    }
}

/// A guard that runs `bundled` through a copy in `install_dir`, as the
/// helper does with the engine in the app bundle.
pub fn guard_for(bundled: &Path, install_dir: &Path) -> (EngineGuard, Arc<ContentSignature>) {
    let signature = Arc::new(ContentSignature::default());
    // SAFETY: geteuid has no preconditions and cannot fail.
    let uid = unsafe { libc::geteuid() };
    let guard = EngineGuard::new(
        check_engine_file(bundled).expect("bundled engine is a valid engine file"),
        install_dir.to_path_buf(),
        EnginePolicy::trusting(uid),
        Box::new(Shared(signature.clone())),
    );
    (guard, signature)
}

pub struct Env {
    pub _tmp: tempfile::TempDir,
    pub work_root: PathBuf,
    pub sink: Arc<MemorySink>,
    pub supervisor: Supervisor,
    pub engine: PathBuf,
    pub signature: Arc<ContentSignature>,
}

pub fn env() -> Env {
    env_with(Duration::from_secs(10))
}

pub fn env_with(connect_timeout: Duration) -> Env {
    let tmp = tempfile::tempdir().expect("tempdir");
    let work_root = tmp.path().join("w");
    let engine_path = PathBuf::from(env!("CARGO_BIN_EXE_fake-engine"));
    let (guard, signature) = guard_for(&engine_path, &tmp.path().join("installed"));
    let engine = guard.prepare().expect("fake engine installs");
    let sink = Arc::new(MemorySink::default());
    let logger = Logger::new(sink.clone(), SecretRegistry::default());
    let config = SupervisorConfig::new(
        guard,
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
        signature,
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
    let (guard, _) = guard_for(
        &existing.engine,
        &existing._tmp.path().join("installed-again"),
    );
    let config = SupervisorConfig::new(
        guard,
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
