//! The engine's lifecycle: start, answer prompts, report status, stop.
//!
//! One session at a time. A monitor thread owns the engine process and its
//! management connection; callers only read and change the shared state.

use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use thiserror::Error;

use crate::engine_install::{EngineGuard, PreparedEngine};
use crate::engine_path::EngineError;
use crate::log::Logger;
use crate::management::PendingChallenge;
use crate::management::{
    AnswerError, EngineState, Event, STARTUP_COMMANDS, answer_commands, parse_line,
};
use crate::protocol::{FailureCode, Prompt, PromptKind, State, StatusReport};
use crate::sanitizer::{SanitizeError, sanitize};
use crate::workdir::{SessionDir, WorkDirError, clear_stale};

/// What the engine runs with: no inherited environment beyond this.
const ENGINE_PATH_ENV: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
const MAX_ENGINE_LINE_BYTES: usize = 32 * 1024;

/// What AWS Client VPN expects in the first credential exchange of a
/// federated sign-in. Public values, not credentials: the real sign-in is the
/// CRV1 challenge that follows.
const FEDERATED_USERNAME: &str = "N/A";
const FEDERATED_PASSWORD: &str = "ACS::35001";
const POLL_INTERVAL: Duration = Duration::from_millis(20);
const READ_TIMEOUT: Duration = Duration::from_millis(200);

#[non_exhaustive]
pub struct SupervisorConfig {
    /// The one executable that may be started. Fixed by the helper, never
    /// taken from a request.
    pub engine: EngineGuard,
    pub work_root: PathBuf,
    /// How long the engine has to connect to the management socket.
    pub connect_timeout: Duration,
    /// How long the engine has to exit after a stop before it is killed.
    pub stop_grace: Duration,
}

