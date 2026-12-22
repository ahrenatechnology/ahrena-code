//! The engine's management interface: parse what it says, format what we
//! answer. Credentials only ever pass through here in memory.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use thiserror::Error;

pub use crate::protocol::Prompt;
use crate::protocol::{DynamicChallenge, PromptKind};

/// Sent once, right after the engine connects: report state changes, then
/// let it leave the hold that `--management-hold` put it in. A restart puts
/// it back there; the supervisor releases those holds as they are reported.
pub const STARTUP_COMMANDS: [&str; 2] = ["state on", "hold release"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum EngineState {
    Connected,
    Exiting,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum Event {
    Prompt(Prompt),
    /// The engine rejected the login with a CRV1 challenge; the query for
    /// the answer follows as an ordinary `Prompt`.
    DynamicChallenge(PendingChallenge),
    State(EngineState),
    AuthFailed,
    HoldWaiting,
    Fatal,
    Other,
}

/// A CRV1 challenge, waiting for the engine's next credential query.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct PendingChallenge {
    pub state_id: String,
    pub username: String,
    pub text: String,
    pub echo: bool,
}

impl PendingChallenge {
    pub fn into_prompt(self) -> Prompt {
        Prompt {
            kind: PromptKind::DynamicChallenge,
            challenge: Some(self.text),
            echo: self.echo,
            dynamic: Some(DynamicChallenge {
                state_id: self.state_id,
                username: self.username,
            }),
        }
    }
}

/// Longest answer to a dynamic challenge (a SAML response is large).
pub const MAX_CHALLENGE_RESPONSE_BYTES: usize = 16 * 1024;

/// Classify one line from the engine. The line's text is not kept, except a
/// challenge prompt, which is meant for the user.
pub fn parse_line(line: &str) -> Event {
    if let Some(rest) = line.strip_prefix(">PASSWORD:") {
        return parse_password(rest);
    }
    if let Some(rest) = line.strip_prefix(">STATE:") {
        return Event::State(parse_state(rest));
    }
    if line.starts_with(">HOLD:") {
        return Event::HoldWaiting;
    }
    if line.starts_with(">FATAL:") {
        return Event::Fatal;
    }
    Event::Other
}

fn parse_password(rest: &str) -> Event {
    if rest.starts_with("Verification Failed") {
        return parse_crv1(rest).map_or(Event::AuthFailed, Event::DynamicChallenge);
    }
    if let Some(after) = rest.strip_prefix("Need 'Auth' username/password") {
        return Event::Prompt(auth_prompt(after.trim()));
    }
    if rest.starts_with("Need 'Private Key' password") {
        return Event::Prompt(Prompt {
            kind: PromptKind::PrivateKey,
            challenge: None,
            echo: false,
            dynamic: None,
        });
    }
    Event::Other
}

/// `... ['CRV1:<flags>:<state id>:<base64 user>:<text>']`. The text may hold
/// colons, so it is the rest of the line. AWS Client VPN writes the user as
/// Python's repr of the base64 bytes, `b'Ti9B'`; the wrapper is accepted only
/// when both its ends are there.
fn parse_crv1(rest: &str) -> Option<PendingChallenge> {
    let start = rest.find("CRV1:")? + "CRV1:".len();
    let body = rest[start..].trim_end().trim_end_matches("']");
    let mut parts = body.splitn(4, ':');
    let (flags, state_id, user, text) =
        (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    let username = String::from_utf8(BASE64.decode(unwrap_bytes_repr(user)?).ok()?).ok()?;
    // A control character would let the user name or state id end the
    // management command it is placed in and start another.
    let has_control = |text: &str| text.chars().any(char::is_control);
    if state_id.is_empty()
        || has_control(state_id)
        || has_control(&username)
        || !flags.split(',').any(|f| f == "R")
    {
        return None;
    }
    Some(PendingChallenge {
        state_id: state_id.to_owned(),
        username,
        text: text.to_owned(),
        echo: flags.split(',').any(|f| f == "E"),
    })
}

/// The base64 inside an exact `b'...'` wrapper; text without the wrapper is
/// returned as it is. A wrapper with one end missing is not a user field.
fn unwrap_bytes_repr(field: &str) -> Option<&str> {
    match (field.strip_prefix("b'"), field.ends_with('\'')) {
        (Some(inner), true) => inner.strip_suffix('\''),
        (None, false) => Some(field),
        _ => None,
    }
}

/// `SC:<echo>,<text>` after the prompt marks a static challenge.
fn auth_prompt(after: &str) -> Prompt {
    let challenge = after.strip_prefix("SC:").and_then(|sc| sc.split_once(','));
    Prompt {
        kind: PromptKind::Auth,
        echo: challenge.is_some_and(|(flag, _)| flag == "1"),
        challenge: challenge.map(|(_, text)| text.to_owned()),
        dynamic: None,
    }
}

fn parse_state(rest: &str) -> EngineState {
    match rest.split(',').nth(1) {
        Some("CONNECTED") => EngineState::Connected,
        Some("EXITING") => EngineState::Exiting,
        _ => EngineState::Other,
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
#[non_exhaustive]
pub enum AnswerError {
    #[error("a required field is missing, or a field the prompt does not take was sent")]
    MissingField,
    #[error("a challenge response was sent for a prompt that has no challenge")]
    UnexpectedChallengeResponse,
    #[error("a value contains a control character")]
    ControlCharacter,
    #[error("the challenge response is longer than {MAX_CHALLENGE_RESPONSE_BYTES} bytes")]
    TooLong,
}

/// The management commands that answer `prompt`.
///
/// Every value is quoted and escaped; a control character is refused, since
/// a newline would end the command and start another.
pub fn answer_commands(
    prompt: &Prompt,
    username: Option<&str>,
    password: Option<&str>,
    challenge_response: Option<&str>,
) -> Result<Vec<String>, AnswerError> {
    for value in [username, password, challenge_response]
        .into_iter()
        .flatten()
    {
        if value.chars().any(|c| c.is_control()) {
            return Err(AnswerError::ControlCharacter);
        }
    }
    if prompt.kind == PromptKind::DynamicChallenge {
        return dynamic_answer(prompt, username, password, challenge_response);
    }
    let password = password.ok_or(AnswerError::MissingField)?;
    match prompt.kind {
        PromptKind::PrivateKey => {
            if username.is_some() || challenge_response.is_some() {
                return Err(AnswerError::MissingField);
            }
            Ok(vec![command("password", "Private Key", password)])
        }
        PromptKind::DynamicChallenge => Err(AnswerError::MissingField),
        PromptKind::Auth => {
            let username = username.ok_or(AnswerError::MissingField)?;
            let secret = auth_password(prompt, password, challenge_response)?;
            Ok(vec![
                command("username", "Auth", username),
                command("password", "Auth", &secret),
            ])
        }
    }
}

/// A dynamic challenge is answered with `CRV1::<state id>::<response>` and the
/// user name the engine sent. The caller supplies the response only.
fn dynamic_answer(
    prompt: &Prompt,
    username: Option<&str>,
    password: Option<&str>,
    response: Option<&str>,
) -> Result<Vec<String>, AnswerError> {
    let (Some(dynamic), None, None, Some(response)) =
        (&prompt.dynamic, username, password, response)
    else {
        return Err(AnswerError::MissingField);
    };
    if response.len() > MAX_CHALLENGE_RESPONSE_BYTES {
        return Err(AnswerError::TooLong);
    }
    let secret = format!("CRV1::{}::{response}", dynamic.state_id);
    Ok(vec![
        command("username", "Auth", &dynamic.username),
        command("password", "Auth", &secret),
    ])
}

/// With a static challenge the engine wants `SCRV1:<b64 password>:<b64 response>`.
fn auth_password(
    prompt: &Prompt,
    password: &str,
    challenge_response: Option<&str>,
) -> Result<String, AnswerError> {
    match (&prompt.challenge, challenge_response) {
        (Some(_), Some(response)) => Ok(format!(
            "SCRV1:{}:{}",
            BASE64.encode(password),
            BASE64.encode(response)
        )),
        (Some(_), None) => Err(AnswerError::MissingField),
        (None, Some(_)) => Err(AnswerError::UnexpectedChallengeResponse),
        (None, None) => Ok(password.to_owned()),
    }
}

fn command(verb: &str, name: &str, value: &str) -> String {
    let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
    format!("{verb} \"{name}\" \"{escaped}\"")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{DynamicChallenge, PromptKind};

    #[test]
    fn parses_the_prompts_the_engine_can_raise() {
        assert_eq!(
            parse_line(">PASSWORD:Need 'Auth' username/password"),
            Event::Prompt(Prompt {
                kind: PromptKind::Auth,
                challenge: None,
                echo: false,
                dynamic: None
            })
        );
        assert_eq!(
            parse_line(">PASSWORD:Need 'Auth' username/password SC:1,Enter your code"),
            Event::Prompt(Prompt {
                kind: PromptKind::Auth,
                challenge: Some("Enter your code".into()),
                echo: true,
                dynamic: None
            })
        );
        assert_eq!(
            parse_line(">PASSWORD:Need 'Auth' username/password SC:0,Code, with comma"),
            Event::Prompt(Prompt {
                kind: PromptKind::Auth,
                challenge: Some("Code, with comma".into()),
                echo: false,
                dynamic: None
            })
        );
        assert_eq!(
            parse_line(">PASSWORD:Need 'Private Key' password"),
            Event::Prompt(Prompt {
                kind: PromptKind::PrivateKey,
                challenge: None,
                echo: false,
                dynamic: None
            })
        );
    }

    #[test]
    fn parses_states_failures_and_ignores_the_rest() {
        assert_eq!(
            parse_line(">STATE:1700000000,CONNECTED,SUCCESS,10.8.0.2,1.2.3.4,1194,,"),
            Event::State(EngineState::Connected)
        );
        assert_eq!(
            parse_line(">STATE:1700000000,CONNECTING,,,,,,"),
            Event::State(EngineState::Other)
        );
        assert_eq!(
            parse_line(">STATE:1700000000,EXITING,exit-with-notification,,,,,"),
            Event::State(EngineState::Exiting)
        );
        assert_eq!(
            parse_line(">PASSWORD:Verification Failed: 'Auth'"),
            Event::AuthFailed
        );
        assert_eq!(
            parse_line(">HOLD:Waiting for hold release:0"),
            Event::HoldWaiting
        );
        assert_eq!(parse_line(">FATAL:something broke"), Event::Fatal);
        assert_eq!(parse_line("SUCCESS: hold release succeeded"), Event::Other);
        assert_eq!(parse_line(">LOG:1,I,hello"), Event::Other);
    }

    fn auth_prompt(challenge: Option<&str>) -> Prompt {
        Prompt {
            kind: PromptKind::Auth,
            challenge: challenge.map(str::to_owned),
            echo: false,
            dynamic: None,
        }
    }

    #[test]
    fn answers_a_credential_prompt_with_quoted_commands() {
        let commands = answer_commands(&auth_prompt(None), Some("alice"), Some("pa\"ss\\"), None)
            .expect("commands");
        assert_eq!(
            commands,
            vec![
                "username \"Auth\" \"alice\"".to_owned(),
                "password \"Auth\" \"pa\\\"ss\\\\\"".to_owned()
            ]
        );
    }

    #[test]
    fn answers_a_static_challenge_with_the_scrv1_form() {
        let commands = answer_commands(
            &auth_prompt(Some("Code?")),
            Some("alice"),
            Some("pw"),
            Some("123456"),
        )
        .expect("commands");
        assert_eq!(commands[1], "password \"Auth\" \"SCRV1:cHc=:MTIzNDU2\"");
        assert_eq!(
            answer_commands(&auth_prompt(Some("Code?")), Some("alice"), Some("pw"), None),
            Err(AnswerError::MissingField)
        );
        assert_eq!(
            answer_commands(
                &auth_prompt(None),
                Some("alice"),
                Some("pw"),
                Some("123456")
            ),
            Err(AnswerError::UnexpectedChallengeResponse)
        );
    }

    #[test]
    fn answers_a_private_key_prompt_with_a_password_only() {
        let prompt = Prompt {
            kind: PromptKind::PrivateKey,
            challenge: None,
            echo: false,
            dynamic: None,
        };
        let commands = answer_commands(&prompt, None, Some("kp"), None).expect("commands");
        assert_eq!(commands, vec!["password \"Private Key\" \"kp\"".to_owned()]);
        assert_eq!(
            answer_commands(&prompt, Some("u"), Some("kp"), None),
            Err(AnswerError::MissingField)
        );
    }

    #[test]
    fn a_value_cannot_smuggle_a_second_management_command() {
        for evil in [
            "pw\nsignal SIGTERM",
            "pw\rsignal SIGTERM",
            "pw\0",
            "pw\u{7f}",
        ] {
            assert_eq!(
                answer_commands(&auth_prompt(None), Some("alice"), Some(evil), None),
                Err(AnswerError::ControlCharacter),
                "{evil:?}"
            );
            assert_eq!(
                answer_commands(&auth_prompt(None), Some(evil), Some("pw"), None),
                Err(AnswerError::ControlCharacter)
            );
        }
    }

    #[test]
    fn fixed_commands_are_exactly_what_the_helper_sends_at_startup() {
        assert_eq!(STARTUP_COMMANDS, ["state on", "hold release"]);
    }

    const CRV1_LINE: &str = ">PASSWORD:Verification Failed: 'Auth' ['CRV1:R,E:sid123:QVdTdXNlcg==:Open https://sso.test/login?x=1:2 and paste']";

    #[test]
    fn parses_a_dynamic_challenge_with_colons_in_its_text() {
        let Event::DynamicChallenge(challenge) = parse_line(CRV1_LINE) else {
            panic!("expected a dynamic challenge");
        };
        assert_eq!(challenge.state_id, "sid123");
        assert_eq!(challenge.username, "AWSuser");
        assert_eq!(
            challenge.text,
            "Open https://sso.test/login?x=1:2 and paste"
        );
        assert!(challenge.echo);
    }

    // The line AWS Client VPN sends: the user field is Python's bytes repr of base64 "N/A".
    const AWS_CRV1_LINE: &str = ">PASSWORD:Verification Failed: 'Auth' ['CRV1:R:instance-1/7207504838773445552/1fed7aad-0000:b'Ti9B':https://portal.sso.us-west-2.amazonaws.com/saml/assertion/abc?SAMLRequest=fVJNc5%2Bx&RelayState=r1']";

    #[test]
    fn parses_the_challenge_aws_sends_with_a_bytes_wrapped_user() {
        let Event::DynamicChallenge(challenge) = parse_line(AWS_CRV1_LINE) else {
            panic!("expected a dynamic challenge");
        };
        assert_eq!(
            challenge.state_id,
            "instance-1/7207504838773445552/1fed7aad-0000"
        );
        assert_eq!(challenge.username, "N/A");
        assert_eq!(
            challenge.text,
            "https://portal.sso.us-west-2.amazonaws.com/saml/assertion/abc?SAMLRequest=fVJNc5%2Bx&RelayState=r1"
        );
        assert!(!challenge.echo);
    }

    #[test]
    fn the_bytes_wrapper_is_exact_both_ends_or_neither() {
        for user in [
            "b'Ti9B",
            "Ti9B'",
            "b\"Ti9B\"",
            "B'Ti9B'",
            "b'Ti9B''",
            "b'b'Ti9B''",
        ] {
            let line = format!(
                ">PASSWORD:Verification Failed: 'Auth' ['CRV1:R:sid:{user}:https://idp.test/x']"
            );
            assert_eq!(parse_line(&line), Event::AuthFailed, "{user}");
        }
        let plain = ">PASSWORD:Verification Failed: 'Auth' ['CRV1:R:sid:Ti9B:https://idp.test/x']";
        let Event::DynamicChallenge(challenge) = parse_line(plain) else {
            panic!("plain base64 is still accepted");
        };
        assert_eq!(challenge.username, "N/A");
    }

    #[test]
    fn a_malformed_dynamic_challenge_is_a_plain_authentication_failure() {
        for line in [
            ">PASSWORD:Verification Failed: 'Auth' ['CRV1:R:sid']",
            ">PASSWORD:Verification Failed: 'Auth' ['CRV1:R:sid:!!!notbase64:text']",
            ">PASSWORD:Verification Failed: 'Auth' ['CRV1:R::QVdTdXNlcg==:text']",
        ] {
            assert_eq!(parse_line(line), Event::AuthFailed, "{line}");
        }
    }

    #[test]
    fn a_control_character_in_the_user_or_state_makes_the_challenge_a_failure() {
        use base64::Engine as _;
        let encode = |s: &str| base64::engine::general_purpose::STANDARD.encode(s);
        let newline_user = encode("alice\nsignal SIGTERM");
        for (state, user) in [
            ("sid", newline_user.as_str()),
            ("sid\u{7f}x", "QVdTdXNlcg=="),
            ("sid\tx", "QVdTdXNlcg=="),
        ] {
            let line =
                format!(">PASSWORD:Verification Failed: 'Auth' ['CRV1:R:{state}:{user}:text']");
            assert_eq!(parse_line(&line), Event::AuthFailed, "{state:?}");
        }
    }

    fn dynamic_prompt() -> Prompt {
        Prompt {
            kind: PromptKind::DynamicChallenge,
            challenge: Some("Open the link".into()),
            echo: false,
            dynamic: Some(DynamicChallenge {
                state_id: "sid123".into(),
                username: "AWSuser".into(),
            }),
        }
    }

    #[test]
    fn answers_a_dynamic_challenge_with_the_crv1_password() {
        let commands =
            answer_commands(&dynamic_prompt(), None, None, Some("SAMLTOKEN")).expect("commands");
        assert_eq!(
            commands,
            vec![
                "username \"Auth\" \"AWSuser\"".to_owned(),
                "password \"Auth\" \"CRV1::sid123::SAMLTOKEN\"".to_owned()
            ]
        );
    }

    #[test]
    fn a_dynamic_challenge_answer_may_be_16_kib_but_not_more() {
        let max = "a".repeat(MAX_CHALLENGE_RESPONSE_BYTES);
        assert!(answer_commands(&dynamic_prompt(), None, None, Some(&max)).is_ok());
        let over = "a".repeat(MAX_CHALLENGE_RESPONSE_BYTES + 1);
        assert_eq!(
            answer_commands(&dynamic_prompt(), None, None, Some(&over)),
            Err(AnswerError::TooLong)
        );
    }

    #[test]
    fn a_dynamic_challenge_takes_only_a_response() {
        assert_eq!(
            answer_commands(&dynamic_prompt(), None, None, None),
            Err(AnswerError::MissingField)
        );
        assert_eq!(
            answer_commands(&dynamic_prompt(), Some("u"), None, Some("r")),
            Err(AnswerError::MissingField)
        );
        assert_eq!(
            answer_commands(&dynamic_prompt(), None, Some("p"), Some("r")),
            Err(AnswerError::MissingField)
        );
        assert_eq!(
            answer_commands(&dynamic_prompt(), None, None, Some("r\nsignal SIGTERM")),
            Err(AnswerError::ControlCharacter)
        );
    }
}
