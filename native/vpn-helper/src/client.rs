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

use crate::protocol::{
    ErrorCode, MAX_REQUEST_BYTES, ProtocolError, Response, read_request, write_response,
};

/// Longest response line the client passes on to the app.
pub const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

/// Pass requests from `input` to the helper at `socket` and its responses to
/// `output`, until `input` ends or the helper closes the connection.
pub fn forward(input: impl BufRead, mut output: impl Write, socket: &Path) -> io::Result<()> {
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
        let (writer, reader) = match &mut upstream {
            Some(pair) => pair,
            None => upstream.insert(connect(socket)?),
        };
        writer.write_all(&line)?;
        writer.flush()?;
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
        output.write_all(&response)?;
        output.flush()?;
    }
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
    use std::os::unix::net::UnixListener;
    use std::thread;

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