#[derive(Debug, Error)]
#[non_exhaustive]
pub enum SupervisorError {
    #[error("profile refused: {0}")]
    InvalidProfile(#[from] SanitizeError),
    #[error("a session is already running")]
    Busy,
    #[error("no session is running")]
    NotRunning,
    #[error("the engine is not waiting for that answer")]
    NoPrompt,
    #[error("answer refused: {0}")]
    InvalidAnswer(#[from] AnswerError),
    #[error("work directory: {0}")]
    WorkDir(#[from] WorkDirError),
    #[error("the engine failed its checks: {0}")]
    Engine(#[from] EngineError),
    #[error("the engine could not be started ({0:?})")]
    EngineStart(io::ErrorKind),
    #[error("could not reach the engine ({0:?})")]
    Management(io::ErrorKind),
}

/// Why a session failed: a code for the app and an English line for the log.
#[derive(Debug, Clone, Copy)]
struct Failure {
    code: FailureCode,
    detail: &'static str,
}

impl Failure {
    const MANAGEMENT_UNUSABLE: Self = Self::new(
        FailureCode::ManagementUnavailable,
        "could not use the management connection",
    );

    const fn new(code: FailureCode, detail: &'static str) -> Self {
        Self { code, detail }
    }
}

#[derive(Debug)]
struct Session {
    phase: State,
    prompt: Option<Prompt>,
    failure: Option<Failure>,
    writer: Option<UnixStream>,
    stop_requested: bool,
    federated: bool,
    pending_challenge: Option<PendingChallenge>,
    placeholder_sent: bool,
    /// `STARTUP_COMMANDS` already answers the hold the engine starts in; every
    /// later one, after a soft restart, has to be released on its own.
    startup_hold_pending: bool,
}

impl Session {
    fn idle() -> Self {
        Self {
            phase: State::Idle,
            prompt: None,
            failure: None,
            writer: None,
            stop_requested: false,
            federated: false,
            pending_challenge: None,
            placeholder_sent: false,
            startup_hold_pending: true,
        }
    }

    fn is_running(&self) -> bool {
        !matches!(self.phase, State::Idle | State::Failed)
    }

    fn report(&self) -> StatusReport {
        StatusReport {
            state: self.phase,
            prompt: self.prompt.clone(),
            failure: self.failure.map(|f| f.code),
            failure_detail: self.failure.map(|f| f.detail.to_owned()),
            federated: self.federated,
            version: None,
        }
    }
}

struct Shared {
    config: SupervisorConfig,
    logger: Logger,
    session: Mutex<Session>,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Session> {
        self.session.lock().unwrap_or_else(|e| e.into_inner())
    }
}

pub struct Supervisor {
    shared: Arc<Shared>,
}

/// Everything a started session holds, handed to its monitor thread.
struct Launched {
    child: Child,
    listener: UnixListener,
    dir: SessionDir,
    output: Vec<JoinHandle<()>>,
}

impl SupervisorConfig {
    pub fn new(
        engine: EngineGuard,
        work_root: PathBuf,
        connect_timeout: Duration,
        stop_grace: Duration,
    ) -> Self {
        Self {
            engine,
            work_root,
            connect_timeout,
            stop_grace,
        }
    }
}

impl Supervisor {
    /// Build a supervisor and remove sessions a previous run left behind.
    pub fn new(config: SupervisorConfig, logger: Logger) -> io::Result<Self> {
        clear_stale(&config.work_root)?;
        Ok(Self {
            shared: Arc::new(Shared {
                config,
                logger,
                session: Mutex::new(Session::idle()),
            }),
        })
    }

    pub fn status(&self) -> StatusReport {
        self.shared.lock().report()
    }

    /// Whether a session holds the engine, from the accepted start until its
    /// cleanup is done. A failed session is over.
    pub fn is_running(&self) -> bool {
        self.shared.lock().is_running()
    }

    /// Vet `profile`, write it privately and start the bundled engine on it.
    pub fn start(&self, profile: &str) -> Result<(), SupervisorError> {
        let sanitized = sanitize(profile)?;
        self.claim(sanitized.is_federated())?;
        match self.launch(&sanitized) {
            Ok(launched) => {
                let shared = Arc::clone(&self.shared);
                thread::spawn(move || run_session(&shared, launched));
                Ok(())
            }
            Err(error) => {
                *self.shared.lock() = Session::idle();
                self.shared.logger.secrets().clear();
                self.shared
                    .logger
                    .info("start failed before the engine ran");
                Err(error)
            }
        }
    }

    fn claim(&self, federated: bool) -> Result<(), SupervisorError> {
        let mut session = self.shared.lock();
        if session.is_running() {
            return Err(SupervisorError::Busy);
        }
        *session = Session::idle();
        session.phase = State::Starting;
        session.federated = federated;
        Ok(())
    }

    fn launch(
        &self,
        profile: &crate::sanitizer::SanitizedProfile,
    ) -> Result<Launched, SupervisorError> {
        let config = &self.shared.config;
        // Checked again before every start, not only once at startup: the
        // path returned is the only one this helper ever executes.
        let engine = config.engine.prepare()?;
        let dir = SessionDir::create(&config.work_root)?;
        let profile_path = dir.write_profile(profile)?;
        let socket = dir.management_socket_path();
        let listener =
            UnixListener::bind(&socket).map_err(|e| SupervisorError::Management(e.kind()))?;
        listener
            .set_nonblocking(true)
            .map_err(|e| SupervisorError::Management(e.kind()))?;
        let mut child = spawn_engine(&engine, &profile_path, &socket)
            .map_err(|e| SupervisorError::EngineStart(e.kind()))?;
        let output = pipe_output(&mut child, &self.shared.logger);
        self.shared.logger.info("engine started");
        Ok(Launched {
            child,
            listener,
            dir,
            output,
        })
    }

    /// Ask the engine to stop. The state moves to `idle` once it has exited.
    pub fn stop(&self) -> Result<(), SupervisorError> {
        let mut session = self.shared.lock();
        if !session.is_running() {
            return Err(SupervisorError::NotRunning);
        }
        request_stop(&mut session);
        Ok(())
    }

    /// Stop a running engine that holds no tunnel. Returns whether it asked.
    pub fn stop_unless_connected(&self) -> bool {
        let mut session = self.shared.lock();
        if !session.is_running() || matches!(session.phase, State::Connected | State::Stopping) {
            return false;
        }
        request_stop(&mut session);
        true
    }

    /// Answer the prompt `status` reported, in memory only.
    pub fn answer(
        &self,
        kind: PromptKind,
        username: Option<&str>,
        password: Option<&str>,
        challenge_response: Option<&str>,
    ) -> Result<(), SupervisorError> {
        let mut session = self.shared.lock();
        let prompt = match (&session.prompt, session.phase) {
            (Some(p), State::AwaitingInput) if p.kind == kind => p.clone(),
            _ => return Err(SupervisorError::NoPrompt),
        };
        let commands = answer_commands(&prompt, username, password, challenge_response)?;
        let secrets = self.shared.logger.secrets();
        for value in [username, password, challenge_response]
            .into_iter()
            .flatten()
        {
            secrets.register(value);
        }
        let writer = session.writer.as_mut().ok_or(SupervisorError::NotRunning)?;
        send_commands(writer, &commands).map_err(|e| SupervisorError::Management(e.kind()))?;
        session.prompt = None;
        session.phase = State::Connecting;
        Ok(())
    }
}

fn request_stop(session: &mut Session) {
    session.stop_requested = true;
    session.phase = State::Stopping;
    session.prompt = None;
}

/// The engine's arguments. The profile and the management socket are the
/// helper's own paths; nothing here comes from a request.
pub fn engine_args(profile: &Path, socket: &Path) -> Vec<OsString> {
    // `--verb 3` comes after `--config`, so it wins over whatever the profile set.
    let mut args: Vec<OsString> = vec![
        "--config".into(),
        profile.into(),
        "--verb".into(),
        "3".into(),
    ];
    args.extend(["--management".into(), socket.into(), "unix".into()]);
    args.extend(
        [
            "--management-client",
            "--management-hold",
            "--management-query-passwords",
            "--script-security",
            "1",
        ]
        .map(OsString::from),
    );
    args
}

fn spawn_engine(engine: &PreparedEngine, profile: &Path, socket: &Path) -> io::Result<Child> {
    Command::new(engine.as_path())
        .args(engine_args(profile, socket))
        .env_clear()
        .env("PATH", ENGINE_PATH_ENV)
        // OpenSSL reads its config, modules and engines from the environment
        // and from default paths. Point all three at nothing: no config, and
        // an empty root-owned directory for the loadable parts.
        .env("OPENSSL_CONF", "/dev/null")
        .env("OPENSSL_MODULES", engine.empty_dir())
        .env("OPENSSL_ENGINES", engine.empty_dir())
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
}

/// Send the engine's stdout and stderr to the log, scrubbed.
fn pipe_output(child: &mut Child, logger: &Logger) -> Vec<JoinHandle<()>> {
    let mut handles = Vec::new();
    if let Some(out) = child.stdout.take() {
        handles.push(log_stream(out, logger.clone()));
    }
    if let Some(err) = child.stderr.take() {
        handles.push(log_stream(err, logger.clone()));
    }
    handles
}

fn log_stream(stream: impl io::Read + Send + 'static, logger: Logger) -> JoinHandle<()> {
    thread::spawn(move || {
        let mut reader = BufReader::new(stream);
        let mut scrubber = logger.scrubber();
        let mut line = Vec::new();
        while let Ok(true) = read_line_bounded(&mut reader, &mut line, MAX_ENGINE_LINE_BYTES) {
            logger.engine_line(&mut scrubber, &String::from_utf8_lossy(&line));
            line.clear();
        }
    })
}

fn send_commands(writer: &mut UnixStream, commands: &[String]) -> io::Result<()> {
    for command in commands {
        writer.write_all(command.as_bytes())?;
        writer.write_all(b"\n")?;
    }
    writer.flush()
}

/// Append the next line to `line`, dropping bytes past `limit`. `Ok(false)`
/// is the end of the stream. A timeout returns an error and leaves the
/// partial line in `line`, so the caller can retry.
fn read_line_bounded(
    reader: &mut impl BufRead,
    line: &mut Vec<u8>,
    limit: usize,
) -> io::Result<bool> {
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(!line.is_empty());
        }
        let newline = available.iter().position(|&b| b == b'\n');
        let end = newline.unwrap_or(available.len());
        let room = limit.saturating_sub(line.len());
        line.extend_from_slice(&available[..end.min(room)]);
        reader.consume(newline.map_or(end, |i| i + 1));
        if newline.is_some() {
            return Ok(true);
        }
    }
}

fn run_session(shared: &Shared, mut launched: Launched) {
    let outcome = drive(shared, &mut launched);
    if launched.child.try_wait().ok().flatten().is_none() {
        let _ = launched.child.kill();
    }
    let status = launched.child.wait();
    for handle in launched.output.drain(..) {
        let _ = handle.join();
    }
    // Whatever happened, the profile does not outlive the session.
    let _ = launched.dir.remove_profile();
    drop(launched.dir);
    // Secrets go before the state does: once the state is idle, a new
    // session may start and register its own.
    shared.logger.info("session ended");
    shared.logger.secrets().clear();
    let mut session = shared.lock();
    let stopped = session.stop_requested;
    // What the engine said while it ran (a rejected login) is more precise
    // than the exit status that follows it, so it is kept.
    let reported = session.failure;
    *session = Session::idle();
    if stopped {
        return;
    }
    let exited_badly = matches!(status, Ok(s) if !s.success());
    let failure = match outcome {
        Err(failure) => Some(failure),
        Ok(()) if reported.is_some() => reported,
        Ok(()) if exited_badly => Some(Failure::new(
            FailureCode::EngineExited,
            "the engine exited with an error",
        )),
        Ok(()) => None,
    };
    if let Some(failure) = failure {
        session.phase = State::Failed;
        session.failure = Some(failure);
    }
}

/// Wait for the engine's management connection, then follow it until the
/// engine goes away. `Err` carries the failure to report.
fn drive(shared: &Shared, launched: &mut Launched) -> Result<(), Failure> {
    let stream = accept_management(shared, launched)?;
    let mut writer = stream
        .try_clone()
        .map_err(|_unusable| Failure::MANAGEMENT_UNUSABLE)?;
    writer
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|_unusable| Failure::MANAGEMENT_UNUSABLE)?;
    let _ = send_commands(&mut writer, &STARTUP_COMMANDS.map(str::to_owned));
    {
        let mut session = shared.lock();
        session.writer = Some(writer);
        if session.phase == State::Starting {
            session.phase = State::Connecting;
        }
    }
    follow_management(shared, launched, stream)
}

fn accept_management(shared: &Shared, launched: &mut Launched) -> Result<UnixStream, Failure> {
    let deadline = Instant::now() + shared.config.connect_timeout;
    loop {
        match launched.listener.accept() {
            Ok((stream, _)) => {
                stream
                    .set_nonblocking(false)
                    .map_err(|_unusable| Failure::MANAGEMENT_UNUSABLE)?;
                return Ok(stream);
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {}
            Err(_) => return Err(Failure::MANAGEMENT_UNUSABLE),
        }
        if shared.lock().stop_requested {
            return Err(Failure::new(
                FailureCode::EngineExited,
                "stopped before the engine was ready",
            ));
        }
        if matches!(launched.child.try_wait(), Ok(Some(_))) {
            return Err(Failure::new(
                FailureCode::EngineExited,
                "the engine exited before it was ready",
            ));
        }
        if Instant::now() >= deadline {
            return Err(Failure::new(
                FailureCode::ManagementTimeout,
                "the engine did not become ready in time",
            ));
        }
        thread::sleep(POLL_INTERVAL);
    }
}

fn follow_management(
    shared: &Shared,
    launched: &mut Launched,
    stream: UnixStream,
) -> Result<(), Failure> {
    stream
        .set_read_timeout(Some(READ_TIMEOUT))
        .map_err(|_unusable| Failure::MANAGEMENT_UNUSABLE)?;
    let mut reader = BufReader::new(stream);
    let mut line = Vec::new();
    let mut stop_sent: Option<Instant> = None;
    loop {
        match read_line_bounded(&mut reader, &mut line, MAX_ENGINE_LINE_BYTES) {
            Ok(false) => return Ok(()),
            Ok(true) => {
                handle_line(shared, &launched.dir, &String::from_utf8_lossy(&line));
                line.clear();
            }
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                ) => {}
            Err(_) => return Ok(()),
        }
        enforce_stop(shared, launched, &mut stop_sent);
    }
}

/// Once a stop is requested: ask nicely through management, then kill.
fn enforce_stop(shared: &Shared, launched: &mut Launched, sent: &mut Option<Instant>) {
    let mut session = shared.lock();
    if !session.stop_requested {
        return;
    }
    match *sent {
        None => {
            let asked = session
                .writer
                .as_mut()
                .is_some_and(|w| send_commands(w, &["signal SIGTERM".to_owned()]).is_ok());
            if !asked {
                let _ = launched.child.kill();
            }
            *sent = Some(Instant::now());
        }
        Some(at) if at.elapsed() >= shared.config.stop_grace => {
            let _ = launched.child.kill();
        }
        Some(_) => {}
    }
}

fn handle_line(shared: &Shared, dir: &SessionDir, line: &str) {
    let event = parse_line(line);
    // Either one shows the engine is past its first hold, reported or not.
    if matches!(event, Event::Prompt(_) | Event::State(_)) {
        shared.lock().startup_hold_pending = false;
    }
    match event {
        Event::DynamicChallenge(challenge) => {
            shared.logger.info("engine sent a dynamic challenge");
            shared.lock().pending_challenge = Some(challenge);
        }
        Event::Prompt(prompt) => {
            shared.logger.info("engine is asking for credentials");
            let mut session = shared.lock();
            if session.phase == State::Stopping {
                return;
            }
            if let Some(challenge) = session.pending_challenge.take() {
                session.phase = State::AwaitingInput;
                session.prompt = Some(challenge.into_prompt());
            } else if session.federated
                && !session.placeholder_sent
                && prompt.kind == PromptKind::Auth
            {
                session.placeholder_sent = true;
                let commands = federated_placeholder_commands();
                let secrets = shared.logger.secrets();
                secrets.register(FEDERATED_USERNAME);
                secrets.register(FEDERATED_PASSWORD);
                if let Some(writer) = session.writer.as_mut() {
                    let _ = send_commands(writer, &commands);
                }
                session.phase = State::Connecting;
            } else {
                session.phase = State::AwaitingInput;
                session.prompt = Some(prompt);
            }
        }
        Event::State(EngineState::Connected) => on_connected(shared, dir),
        Event::State(EngineState::Other) => {
            let mut session = shared.lock();
            if matches!(session.phase, State::Connected | State::Starting) {
                session.phase = State::Connecting;
            }
        }
        Event::AuthFailed => set_failure(
            shared,
            Failure::new(FailureCode::AuthFailed, "authentication failed"),
        ),
        Event::Fatal => set_failure(
            shared,
            Failure::new(
                FailureCode::EngineFatal,
                "the engine reported a fatal error",
            ),
        ),
        Event::HoldWaiting => release_hold(shared),
        Event::State(EngineState::Exiting) | Event::Other => {}
    }
}

/// The engine goes back to the management hold on every restart and waits
/// there for good unless released. A session being stopped stays held.
fn release_hold(shared: &Shared) {
    let mut session = shared.lock();
    let covered_by_startup = std::mem::take(&mut session.startup_hold_pending);
    if covered_by_startup || session.stop_requested {
        return;
    }
    if let Some(writer) = session.writer.as_mut() {
        if send_commands(writer, &["hold release".to_owned()]).is_ok() {
            shared.logger.info("engine restarted; releasing its hold");
        } else {
            shared
                .logger
                .info("could not release the engine's hold after a restart");
            session.failure = Some(Failure::MANAGEMENT_UNUSABLE);
        }
    }
}

fn federated_placeholder_commands() -> Vec<String> {
    vec![
        format!("username \"Auth\" \"{FEDERATED_USERNAME}\""),
        format!("password \"Auth\" \"{FEDERATED_PASSWORD}\""),
    ]
}

fn set_failure(shared: &Shared, failure: Failure) {
    shared.logger.info(failure.detail);
    shared.lock().failure = Some(failure);
}

/// The engine is up: the profile has done its job, so delete it.
fn on_connected(shared: &Shared, dir: &SessionDir) {
    if dir.remove_profile().is_err() {
        shared.logger.info("could not delete the temporary profile");
    }
    let mut session = shared.lock();
    // A tunnel that is up asks for credentials again when it re-authenticates;
    // a federated one must then answer the placeholder and surface the new
    // challenge, as it did the first time.
    session.placeholder_sent = false;
    session.pending_challenge = None;
    if session.phase != State::Stopping {
        session.phase = State::Connected;
        session.prompt = None;
        session.failure = None;
    }
    drop(session);
    shared.logger.info("engine connected");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine_install::{EngineIdentity, EnginePolicy, EngineSignature};
    use crate::engine_path::check_engine_file;
    use crate::log::MemorySink;
    use crate::redact::SecretRegistry;
    use std::io::{Cursor, Read};

    const HOLD: &str = ">HOLD:Waiting for hold release:0";
    const RECONNECTING: &str = ">STATE:1700000000,RECONNECTING,auth-failure,,,,,";
    const NEED_AUTH: &str = ">PASSWORD:Need 'Auth' username/password";

    /// The engine is never started by these tests.
    struct Unused;

    impl EngineSignature for Unused {
        fn verify(&self, _: &Path) -> Result<EngineIdentity, EngineError> {
            Err(EngineError::SignatureInvalid)
        }
    }

    /// A session past its startup commands, with the engine's end of the
    /// management connection in the test's hands.
    struct Harness {
        shared: Shared,
        dir: SessionDir,
        engine: UnixStream,
        sink: Arc<MemorySink>,
        _tmp: tempfile::TempDir,
    }

    impl Harness {
        fn new(federated: bool) -> Self {
            let tmp = tempfile::tempdir().expect("tempdir");
            let (writer, engine) = UnixStream::pair().expect("pair");
            engine.set_nonblocking(true).expect("nonblocking");
            let sink = Arc::new(MemorySink::default());
            let binary = std::env::current_exe().expect("test binary");
            let guard = EngineGuard::new(
                check_engine_file(&binary).expect("an executable file"),
                tmp.path().join("installed"),
                EnginePolicy::trusting(0),
                Box::new(Unused),
            );
            let mut session = Session::idle();
            session.phase = State::Connecting;
            session.federated = federated;
            session.writer = Some(writer);
            let shared = Shared {
                config: SupervisorConfig::new(
                    guard,
                    tmp.path().join("w"),
                    Duration::from_secs(1),
                    Duration::from_secs(1),
                ),
                logger: Logger::new(sink.clone(), SecretRegistry::default()),
                session: Mutex::new(session),
            };
            let dir = SessionDir::create(&tmp.path().join("w")).expect("session dir");
            Self {
                shared,
                dir,
                engine,
                sink,
                _tmp: tmp,
            }
        }

        fn says(&self, line: &str) {
            handle_line(&self.shared, &self.dir, line);
        }

        /// What the helper has written to the engine since the last call.
        fn written(&mut self) -> String {
            let mut bytes = Vec::new();
            let end = self.engine.read_to_end(&mut bytes).expect_err("open");
            assert_eq!(end.kind(), io::ErrorKind::WouldBlock);
            String::from_utf8(bytes).expect("utf-8")
        }
    }

    #[test]
    fn the_initial_hold_is_left_to_the_startup_commands() {
        let mut harness = Harness::new(false);
        harness.says(HOLD);
        assert_eq!(harness.written(), "");
    }

    #[test]
    fn a_hold_after_a_restart_is_released() {
        let mut harness = Harness::new(false);
        harness.says(HOLD);
        harness.says(RECONNECTING);
        harness.says(HOLD);
        assert_eq!(harness.written(), "hold release\n");
        assert!(
            harness
                .sink
                .lines()
                .iter()
                .any(|l| l.contains("engine restarted; releasing its hold"))
        );
    }

    #[test]
    fn a_restart_hold_is_released_even_if_the_initial_one_was_never_reported() {
        let mut harness = Harness::new(false);
        harness.says(RECONNECTING);
        harness.says(HOLD);
        assert_eq!(harness.written(), "hold release\n");
    }

    #[test]
    fn a_hold_after_a_stop_was_requested_is_not_released() {
        let mut harness = Harness::new(false);
        harness.says(HOLD);
        {
            let mut session = harness.shared.lock();
            session.stop_requested = true;
            session.phase = State::Stopping;
        }
        harness.says(RECONNECTING);
        harness.says(HOLD);
        assert_eq!(harness.written(), "");
    }

    #[test]
    fn a_hold_release_that_cannot_be_written_is_reported() {
        let Harness {
            shared,
            dir,
            engine,
            sink,
            _tmp,
        } = Harness::new(false);
        drop(engine);
        handle_line(&shared, &dir, RECONNECTING);
        handle_line(&shared, &dir, HOLD);
        let status = shared.lock().report();
        assert_eq!(status.failure, Some(FailureCode::ManagementUnavailable));
        let lines = sink.lines();
        assert!(
            lines
                .iter()
                .any(|l| l.contains("could not release the engine's hold after a restart"))
        );
        assert!(!lines.iter().any(|l| l.contains("releasing its hold")));
    }

    #[test]
    fn a_federated_restart_surfaces_the_pending_challenge() {
        let mut harness = Harness::new(true);
        harness.says(HOLD);
        harness.says(NEED_AUTH);
        assert!(harness.written().contains("ACS::35001"));
        harness.says(
            ">PASSWORD:Verification Failed: 'Auth' ['CRV1:R:state-1:b'Ti9B':https://idp.test/saml']",
        );
        harness.says(RECONNECTING);
        harness.says(HOLD);
        assert_eq!(harness.written(), "hold release\n");
        harness.says(NEED_AUTH);
        assert_eq!(harness.written(), "", "the placeholder is not sent again");
        let status = harness.shared.lock().report();
        assert_eq!(status.state, State::AwaitingInput);
        let prompt = status.prompt.expect("prompt");
        assert_eq!(prompt.kind, PromptKind::DynamicChallenge);
        assert_eq!(prompt.challenge.as_deref(), Some("https://idp.test/saml"));
    }

    #[test]
    fn engine_args_hold_only_the_helpers_own_paths_and_fixed_flags() {
        let args = engine_args(
            Path::new("/w/s1-1/profile.ovpn"),
            Path::new("/w/s1-1/m.sock"),
        );
        let args: Vec<_> = args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            [
                "--config",
                "/w/s1-1/profile.ovpn",
                "--verb",
                "3",
                "--management",
                "/w/s1-1/m.sock",
                "unix",
                "--management-client",
                "--management-hold",
                "--management-query-passwords",
                "--script-security",
                "1",
            ]
        );
    }

