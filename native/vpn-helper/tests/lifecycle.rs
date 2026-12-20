mod common;

use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

use ahrena_vpn_helper::protocol::{FailureCode, PromptKind, State};
use ahrena_vpn_helper::supervisor::SupervisorError;
use common::{env, env_with, federated_profile, profile, session_dirs, wait_for, wait_for_log};

fn mode(path: &std::path::Path) -> u32 {
    std::fs::metadata(path)
        .expect("metadata")
        .permissions()
        .mode()
        & 0o7777
}

#[test]
fn connects_and_deletes_the_profile_once_the_engine_reports_connected() {
    let env = env();
    env.supervisor
        .start(&profile("connect.test"))
        .expect("start");
    wait_for(&env.supervisor, State::Connected);
    let dirs = session_dirs(&env.work_root);
    assert_eq!(dirs.len(), 1);
    assert!(
        !dirs[0].join("profile.ovpn").exists(),
        "profile must be gone after connect"
    );
    env.supervisor.stop().expect("stop");
    wait_for(&env.supervisor, State::Idle);
    assert!(session_dirs(&env.work_root).is_empty());
}

#[test]
fn the_profile_is_private_and_has_persist_key_while_the_engine_reads_it() {
    let env = env();
    env.supervisor.start(&profile("hold.test")).expect("start");
    wait_for_log(&env.sink, "config mode=600 dir_mode=700");
    wait_for_log(&env.sink, "config| persist-key");
    let dirs = session_dirs(&env.work_root);
    assert_eq!(mode(&env.work_root), 0o700);
    assert_eq!(mode(&dirs[0]), 0o700);
    assert_eq!(mode(&dirs[0].join("profile.ovpn")), 0o600);
    env.supervisor.stop().expect("stop");
    wait_for(&env.supervisor, State::Idle);
}

#[test]
fn a_failed_start_leaves_no_profile_behind() {
    let env = env();
    env.supervisor.start(&profile("fail.test")).expect("start");
    let status = wait_for(&env.supervisor, State::Failed);
    assert_eq!(status.failure, Some(FailureCode::EngineExited));
    assert!(status.failure_detail.is_some());
    assert!(session_dirs(&env.work_root).is_empty());
}

#[test]
fn a_rejected_login_is_reported_as_auth_failed_even_though_the_engine_exits_with_an_error() {
    let env = env();
    env.supervisor
        .start(&profile("authfail.test"))
        .expect("start");
    let status = wait_for(&env.supervisor, State::Failed);
    assert_eq!(status.failure, Some(FailureCode::AuthFailed));
    assert!(session_dirs(&env.work_root).is_empty());
}

#[test]
fn an_engine_that_never_connects_is_stopped_and_cleaned_up() {
    let env = env_with(Duration::from_millis(400));
    env.supervisor
        .start(&profile("silent.test"))
        .expect("start");
    let status = wait_for(&env.supervisor, State::Failed);
    assert_eq!(status.failure, Some(FailureCode::ManagementTimeout));
    assert!(session_dirs(&env.work_root).is_empty());
}

#[test]
fn a_profile_with_a_denied_directive_never_reaches_the_engine() {
    let env = env();
    let evil = format!("{}up /bin/sh\n", profile("connect.test"));
    let err = env.supervisor.start(&evil).expect_err("rejected");
    assert!(matches!(err, SupervisorError::InvalidProfile(_)));
    assert_eq!(env.supervisor.status().state, State::Idle);
    assert!(session_dirs(&env.work_root).is_empty());
    assert!(env.sink.lines().iter().all(|l| !l.contains("fake-engine")));
}

#[test]
fn only_the_configured_engine_is_executed_with_a_cleared_environment() {
    let env = env();
    env.supervisor.start(&profile("hold.test")).expect("start");
    wait_for_log(&env.sink, "fake-engine: exe=");
    let line = env
        .sink
        .lines()
        .into_iter()
        .find(|l| l.contains("fake-engine: exe="))
        .expect("line");
    assert!(
        line.ends_with(&format!("exe={}", env.engine.display())),
        "{line}"
    );
    wait_for_log(&env.sink, "env_vars=4");
    wait_for_log(&env.sink, "env OPENSSL_ENGINES=");
    let lines = env.sink.lines();
    let value = |name: &str| {
        lines
            .iter()
            .find_map(|l| {
                l.split_once(&format!("fake-engine: env {name}="))
                    .map(|(_, v)| v.to_owned())
            })
            .expect("env line")
    };
    assert_eq!(value("OPENSSL_CONF"), "/dev/null");
    let empty = env.engine.parent().expect("install dir").join("empty");
    assert_eq!(value("OPENSSL_MODULES"), empty.display().to_string());
    assert_eq!(value("OPENSSL_ENGINES"), empty.display().to_string());
    env.supervisor.stop().expect("stop");
    wait_for(&env.supervisor, State::Idle);
}

