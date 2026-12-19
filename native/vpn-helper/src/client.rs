//! The forwarding loop of the dedicated client binary.
//!
//! The Electron app starts `vpn-helper-client` and talks to it over
//! stdin/stdout with newline-delimited JSON, the same messages the helper's
//! socket takes. The client checks each line parses as a request and
//! forwards it, unchanged, to the one socket compiled into it. It reads no
//! file, takes no path or option, and runs nothing, so the app cannot use it
//! to do more than the helper's own protocol allows.

use std::io::{self, BufRead, BufReader, Cursor, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

use crate::protocol::{
    ErrorCode, MAX_REQUEST_BYTES, ProtocolError, Response, is_connection_busy, read_request,
    write_response,
};

/// Longest response line the client passes on to the app.
pub const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

/// How the client waits for a free connection slot when the helper answers
/// "too many connections": a bounded number of tries, the wait doubling.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub struct Backoff {
    attempts: u32,
    initial: Duration,
}

impl Backoff {
    /// `attempts` connections at most (at least one), the first wait being
    /// `initial`.
    pub fn new(attempts: u32, initial: Duration) -> Self {
        Self {
            attempts: attempts.max(1),
            initial,
        }
    }

    pub fn attempts(&self) -> u32 {
        self.attempts
    }

    pub fn initial(&self) -> Duration {
        self.initial
    }
}

impl Default for Backoff {
    /// Five tries, 200 ms then 400, 800 and 1600: about three seconds.
    fn default() -> Self {
        Self::new(5, Duration::from_millis(200))
    }
}

/// Pass requests from `input` to the helper at `socket` and its responses to
/// `output`, until `input` ends or the helper closes the connection.
pub fn forward(input: impl BufRead, output: impl Write, socket: &Path) -> io::Result<()> {
    forward_with(input, output, socket, &Backoff::default())
}

/// `forward` with an explicit wait for a free connection slot.
pub fn forward_with(
    input: impl BufRead,
    mut output: impl Write,
    socket: &Path,
    backoff: &Backoff,
) -> io::Result<()> {
    let mut input = input;
    let mut upstream: Option<(UnixStream, BufReader<UnixStream>)> = None;
    loop {
        let line = match read_raw_line(&mut input) {
            Ok(Some(line)) => line,
            Ok(None) => return Ok(()),
            Err(error) => {
                write_response(
                    &mut output,
                    &Response::error(code_for(&error), "request refused"),
                )?;
                return Ok(());
            }
        };
        if let Err(error) = read_request(&mut Cursor::new(&line)) {
            write_response(
                &mut output,
                &Response::error(code_for(&error), "malformed request"),
            )?;
            continue;
        }
        let response = exchange(&mut upstream, &line, socket, backoff)?;
        output.write_all(&response)?;
        output.flush()?;
    }
}

type Upstream = (UnixStream, BufReader<UnixStream>);

/// Send one request and read its response line. A connection the helper
/// refused for lack of a slot is dropped and made again after the backoff;
/// the helper answers that before reading anything, so nothing ran.
fn exchange(
    upstream: &mut Option<Upstream>,
    line: &[u8],
    socket: &Path,
    backoff: &Backoff,
) -> io::Result<Vec<u8>> {
    let mut wait = backoff.initial;
    for attempt in 1..=backoff.attempts {
        let fresh = upstream.is_none();
        let (writer, reader) = match upstream {
            Some(pair) => pair,
            None => upstream.insert(connect(socket)?),
        };
        // A helper that refused the connection may already have hung up, so a
        // failed write is only an error if no response is waiting either.
        let written = writer.write_all(line).and_then(|()| writer.flush());
        let response = match read_response(reader) {
            Ok(response) => response,
            Err(read_error) => return Err(written.err().unwrap_or(read_error)),
        };
        if fresh && is_connection_busy(&response) {
            *upstream = None;
            if attempt < backoff.attempts {
                std::thread::sleep(wait);
                wait = wait.saturating_mul(2);
                continue;
            }
        }
        return Ok(response);
    }
    // `attempts` is at least one, so the loop always returns.
    Err(io::Error::other("no attempt was made"))
}

fn read_response(reader: &mut BufReader<UnixStream>) -> io::Result<Vec<u8>> {
    let mut response = Vec::new();
    let read = reader
        .by_ref()
        .take(MAX_RESPONSE_BYTES as u64 + 1)
        .read_until(b'\n', &mut response)?;
    if read == 0 || response.last() != Some(&b'\n') {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "the helper closed the connection",
        ));
    }
    Ok(response)
}

