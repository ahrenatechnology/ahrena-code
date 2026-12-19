use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use ahrena_vpn_helper::config::{
    DEFAULT_ENGINE_IDENTIFIER, ENGINE_INSTALL_DIR, SOCKET_MODE, SOCKET_PATH, WORK_ROOT,
    built_team_id,
};
use ahrena_vpn_helper::engine_install::{EngineGuard, EnginePolicy};
use ahrena_vpn_helper::engine_path::locate_engine;
use ahrena_vpn_helper::log::{Logger, StderrSink};
use ahrena_vpn_helper::peer::{CLIENT_IDENTIFIER, PeerPolicy};
use ahrena_vpn_helper::platform::{system_code_signature, system_engine_signature};
use ahrena_vpn_helper::redact::SecretRegistry;
use ahrena_vpn_helper::server::Server;
use ahrena_vpn_helper::supervisor::{Supervisor, SupervisorConfig};

fn main() -> ExitCode {
    let logger = Logger::new(Arc::new(StderrSink::new()), SecretRegistry::default());
    match run(&logger) {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            logger.info(&format!("cannot start: {reason}"));
            ExitCode::FAILURE
        }
    }
}

fn run(logger: &Logger) -> Result<(), String> {
    let checker =
        system_code_signature().ok_or("code-signing checks are not available on this platform")?;
    let policy = PeerPolicy::for_team(built_team_id(), CLIENT_IDENTIFIER, checker)
        .map_err(|e| e.to_string())?;
    let exe = std::env::current_exe().map_err(|e| format!("cannot find itself: {e}"))?;
    let bundled = locate_engine(&exe).map_err(|e| e.to_string())?;
    let signature = system_engine_signature(built_team_id(), DEFAULT_ENGINE_IDENTIFIER)
        .ok_or("code-signing checks are not available on this platform")?
        .map_err(|e| e.to_string())?;
    let guard = EngineGuard::new(
        bundled,
        ENGINE_INSTALL_DIR.into(),
        EnginePolicy::root_only(),
        signature,
    );
    // Fail at startup rather than at the first connect. The same checks run
    // again before every engine start.
    guard.prepare().map_err(|e| format!("engine: {e}"))?;
    let config = SupervisorConfig::new(
        guard,
        WORK_ROOT.into(),
        Duration::from_secs(30),
        Duration::from_secs(5),
    );
    let supervisor =
        Supervisor::new(config, logger.clone()).map_err(|e| format!("work directory: {e}"))?;
    let listener = bind_socket(Path::new(SOCKET_PATH)).map_err(|e| format!("socket: {e}"))?;
    logger.info("listening");
    Server::new(listener, policy, Arc::new(supervisor), logger.clone())
        .run()
        .map_err(|e| format!("server stopped: {e}"))
}

/// Bind the socket, replacing a stale one left by a previous run.
fn bind_socket(path: &Path) -> std::io::Result<UnixListener> {
    match fs::symlink_metadata(path) {
        Ok(_) => fs::remove_file(path)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    let listener = UnixListener::bind(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(SOCKET_MODE))?;
    Ok(listener)
}
