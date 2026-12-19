use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use ahrena_vpn_helper::config::{SOCKET_MODE, SOCKET_PATH, WORK_ROOT, built_team_id};
use ahrena_vpn_helper::engine_path::locate_engine;
use ahrena_vpn_helper::log::{Logger, StderrSink};
use ahrena_vpn_helper::peer::PeerPolicy;
use ahrena_vpn_helper::platform::system_code_signature;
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
    let policy = PeerPolicy::for_team(built_team_id(), checker).map_err(|e| e.to_string())?;
    let exe = std::env::current_exe().map_err(|e| format!("cannot find itself: {e}"))?;
    let engine = locate_engine(&exe).map_err(|e| e.to_string())?;
    let config = SupervisorConfig::new(
        engine,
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