    #[test]
    fn a_line_longer_than_the_limit_is_cut_not_buffered() {
        let mut reader = Cursor::new(
            b"abcdefghij
next
"
            .to_vec(),
        );
        let mut line = Vec::new();
        assert!(read_line_bounded(&mut reader, &mut line, 4).expect("read"));
        assert_eq!(line, b"abcd");
        line.clear();
        assert!(read_line_bounded(&mut reader, &mut line, 4).expect("read"));
        assert_eq!(line, b"next");
        line.clear();
        assert!(!read_line_bounded(&mut reader, &mut line, 4).expect("read"));
    }

    #[test]
    fn a_final_line_without_a_newline_is_still_returned() {
        let mut reader = Cursor::new(b"tail".to_vec());
        let mut line = Vec::new();
        assert!(read_line_bounded(&mut reader, &mut line, 100).expect("read"));
        assert_eq!(line, b"tail");
    }

    #[test]
    fn invalid_utf8_from_the_engine_is_replaced_not_fatal() {
        let mut reader = Cursor::new(vec![b'o', b'k', 0xff, b'\n']);
        let mut line = Vec::new();
        assert!(read_line_bounded(&mut reader, &mut line, 100).expect("read"));
        assert_eq!(String::from_utf8_lossy(&line), "ok\u{fffd}");
    }
}
