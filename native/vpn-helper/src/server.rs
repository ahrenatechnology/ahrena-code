//! The local socket: accept, authorize the peer, then serve its requests.

use std::io::{self, BufReader};
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use secrecy::ExposeSecret;

use crate::log::Logger;
use crate::peer::PeerPolicy;
use crate::protocol::{
    CONNECTION_BUSY_MESSAGE, ErrorCode, ProtocolError, Request, Response, StatusReport,
    read_request, write_response,
};
use crate::replacement::{ReplyHold, Retirement, StartOutcome};
use crate::supervisor::{Supervisor, SupervisorError};

/// How long a connected client may stay silent before it is dropped.
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

/// Connections that have not yet proven who they are. The socket is open to
/// every local user, so this stays small: a flood of strangers can hold these
/// slots only for as long as authorization takes, and never touches the slots
/// of connections that have passed.
const MAX_PENDING: usize = 4;

/// Authorized connections served at once. Each is a thread that holds nothing
/// but its stream, so an idle client costs a thread and cannot lock anyone
/// out; the supervisor allows one session at a time and answers `busy` to the
/// rest.
const MAX_CONNECTIONS: usize = 16;

/// A place in one of the two counts, given back when it is dropped.
struct Slot(Arc<AtomicUsize>);

impl Slot {
    /// Take a place unless `max` are already taken.
    fn acquire(count: &Arc<AtomicUsize>, max: usize) -> Option<Self> {
        if count.fetch_add(1, Ordering::SeqCst) >= max {
            count.fetch_sub(1, Ordering::SeqCst);
            return None;
        }
        Some(Self(Arc::clone(count)))
    }

