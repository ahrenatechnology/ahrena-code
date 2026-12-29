use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use ahrena_vpn_helper::bundle_version::bundle_version;
use ahrena_vpn_helper::config::{
    DEFAULT_ENGINE_IDENTIFIER, ENGINE_INSTALL_DIR, SOCKET_MODE, SOCKET_PATH, WORK_ROOT,
    built_client_pins, built_engine_pins, built_team_id,
};
use ahrena_vpn_helper::engine_install::{EngineGuard, EnginePolicy};
use ahrena_vpn_helper::engine_path::locate_engine;
use ahrena_vpn_helper::log::{Logger, StderrSink};
use ahrena_vpn_helper::peer::{CLIENT_IDENTIFIER, PeerPolicy};
use ahrena_vpn_helper::pin::Pins;
use ahrena_vpn_helper::platform::{system_code_signature, system_engine_signature};
use ahrena_vpn_helper::redact::SecretRegistry;
use ahrena_vpn_helper::replacement::{FileImage, ProcessExit, Retirement};
use ahrena_vpn_helper::server::Server;
use ahrena_vpn_helper::supervisor::{Supervisor, SupervisorConfig};

/// How often the helper looks for an update that replaced it.
const REPLACEMENT_CHECK_INTERVAL: Duration = Duration::from_secs(5);

/// Ends the process with success; launchd (`KeepAlive`) starts it again.
struct ExitProcess;

impl ProcessExit for ExitProcess {
    fn exit(&self) {
        std::process::exit(0);
    }
}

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
    // Recorded first, so an update that lands during startup is still seen.
    let exe = std::env::current_exe().map_err(|e| format!("cannot find itself: {e}"))?;
    let image = FileImage::record(&exe).map_err(|e| format!("cannot find itself: {e}"))?;
    let checker =
        system_code_signature().ok_or("code-signing checks are not available on this platform")?;
    let client_pins = pins("client", built_client_pins(), logger)?;
    let engine_pins = pins("engine", built_engine_pins(), logger)?;
    // The build script refuses a team id without pins; this is the same rule
    // at runtime, so a helper built another way still does not fail open.
    for (what, list) in [("client", &client_pins), ("engine", &engine_pins)] {
        list.require_when_signed(built_team_id())
            .map_err(|e| format!("{what} pins: {e}"))?;
    }
    let policy = PeerPolicy::for_team(built_team_id(), CLIENT_IDENTIFIER, checker)
        .map_err(|e| e.to_string())?
        .with_pins(client_pins);
    let bundled = locate_engine(&exe).map_err(|e| e.to_string())?;
    let signature =
        system_engine_signature(built_team_id(), DEFAULT_ENGINE_IDENTIFIER, engine_pins)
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
    let supervisor = Arc::new(
        Supervisor::new(config, logger.clone()).map_err(|e| format!("work directory: {e}"))?,
    );
    let listener = bind_socket(Path::new(SOCKET_PATH)).map_err(|e| format!("socket: {e}"))?;
    logger.info("listening");
    let retirement = Arc::new(Retirement::new(
        Box::new(image),
        Arc::clone(&supervisor),
        Box::new(ExitProcess),
        logger.clone(),
    ));
    Arc::clone(&retirement).watch(REPLACEMENT_CHECK_INTERVAL);
    let server = Server::new(listener, policy, supervisor, logger.clone())
        .with_retirement(retirement)
        .with_version(bundle_version(&exe));
    Arc::new(server)
        .run()
        .map_err(|e| format!("server stopped: {e}"))
}

/// Parse a build-time pin list. A list that does not parse stops the helper:
/// treating it as "off" would silently drop a pin packaging meant to set.
fn pins(what: &str, text: &str, logger: &Logger) -> Result<Pins, String> {
    let pins = Pins::parse(text).map_err(|e| format!("{what} pins: {e}"))?;
    if !pins.is_enforced() {
        logger.info(&format!(
            "{what} cdhash pinning is off (development build): team and identifier only"
        ));
    }
    Ok(pins)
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