#[test]
fn credentials_are_answered_in_memory_and_never_logged() {
    let env = env();
    env.supervisor.start(&profile("auth.test")).expect("start");
    let status = wait_for(&env.supervisor, State::AwaitingInput);
    let prompt = status.prompt.expect("prompt");
    assert_eq!(prompt.kind, PromptKind::Auth);
    assert_eq!(prompt.challenge, None);
    env.supervisor
        .answer(
            PromptKind::Auth,
            Some("alice-login"),
            Some("Tr0ub4dor&3"),
            None,
        )
        .expect("answer");
    wait_for(&env.supervisor, State::Connected);
    wait_for_log(&env.sink, "fake-engine: received password");
    assert_no_secret_in_logs(&env, &["alice-login", "Tr0ub4dor&3"]);
    assert!(
        env.sink.lines().iter().any(|l| l.contains("[REDACTED]")),
        "the engine did echo them"
    );
    env.supervisor.stop().expect("stop");
    wait_for(&env.supervisor, State::Idle);
}

#[test]
fn a_static_challenge_is_answered_and_the_otp_never_logged() {
    let env = env();
    env.supervisor
        .start(&profile("challenge.test"))
        .expect("start");
    let prompt = wait_for(&env.supervisor, State::AwaitingInput)
        .prompt
        .expect("prompt");
    assert_eq!(prompt.challenge.as_deref(), Some("Enter code"));
    assert!(prompt.echo);
    env.supervisor
        .answer(
            PromptKind::Auth,
            Some("alice-login"),
            Some("Tr0ub4dor&3"),
            Some("493021"),
        )
        .expect("answer");
    wait_for(&env.supervisor, State::Connected);
    wait_for_log(&env.sink, "fake-engine: received password");
    assert_no_secret_in_logs(&env, &["493021", "alice-login", "Tr0ub4dor&3"]);
    env.supervisor.stop().expect("stop");
    wait_for(&env.supervisor, State::Idle);
}

const AWS_SIGN_IN_URL: &str = "https://portal.sso.us-west-2.amazonaws.com/saml/assertion/abc?SAMLRequest=fVJNc5%2Bx&RelayState=r1";

#[test]
fn a_federated_sign_in_answers_the_placeholder_then_surfaces_the_challenge() {
    let env = env();
    env.supervisor
        .start(&federated_profile("federated.test"))
        .expect("start");
    let status = wait_for(&env.supervisor, State::AwaitingInput);
    assert!(status.federated);
    let prompt = status.prompt.expect("prompt");
    assert_eq!(prompt.kind, PromptKind::DynamicChallenge);
    assert_eq!(prompt.challenge.as_deref(), Some(AWS_SIGN_IN_URL));
    wait_for_log(&env.sink, "fake-engine: received username");
    let profile_text: Vec<String> = env
        .sink
        .lines()
        .into_iter()
        .filter(|l| l.contains("config|"))
        .collect();
    assert!(
        profile_text.iter().all(|l| !l.contains("auth-federate")),
        "the engine must never see auth-federate"
    );
    let response = "x".repeat(16 * 1024);
    env.supervisor
        .answer(PromptKind::DynamicChallenge, None, None, Some(&response))
        .expect("answer");
    wait_for(&env.supervisor, State::Connected);
    assert_no_secret_in_logs(&env, &["N/A", "ACS::35001", &response]);
    env.supervisor.stop().expect("stop");
    wait_for(&env.supervisor, State::Idle);
}

#[test]
fn a_connected_federated_tunnel_that_re_authenticates_runs_the_sign_in_again() {
    let env = env();
    env.supervisor
        .start(&federated_profile("federated-reauth.test"))
        .expect("start");
    wait_for(&env.supervisor, State::AwaitingInput);
    env.supervisor
        .answer(PromptKind::DynamicChallenge, None, None, Some("first"))
        .expect("first answer");
    // The engine connects, then asks for credentials again. The helper answers
    // the placeholder itself again and surfaces the new challenge, not a
    // username and password prompt.
    let again = wait_for(&env.supervisor, State::AwaitingInput);
    let prompt = again.prompt.expect("prompt");
    assert_eq!(prompt.kind, PromptKind::DynamicChallenge);
    assert_eq!(prompt.challenge.as_deref(), Some(AWS_SIGN_IN_URL));
    env.supervisor
        .answer(PromptKind::DynamicChallenge, None, None, Some("second"))
        .expect("second answer");
    wait_for(&env.supervisor, State::Connected);
    env.supervisor.stop().expect("stop");
    wait_for(&env.supervisor, State::Idle);
}

#[test]
fn a_dynamic_challenge_response_over_16_kib_is_refused() {
    let env = env();
    env.supervisor
        .start(&federated_profile("federated.test"))
        .expect("start");
    wait_for(&env.supervisor, State::AwaitingInput);
    let response = "x".repeat(16 * 1024 + 1);
    let error = env
        .supervisor
        .answer(PromptKind::DynamicChallenge, None, None, Some(&response))
        .expect_err("too long");
    assert!(matches!(error, SupervisorError::InvalidAnswer(_)));
    env.supervisor.stop().expect("stop");
    wait_for(&env.supervisor, State::Idle);
}