fn connect(socket: &Path) -> io::Result<(UnixStream, BufReader<UnixStream>)> {
    let stream = UnixStream::connect(socket)?;
    let reader = BufReader::new(stream.try_clone()?);
    Ok((stream, reader))
}

/// One line, newline included, of at most `MAX_REQUEST_BYTES`.
fn read_raw_line(input: &mut impl BufRead) -> Result<Option<Vec<u8>>, ProtocolError> {
    let mut line = Vec::new();
    let read = input
        .by_ref()
        .take(MAX_REQUEST_BYTES as u64 + 1)
        .read_until(b'\n', &mut line)
        .map_err(|e| ProtocolError::Io(e.kind()))?;
    if read == 0 {
        return Ok(None);
    }
    if line.last() != Some(&b'\n') {
        if line.len() > MAX_REQUEST_BYTES {
            return Err(ProtocolError::TooLong);
        }
        line.push(b'\n');
    }
    Ok(Some(line))
}

/// Every request the client refuses is a bad request.
fn code_for(_error: &ProtocolError) -> ErrorCode {
    ErrorCode::BadRequest
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::CONNECTION_BUSY_MESSAGE;
    use std::os::unix::net::UnixListener;
    use std::thread;
    use std::time::Duration;

    /// A helper that answers every line with `{"type":"ok"}` and records them.
    fn fake_helper(socket: &Path) -> thread::JoinHandle<Vec<String>> {
        let listener = UnixListener::bind(socket).expect("bind");
        thread::spawn(move || {
            let (stream, _) = listener.accept().expect("accept");
            let mut reader = BufReader::new(stream.try_clone().expect("clone"));
            let mut writer = stream;
            let mut seen = Vec::new();
            let mut line = String::new();
            while reader.read_line(&mut line).expect("read") > 0 {
                seen.push(line.trim_end().to_owned());
                writer.write_all(b"{\"type\":\"ok\"}\n").expect("write");
                line.clear();
            }
            seen
        })
    }

    fn run(input: &[u8], socket: &Path) -> (io::Result<()>, String) {
        let mut out = Vec::new();
        let result = forward(Cursor::new(input.to_vec()), &mut out, socket);
        (result, String::from_utf8(out).expect("utf8"))
    }

    /// A helper that answers the first `busy` connections with the
    /// connection-level busy line and hangs up, then answers the rest `ok`.
    fn busy_helper(socket: &Path, busy: usize, total: usize) -> thread::JoinHandle<usize> {
        let listener = UnixListener::bind(socket).expect("bind");
        thread::spawn(move || {
            for index in 0..total {
                let (stream, _) = listener.accept().expect("accept");
                let mut writer = stream.try_clone().expect("clone");
                if index < busy {
                    write_response(
                        &mut writer,
                        &Response::error(ErrorCode::TooManyConnections, CONNECTION_BUSY_MESSAGE),
                    )
                    .expect("write");
                    continue;
                }
                let mut reader = BufReader::new(stream);
                let mut line = String::new();
                reader.read_line(&mut line).expect("read");
                writer.write_all(b"{\"type\":\"ok\"}\n").expect("write");
            }
            total
        })
    }

    fn run_with(input: &[u8], socket: &Path, backoff: &Backoff) -> (io::Result<()>, String) {
        let mut out = Vec::new();
        let result = forward_with(Cursor::new(input.to_vec()), &mut out, socket, backoff);
        (result, String::from_utf8(out).expect("utf8"))
    }

    #[test]
    fn the_default_backoff_is_five_tries_starting_at_200_ms() {
        let backoff = Backoff::default();
        assert_eq!(backoff.attempts(), 5);
        assert_eq!(backoff.initial(), Duration::from_millis(200));
    }

    #[test]
    fn a_connection_level_busy_is_retried_until_the_helper_has_room() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let socket = tmp.path().join("h.sock");
        let helper = busy_helper(&socket, 2, 3);
        let (result, out) = run_with(
            b"{\"type\":\"status\"}\n",
            &socket,
            &Backoff::new(5, Duration::from_millis(1)),
        );
        assert!(result.is_ok());
        assert_eq!(out, "{\"type\":\"ok\"}\n");
        assert_eq!(helper.join().expect("join"), 3);
    }

    #[test]
    fn busy_is_reported_to_the_app_once_the_tries_are_spent() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let socket = tmp.path().join("h.sock");
        let helper = busy_helper(&socket, 5, 5);
        let (result, out) = run_with(
            b"{\"type\":\"status\"}\n",
            &socket,
            &Backoff::new(5, Duration::from_millis(1)),
        );
        assert!(result.is_ok());
        assert!(out.contains("\"too_many_connections\""), "{out}");
        // Exactly five connections were made: the helper accepted five.
        assert_eq!(helper.join().expect("join"), 5);
    }

    #[test]
    fn the_wait_doubles_between_tries() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let socket = tmp.path().join("h.sock");
        let helper = busy_helper(&socket, 4, 4);
        let started = std::time::Instant::now();
        let (_, _) = run_with(
            b"{\"type\":\"status\"}\n",
            &socket,
            &Backoff::new(4, Duration::from_millis(20)),
        );
        helper.join().expect("join");
        // 20 + 40 + 80 ms between four tries.
        assert!(started.elapsed() >= Duration::from_millis(140));
    }

    #[test]
    fn a_session_level_busy_is_not_retried() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let socket = tmp.path().join("h.sock");
        let listener = UnixListener::bind(&socket).expect("bind");
        let helper = thread::spawn(move || {
            let (stream, _) = listener.accept().expect("accept");
            let mut reader = BufReader::new(stream.try_clone().expect("clone"));
            let mut writer = stream;
            let mut line = String::new();
            reader.read_line(&mut line).expect("read");
            write_response(
                &mut writer,
                &Response::error(ErrorCode::Busy, "a session is already running"),
            )
            .expect("write");
            // A retry would be a second connection; none may arrive.
            listener.set_nonblocking(true).expect("nonblocking");
            thread::sleep(Duration::from_millis(100));
            listener.accept().is_err()
        });
        let (result, out) = run_with(
            b"{\"type\":\"start\",\"profile\":\"x\"}\n",
            &socket,
            &Backoff::new(5, Duration::from_millis(1)),
        );
        assert!(result.is_ok());
        assert!(out.contains("already running"));
        assert!(helper.join().expect("join"), "the client retried");
    }

    #[test]
    fn forwards_valid_requests_unchanged_and_returns_the_responses() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let socket = tmp.path().join("h.sock");
        let helper = fake_helper(&socket);
        let input = b"{\"type\":\"status\"}\n{\"type\":\"stop\"}\n";
        let (result, out) = run(input, &socket);
        assert!(result.is_ok());
        assert_eq!(out, "{\"type\":\"ok\"}\n{\"type\":\"ok\"}\n");
        assert_eq!(
            helper.join().expect("join"),
            ["{\"type\":\"status\"}", "{\"type\":\"stop\"}"]
        );
    }

    #[test]
    fn a_request_the_helper_would_not_parse_never_reaches_it() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let socket = tmp.path().join("h.sock");
        let helper = fake_helper(&socket);
        let input = b"{\"type\":\"start\",\"profile\":\"x\",\"engine\":\"/bin/sh\"}\nnot json\n{\"type\":\"status\"}\n";
        let (result, out) = run(input, &socket);
        assert!(result.is_ok());
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(lines.len(), 3);
        assert!(lines[0].contains("bad_request") && lines[1].contains("bad_request"));
        assert_eq!(lines[2], "{\"type\":\"ok\"}");
        assert_eq!(helper.join().expect("join"), ["{\"type\":\"status\"}"]);
    }

    #[test]
    fn an_oversized_line_ends_the_session_without_contacting_the_helper() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let socket = tmp.path().join("missing.sock");
        let input = vec![b'a'; MAX_REQUEST_BYTES + 10];
        let (result, out) = run(&input, &socket);
        assert!(result.is_ok());
        assert!(out.contains("bad_request"));
    }

    #[test]
    fn an_unreachable_helper_is_an_error_not_a_silent_success() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let (result, out) = run(b"{\"type\":\"status\"}\n", &tmp.path().join("none.sock"));
        assert!(result.is_err());
        assert!(out.is_empty());
    }

    #[test]
    fn a_helper_that_hangs_up_is_reported() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let socket = tmp.path().join("h.sock");
        let listener = UnixListener::bind(&socket).expect("bind");
        let closer = thread::spawn(move || drop(listener.accept().expect("accept")));
        let (result, _) = run(b"{\"type\":\"status\"}\n", &socket);
        closer.join().expect("join");
        assert!(result.is_err());
    }
}
