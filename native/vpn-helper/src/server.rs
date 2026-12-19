//! The local socket: accept, authorize the peer, then serve its requests.

use std::io::{self, BufReader};
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use secrecy::ExposeSecret;

use crate::log::Logger;
use crate::peer::PeerPolicy;
use crate::protocol::{ErrorCode, ProtocolError, Request, Response, read_request, write_response};
use crate::supervisor::{Supervisor, SupervisorError};

/// How long a connected client may stay silent before it is dropped.
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

/// Connections served at once. Each is a thread that holds nothing but its
/// stream, so an idle client costs a thread and cannot lock anyone out; the
/// supervisor allows one session at a time and answers `busy` to the rest.
const MAX_CONNECTIONS: usize = 16;

pub struct Server {
    live: AtomicUsize,
    listener: UnixListener,
    policy: PeerPolicy,
    supervisor: Arc<Supervisor>,
    logger: Logger,
}

impl Server {
    pub fn new(
        listener: UnixListener,
        policy: PeerPolicy,
        supervisor: Arc<Supervisor>,
        logger: Logger,
    ) -> Self {
        Self {
            live: AtomicUsize::new(0),
            listener,
            policy,
            supervisor,
            logger,
        }
    }

    /// Accept connections forever, each served on its own thread.
    pub fn run(self: &Arc<Self>) -> io::Result<()> {
        loop {
            let (stream, _) = self.listener.accept()?;
            if self.live.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                self.live.fetch_sub(1, Ordering::SeqCst);
                self.logger.info("connection refused: too many connections");
                let _ = write_response(
                    &mut &stream,
                    &Response::error(ErrorCode::Busy, "too many connections"),
                );
                continue;
            }
            let server = Arc::clone(self);
            std::thread::spawn(move || {
                let _ = server.serve(&stream);
                server.live.fetch_sub(1, Ordering::SeqCst);
            });
        }
    }

    /// Accept one connection and serve it until the client leaves.
    pub fn serve_one(&self) -> io::Result<()> {
        let (stream, _) = self.listener.accept()?;
        self.serve(&stream)
    }

    fn serve(&self, stream: &UnixStream) -> io::Result<()> {
        stream.set_read_timeout(Some(IDLE_TIMEOUT))?;
        stream.set_write_timeout(Some(IDLE_TIMEOUT))?;
        // Nothing is read from the peer until it has proven who it is.
        if let Err(error) = self.policy.authorize(stream) {
            self.logger.info(&format!("connection refused: {error}"));
            let refusal = Response::error(ErrorCode::Unauthorized, "caller is not authorized");
            let mut writer = stream;
            let _ = write_response(&mut writer, &refusal);
            return Ok(());
        }
        self.serve_requests(stream)
    }

    fn serve_requests(&self, stream: &UnixStream) -> io::Result<()> {
        let mut reader = BufReader::new(stream);
        let mut writer = stream;
        loop {
            let response = match read_request(&mut reader) {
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
                Err(error) => Response::error(ErrorCode::BadRequest, &error.to_string()),
            };
            write_response(&mut writer, &response)?;
        }
    }

    fn dispatch(&self, request: Request) -> Response {
        let result = match request {
            Request::Start { profile } => {
                self.logger.info("request: start");
                self.supervisor
                    .start(profile.expose_secret())
                    .map(|()| Response::Ok)
            }
            Request::Stop {} => {
                self.logger.info("request: stop");
                self.supervisor.stop().map(|()| Response::Ok)
            }
            Request::Status {} => Ok(Response::Status(self.supervisor.status())),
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
        result.unwrap_or_else(|error| {
            let (code, message) = describe(&error);
            self.logger.info(&format!("request failed: {code:?}"));
            Response::error(code, &message)
        })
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
