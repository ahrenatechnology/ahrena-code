//! The helper's local socket protocol: one JSON object per line.
//!
//! The client sends a request, the helper answers with exactly one response.
//! Prompts raised by the engine are not pushed: the client polls `status`
//! and answers the `prompt` it finds there.

use std::io::{self, BufRead, Read, Write};

use secrecy::SecretString;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::sanitizer::MAX_PROFILE_BYTES;

/// Longest request line: a profile with every byte escaped, plus the envelope.
pub const MAX_REQUEST_BYTES: usize = MAX_PROFILE_BYTES * 2 + 4096;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
#[non_exhaustive]
pub enum Request {
    /// Start the bundled engine with this profile text. There is no field
    /// for a program or a path: the engine location is fixed by the helper.
    Start {
        profile: SecretString,
    },
    Stop {},
    Status {},
    /// Answer the prompt that `status` reported.
    Answer {
        prompt: PromptKind,
        #[serde(default)]
        username: Option<SecretString>,
        #[serde(default)]
        password: Option<SecretString>,
        #[serde(default)]
        challenge_response: Option<SecretString>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum PromptKind {
    Auth,
    PrivateKey,
    /// A CRV1 dynamic challenge, such as a federated (SAML) sign-in: the
    /// caller answers with `challenge_response` only.
    DynamicChallenge,
}

/// A question the engine is waiting on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[non_exhaustive]
pub struct Prompt {
    pub kind: PromptKind,
    /// Text of a static challenge (an OTP prompt), when there is one.
    pub challenge: Option<String>,
    /// Whether the challenge answer may be shown while typed.
    pub echo: bool,
    /// What the helper needs to answer a dynamic challenge. Not sent to the caller.
    #[serde(skip)]
    pub dynamic: Option<DynamicChallenge>,
}

/// The parts of a CRV1 challenge the helper keeps to build its answer.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct DynamicChallenge {
    pub state_id: String,
    pub username: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum State {
    Idle,
    Starting,
    AwaitingInput,
    Connecting,
    Connected,
    Failed,
    Stopping,
}

/// Why a session failed, as a stable code. The app maps each code to the text
/// the user reads; the helper never sends prose meant for the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum FailureCode {
    /// The engine rejected the credentials.
    AuthFailed,
    /// The engine reported a fatal error.
    EngineFatal,
    /// The engine exited with an error, or before it was ready.
    EngineExited,
    /// The engine did not open its management connection in time.
    ManagementTimeout,
    /// The helper could not accept or use the engine's management connection.
    ManagementUnavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[non_exhaustive]
pub struct StatusReport {
    pub state: State,
    pub prompt: Option<Prompt>,
    /// Set when `state` is `failed`. Branch on this, never on `failure_detail`.
    pub failure: Option<FailureCode>,
    /// English diagnostic for logs. Not for the user, and not stable.
    pub failure_detail: Option<String>,
    /// The profile uses federated (SAML) sign-in, so the app runs the browser
    /// flow when a `dynamic_challenge` prompt arrives.
    pub federated: bool,
    /// The version of the app bundle this helper runs from, when its
    /// `Info.plist` names one. Left out otherwise, as an older helper does.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum ErrorCode {
    Unauthorized,
    BadRequest,
    InvalidProfile,
    Busy,
    /// No connection slot is free. Sent before any request is read, so the
    /// request was not run and the client may safely try again. A `busy`
    /// comes from a running session and must not be retried.
    TooManyConnections,
    NotRunning,
    NoPrompt,
    InvalidAnswer,
    EngineUnavailable,
    /// An update replaced this helper. It exits once idle and launchd starts
    /// the current one, so the client may try again in a few seconds.
    HelperReplaced,
    Internal,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
#[non_exhaustive]
pub enum Response {
    Ok,
    Status(StatusReport),
    /// `code` is the stable part the app branches on. `message` is an English
    /// diagnostic for logs: it is not stable and is never shown to the user.
    Error {
        code: ErrorCode,
        message: String,
    },
}

impl Response {
    pub fn error(code: ErrorCode, message: &str) -> Self {
        Self::Error {
            code,
            message: message.to_owned(),
        }
    }
}

/// The English diagnostic sent with `too_many_connections`. For logs only:
/// nothing matches on it.
pub const CONNECTION_BUSY_MESSAGE: &str = "too many connections";

/// Whether a response line is the `too_many_connections` error.
pub fn is_connection_busy(line: &[u8]) -> bool {
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(line) else {
        return false;
    };
    value["type"] == "error" && value["code"] == "too_many_connections"
}

/// Why a request line could not be read. Never carries the line.
#[derive(Debug, Error, PartialEq, Eq)]
#[non_exhaustive]
pub enum ProtocolError {
    #[error("request is not valid UTF-8")]
    NotUtf8,
    #[error("request line is too long")]
    TooLong,
    #[error("malformed request")]
    Malformed,
    #[error("connection failed: {0}")]
    Io(io::ErrorKind),
}

/// Read the next request. `Ok(None)` is a clean end of the stream.
pub fn read_request(reader: &mut impl BufRead) -> Result<Option<Request>, ProtocolError> {
    let mut line = Vec::new();
    let limit = (MAX_REQUEST_BYTES + 1) as u64;
    let read = reader
        .by_ref()
        .take(limit)
        .read_until(b'\n', &mut line)
        .map_err(|e| ProtocolError::Io(e.kind()))?;
    if read == 0 {
        return Ok(None);
    }
    if line.last() != Some(&b'\n') && line.len() > MAX_REQUEST_BYTES {
        return Err(ProtocolError::TooLong);
    }
    let text = std::str::from_utf8(&line).map_err(|_not_utf8| ProtocolError::NotUtf8)?;
    // The serde message can quote the offending value, so it is dropped.
    serde_json::from_str(text.trim_end())
        .map(Some)
        .map_err(|_dropped_to_avoid_quoting_input| ProtocolError::Malformed)
}

pub fn write_response(writer: &mut impl Write, response: &Response) -> io::Result<()> {
    let mut line = serde_json::to_vec(response).map_err(io::Error::other)?;
    line.push(b'\n');
    writer.write_all(&line)?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_the_connection_level_busy_is_recognised() {
        let slots = br#"{"type":"error","code":"too_many_connections","message":"any text"}"#;
        let session = br#"{"type":"error","code":"busy","message":"too many connections"}"#;
        assert!(super::is_connection_busy(slots));
        assert!(!super::is_connection_busy(session));
        assert!(!super::is_connection_busy(b"not json"));
        assert!(!super::is_connection_busy(br#"{"type":"ok"}"#));
    }

    use super::*;
    use secrecy::ExposeSecret;

    fn parse(line: &str) -> Result<Request, ProtocolError> {
        read_request(&mut std::io::Cursor::new(format!("{line}\n").into_bytes()))
            .map(|r| r.expect("a request"))
    }

    #[test]
    fn parses_start_stop_status_and_answer() {
        let Request::Start { profile } =
            parse(r#"{"type":"start","profile":"client\n"}"#).expect("start")
        else {
            panic!("expected start");
        };
        assert_eq!(profile.expose_secret(), "client\n");
        assert!(matches!(parse(r#"{"type":"stop"}"#), Ok(Request::Stop {})));
        assert!(matches!(
            parse(r#"{"type":"status"}"#),
            Ok(Request::Status {})
        ));
        let Request::Answer { prompt, username, password, challenge_response } = parse(
            r#"{"type":"answer","prompt":"auth","username":"u","password":"p","challenge_response":"123456"}"#,
        )
        .expect("answer") else {
            panic!("expected answer");
        };
        assert_eq!(prompt, PromptKind::Auth);
        assert_eq!(username.expect("user").expose_secret(), "u");
        assert_eq!(password.expect("password").expose_secret(), "p");
        assert_eq!(
            challenge_response.expect("response").expose_secret(),
            "123456"
        );
    }

    #[test]
    fn a_caller_cannot_name_a_program_or_path() {
        for line in [
            r#"{"type":"start","profile":"client\n","engine":"/bin/sh"}"#,
            r#"{"type":"start","profile":"client\n","path":"/bin/sh"}"#,
            r#"{"type":"start","profile":"client\n","args":["--up","/bin/sh"]}"#,
            r#"{"type":"stop","engine":"/bin/sh"}"#,
            r#"{"type":"exec","program":"/bin/sh"}"#,
        ] {
            assert!(
                matches!(parse(line), Err(ProtocolError::Malformed)),
                "{line} must be refused"
            );
        }
    }

    #[test]
    fn rejects_bad_input_without_echoing_it() {
        let err =
            parse(r#"{"type":"answer","prompt":"auth","password":12345}"#).expect_err("type error");
        assert_eq!(err, ProtocolError::Malformed);
        assert!(!err.to_string().contains("12345"));
        assert_eq!(
            parse("not json at all").expect_err("not json"),
            ProtocolError::Malformed
        );
    }

    #[test]
    fn rejects_invalid_utf8_and_oversized_lines() {
        let mut bytes = br#"{"type":"stop"}"#.to_vec();
        bytes.insert(5, 0xff);
        bytes.push(b'\n');
        let err = read_request(&mut std::io::Cursor::new(bytes)).expect_err("not utf-8");
        assert_eq!(err, ProtocolError::NotUtf8);
        let long = vec![b'a'; MAX_REQUEST_BYTES + 10];
        let err = read_request(&mut std::io::Cursor::new(long)).expect_err("too long");
        assert_eq!(err, ProtocolError::TooLong);
    }

    #[test]
    fn end_of_stream_is_not_an_error() {
        let none = read_request(&mut std::io::Cursor::new(Vec::new())).expect("eof is fine");
        assert!(none.is_none());
    }

    #[test]
    fn debug_output_of_a_request_hides_secrets() {
        let request = parse(
            r#"{"type":"answer","prompt":"auth","username":"alice-user","password":"s3cret-pw"}"#,
        )
        .expect("answer");
        let shown = format!("{request:?}");
        assert!(!shown.contains("alice-user") && !shown.contains("s3cret-pw"));
        let start =
            parse(r#"{"type":"start","profile":"<key>\nPRIVATEBYTES\n</key>\n"}"#).expect("start");
        assert!(!format!("{start:?}").contains("PRIVATEBYTES"));
    }

    #[test]
    fn writes_one_json_object_per_line() {
        let mut out = Vec::new();
        write_response(
            &mut out,
            &Response::Status(StatusReport {
                state: State::AwaitingInput,
                prompt: Some(Prompt {
                    kind: PromptKind::Auth,
                    challenge: Some("Code?".into()),
                    echo: false,
                    dynamic: None,
                }),
                failure: None,
                failure_detail: None,
                federated: false,
                version: None,
            }),
        )
        .expect("write");
        let text = String::from_utf8(out).expect("utf8");
        assert!(text.ends_with('\n') && text.matches('\n').count() == 1);
        assert_eq!(
            text.trim_end(),
            r#"{"type":"status","state":"awaiting_input","prompt":{"kind":"auth","challenge":"Code?","echo":false},"failure":null,"failure_detail":null,"federated":false}"#
        );
        let mut err = Vec::new();
        write_response(
            &mut err,
            &Response::error(ErrorCode::Unauthorized, "refused"),
        )
        .expect("write");
        assert_eq!(
            String::from_utf8(err).expect("utf8").trim_end(),
            r#"{"type":"error","code":"unauthorized","message":"refused"}"#
        );
    }

    #[test]
    fn a_failure_is_a_stable_code_with_a_separate_english_detail() {
        let mut out = Vec::new();
        write_response(
            &mut out,
            &Response::Status(StatusReport {
                state: State::Failed,
                prompt: None,
                failure: Some(FailureCode::AuthFailed),
                failure_detail: Some("authentication failed".into()),
                federated: false,
                version: None,
            }),
        )
        .expect("write");
        assert_eq!(
            String::from_utf8(out).expect("utf8").trim_end(),
            r#"{"type":"status","state":"failed","prompt":null,"failure":"auth_failed","failure_detail":"authentication failed","federated":false}"#
        );
    }

    #[test]
    fn every_failure_code_has_its_documented_wire_name() {
        let cases = [
            (FailureCode::AuthFailed, "auth_failed"),
            (FailureCode::EngineFatal, "engine_fatal"),
            (FailureCode::EngineExited, "engine_exited"),
            (FailureCode::ManagementTimeout, "management_timeout"),
            (FailureCode::ManagementUnavailable, "management_unavailable"),
        ];
        for (code, name) in cases {
            assert_eq!(
                serde_json::to_string(&code).expect("serialise"),
                format!("\"{name}\"")
            );
        }
    }

    #[test]
    fn every_error_code_has_its_documented_wire_name() {
        let cases = [
            (ErrorCode::Unauthorized, "unauthorized"),
            (ErrorCode::BadRequest, "bad_request"),
            (ErrorCode::InvalidProfile, "invalid_profile"),
            (ErrorCode::Busy, "busy"),
            (ErrorCode::TooManyConnections, "too_many_connections"),
            (ErrorCode::NotRunning, "not_running"),
            (ErrorCode::NoPrompt, "no_prompt"),
            (ErrorCode::InvalidAnswer, "invalid_answer"),
            (ErrorCode::EngineUnavailable, "engine_unavailable"),
            (ErrorCode::HelperReplaced, "helper_replaced"),
            (ErrorCode::Internal, "internal"),
        ];
        for (code, name) in cases {
            assert_eq!(
                serde_json::to_string(&code).expect("serialise"),
                format!("\"{name}\"")
            );
        }
    }
}