#[test]
fn a_signature_that_stops_verifying_between_starts_blocks_the_second_engine() {
    let env = env();
    env.supervisor.start(&profile("hold.test")).expect("start");
    wait_for_log(&env.sink, "fake-engine: exe=");
    env.supervisor.stop().expect("stop");
    wait_for(&env.supervisor, State::Idle);
    let before = env
        .sink
        .lines()
        .iter()
        .filter(|l| l.contains("fake-engine: exe="))
        .count();
    env.signature
        .reject
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let error = env
        .supervisor
        .start(&profile("hold.test"))
        .expect_err("refused");
    assert!(matches!(error, SupervisorError::Engine(_)), "{error:?}");
    assert_eq!(env.supervisor.status().state, State::Idle);
    assert!(session_dirs(&env.work_root).is_empty());
    let after = env
        .sink
        .lines()
        .iter()
        .filter(|l| l.contains("fake-engine: exe="))
        .count();
    assert_eq!(before, after, "no second engine may run");
}

fn assert_no_secret_in_logs(env: &common::Env, secrets: &[&str]) {
    use base64::Engine as _;
    let encode = |s: &str| base64::engine::general_purpose::STANDARD.encode(s);
    for line in env.sink.lines() {
        for secret in secrets {
            assert!(!line.contains(secret), "secret leaked in: {line}");
            assert!(
                !line.contains(&encode(secret)),
                "encoded secret leaked in: {line}"
            );
        }
        assert!(
            !line.contains("MIIEvQIBADAN"),
            "key material leaked in: {line}"
        );
        assert!(!line.contains("PRIVATE KEY"), "key block leaked in: {line}");
    }
}

#[test]
fn rejects_answers_that_do_not_fit_the_prompt_or_try_to_inject() {
    let env = env();
    assert!(matches!(
        env.supervisor
            .answer(PromptKind::Auth, Some("u"), Some("p"), None),
        Err(SupervisorError::NoPrompt)
    ));
    env.supervisor.start(&profile("auth.test")).expect("start");
    wait_for(&env.supervisor, State::AwaitingInput);
    assert!(matches!(
        env.supervisor
            .answer(PromptKind::PrivateKey, None, Some("p"), None),
        Err(SupervisorError::NoPrompt)
    ));
    assert!(matches!(
        env.supervisor
            .answer(PromptKind::Auth, Some("u"), Some("p\nsignal SIGTERM"), None),
        Err(SupervisorError::InvalidAnswer(_))
    ));
    assert_eq!(env.supervisor.status().state, State::AwaitingInput);
    env.supervisor.stop().expect("stop");
    wait_for(&env.supervisor, State::Idle);
}

#[test]
fn start_while_running_is_busy_and_stop_while_idle_is_not_running() {
    let env = env();
    assert!(matches!(
        env.supervisor.stop(),
        Err(SupervisorError::NotRunning)
    ));
    env.supervisor.start(&profile("hold.test")).expect("start");
    assert!(matches!(
        env.supervisor.start(&profile("hold.test")),
        Err(SupervisorError::Busy)
    ));
    env.supervisor.stop().expect("stop");
    wait_for(&env.supervisor, State::Idle);
}

#[test]
fn stale_sessions_from_a_previous_run_are_removed_at_startup() {
    let env = env();
    let stale = env.work_root.join("s1-1");
    std::fs::create_dir_all(&stale).expect("mkdir");
    std::fs::write(stale.join("profile.ovpn"), "leftover").expect("write");
    let again = common::env_in(&env);
    drop(again);
    assert!(session_dirs(&env.work_root).is_empty());
}

#[test]
fn an_engine_that_cannot_be_executed_fails_the_start_and_leaves_nothing_behind() {
    let env = env();
    let bogus = env._tmp.path().join("not-an-engine");
    std::fs::write(&bogus, b"#!/nonexistent/interpreter\n").expect("write");
    std::fs::set_permissions(&bogus, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let config = ahrena_vpn_helper::supervisor::SupervisorConfig::new(
        common::guard_for(&bogus, &env._tmp.path().join("installed-bogus")).0,
        env.work_root.clone(),
        Duration::from_secs(5),
        Duration::from_secs(1),
    );
    let logger = ahrena_vpn_helper::log::Logger::new(
        env.sink.clone(),
        ahrena_vpn_helper::redact::SecretRegistry::default(),
    );
    let supervisor =
        ahrena_vpn_helper::supervisor::Supervisor::new(config, logger).expect("supervisor");
    let err = supervisor
        .start(&profile("connect.test"))
        .expect_err("cannot exec");
    assert!(matches!(err, SupervisorError::EngineStart(_)), "{err:?}");
    assert_eq!(supervisor.status().state, State::Idle);
    assert!(session_dirs(&env.work_root).is_empty());
}