    /// Take a place with no limit, for a connection served in the foreground.
    fn take(count: &Arc<AtomicUsize>) -> Self {
        count.fetch_add(1, Ordering::SeqCst);
        Self(Arc::clone(count))
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

pub struct Server {
    pending: Arc<AtomicUsize>,
    live: Arc<AtomicUsize>,
    listener: UnixListener,
    policy: PeerPolicy,
    supervisor: Arc<Supervisor>,
    logger: Logger,
    retirement: Option<Arc<Retirement>>,
    version: Option<String>,
}

impl Server {
    pub fn new(
        listener: UnixListener,
        policy: PeerPolicy,
        supervisor: Arc<Supervisor>,
        logger: Logger,
    ) -> Self {
        Self {
            pending: Arc::new(AtomicUsize::new(0)),
            live: Arc::new(AtomicUsize::new(0)),
            listener,
            policy,
            supervisor,
            logger,
            retirement: None,
            version: None,
        }
    }

    /// Leave for the current build once an update replaces this one.
    pub fn with_retirement(mut self, retirement: Arc<Retirement>) -> Self {
        self.retirement = Some(retirement);
        self
    }

    /// Name this version in every status, so the app can tell a stale helper.
    pub fn with_version(mut self, version: Option<String>) -> Self {
        self.version = version;
        self
    }

    /// Accept connections forever, each served on its own thread.
    pub fn run(self: &Arc<Self>) -> io::Result<()> {
        loop {
            let (stream, _) = self.listener.accept()?;
            let Some(pending) = Slot::acquire(&self.pending, MAX_PENDING) else {
                self.refuse_busy(&stream);
                continue;
            };
            let server = Arc::clone(self);
            std::thread::spawn(move || {
                let _ = server.serve(&stream, pending);
            });
        }
    }

    /// Accept one connection and serve it until the client leaves.
    pub fn serve_one(&self) -> io::Result<()> {
        let (stream, _) = self.listener.accept()?;
        self.serve(&stream, Slot::take(&self.pending))
    }

    /// Answer "too many connections" and let the stream drop. Nothing the
    /// peer sent has been read.
    fn refuse_busy(&self, stream: &UnixStream) {
        self.logger.info("connection refused: too many connections");
        let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
        let mut writer = stream;
        let _ = write_response(
            &mut writer,
            &Response::error(ErrorCode::TooManyConnections, CONNECTION_BUSY_MESSAGE),
        );
    }

    fn serve(&self, stream: &UnixStream, pending: Slot) -> io::Result<()> {
        stream.set_read_timeout(Some(IDLE_TIMEOUT))?;
        stream.set_write_timeout(Some(IDLE_TIMEOUT))?;
        // Nothing is read from the peer until it has proven who it is.
        let verdict = self.policy.authorize(stream);
        // Authorization is over either way: give the pending place back so a
        // refused stranger does not keep it.
        drop(pending);
        if let Err(error) = verdict {
            self.logger.info(&format!("connection refused: {error}"));
            let refusal = Response::error(ErrorCode::Unauthorized, "caller is not authorized");
            let mut writer = stream;
            let _ = write_response(&mut writer, &refusal);
            return Ok(());
        }
        let Some(_live) = Slot::acquire(&self.live, MAX_CONNECTIONS) else {
            self.refuse_busy(stream);
            return Ok(());
        };
        self.serve_requests(stream)
    }

    fn serve_requests(&self, stream: &UnixStream) -> io::Result<()> {
        let mut reader = BufReader::new(stream);
        let mut writer = stream;
        loop {
            // A hold outlives the write below: a replaced helper exits only
            // once its refusal has left.
            let (response, _hold) = match read_request(&mut reader) {
                Ok(None) => return Ok(()),
                Ok(Some(request)) => self.dispatch(request),
                Err(ProtocolError::Io(_)) => return Ok(()),
                Err(error @ (ProtocolError::TooLong | ProtocolError::NotUtf8)) => {
                    // The rest of the line is unread: the stream cannot be resynchronised.
                    let _ = write_response(
                        &mut writer,
                        &Response::error(ErrorCode::BadRequest, &error.to_string()),
                    );
                    return Ok(());
                }
                Err(error) => (
                    Response::error(ErrorCode::BadRequest, &error.to_string()),
                    None,
                ),
            };
            write_response(&mut writer, &response)?;
        }
    }

    fn dispatch(&self, request: Request) -> (Response, Option<ReplyHold<'_>>) {
        let result = match request {
            Request::Start { profile } => {
                self.logger.info("request: start");
                match self.start(profile.expose_secret()) {
                    StartOutcome::Ran(result) => result.map(|()| Response::Ok),
                    StartOutcome::Refused(hold) => return (self.refuse_replaced(), Some(hold)),
                }
            }
            Request::Stop {} => {
                self.logger.info("request: stop");
                self.supervisor.stop().map(|()| Response::Ok)
            }
            Request::Status {} => Ok(Response::Status(StatusReport {
                version: self.version.clone(),
                ..self.supervisor.status()
            })),
            Request::Answer {
                prompt,
                username,
                password,
                challenge_response,
            } => {
                self.logger.info("request: answer");
                self.supervisor
                    .answer(
                        prompt,
                        username.as_ref().map(ExposeSecret::expose_secret),
                        password.as_ref().map(ExposeSecret::expose_secret),
                        challenge_response.as_ref().map(ExposeSecret::expose_secret),
                    )
                    .map(|()| Response::Ok)
            }
        };
        let response = result.unwrap_or_else(|error| {
            let (code, message) = describe(&error);
            self.logger
                .info(&format!("request failed: {code:?}: {error}"));
            Response::error(code, &message)
        });
        (response, None)
    }

    fn start(&self, profile: &str) -> StartOutcome<'_> {
        match &self.retirement {
            Some(retirement) => retirement.start(profile),
            None => StartOutcome::Ran(self.supervisor.start(profile)),
        }
    }

    /// The answer to a start on a replaced helper: its engine pins are those
    /// of the build it came from.
    fn refuse_replaced(&self) -> Response {
        self.logger.info("start refused: the helper was updated");
        Response::error(
            ErrorCode::HelperReplaced,
            "the helper was updated; try again",
        )
    }
}

fn describe(error: &SupervisorError) -> (ErrorCode, String) {
    let code = match error {
        SupervisorError::InvalidProfile(_) => ErrorCode::InvalidProfile,
        SupervisorError::Busy => ErrorCode::Busy,
        SupervisorError::NotRunning => ErrorCode::NotRunning,
        SupervisorError::NoPrompt => ErrorCode::NoPrompt,
        SupervisorError::InvalidAnswer(_) => ErrorCode::InvalidAnswer,
        SupervisorError::EngineStart(_)
        | SupervisorError::Engine(_)
        | SupervisorError::Management(_) => ErrorCode::EngineUnavailable,
        _ => ErrorCode::Internal,
    };
    (code, error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sanitizer::SanitizeError;

    #[test]
    fn every_supervisor_error_maps_to_a_stable_code() {
        let cases = [
            (SupervisorError::Busy, ErrorCode::Busy),
            (SupervisorError::NotRunning, ErrorCode::NotRunning),
            (SupervisorError::NoPrompt, ErrorCode::NoPrompt),
            (
                SupervisorError::InvalidProfile(SanitizeError::Empty),
                ErrorCode::InvalidProfile,
            ),
            (
                SupervisorError::EngineStart(std::io::ErrorKind::NotFound),
                ErrorCode::EngineUnavailable,
            ),
            (
                SupervisorError::Engine(crate::engine_path::EngineError::SignatureInvalid),
                ErrorCode::EngineUnavailable,
            ),
            (
                SupervisorError::Management(std::io::ErrorKind::BrokenPipe),
                ErrorCode::EngineUnavailable,
            ),
        ];
        for (error, expected) in cases {
            assert_eq!(describe(&error).0, expected, "{error}");
        }
    }
}
