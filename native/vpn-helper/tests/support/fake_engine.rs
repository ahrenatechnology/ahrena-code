//! Test-only stand-in for the OpenVPN engine. It parses the few arguments
//! the helper passes, reads the profile, speaks the management protocol and
//! behaves according to the profile's first `remote` host:
//!
//! - `connect.test`: reports CONNECTED, then waits to be stopped
//! - `hold.test`: connects to the management socket and waits
//! - `reconnecting.test`: reports RECONNECTING and never connects, as an
//!   engine looping on `auth-failure` does
//! - `silent.test`: never connects to the management socket
//! - `fail.test`: exits with status 1 before connecting
//! - `auth.test`: asks for credentials, then reports CONNECTED
//! - `authfail.test`: rejects the login, then exits with status 1
//! - `challenge.test`: asks for credentials with a static challenge, then CONNECTED
//! - `federated.test`: the AWS federated sign-in, then CONNECTED
//! - `federated-reauth.test`: the same sign-in twice, as when a connected
//!   tunnel restarts to re-authenticate: CONNECTED after each answer
//!
//! It echoes what it sees to stderr, secrets included, so tests can prove
//! the helper scrubs its engine's output.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::time::Duration;

fn say(text: &str) {
    let _ = writeln!(std::io::stderr(), "fake-engine: {text}");
}

fn arg_after(args: &[String], flag: &str) -> Option<String> {
    args.iter()
        .position(|a| a == flag)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn mode_of(path: &std::path::Path) -> String {
    match std::fs::metadata(path) {
        Ok(m) => format!("{:o}", m.permissions().mode() & 0o7777),
        Err(_) => "missing".to_owned(),
    }
}

fn remote_host(config: &str) -> String {
    for line in config.lines() {
        if let Some(rest) = line.strip_prefix("remote ") {
            return rest
                .split_whitespace()
                .next()
                .unwrap_or("")
                .trim_matches('"')
                .to_owned();
        }
    }
    String::new()
}

fn send(stream: &mut UnixStream, line: &str) {
    let _ = stream.write_all(format!("{line}\n").as_bytes());
}

fn read_line(reader: &mut BufReader<UnixStream>) -> Option<String> {
    let mut line = String::new();
    match reader.read_line(&mut line) {
        Ok(0) | Err(_) => None,
        Ok(_) => Some(line.trim_end().to_owned()),
    }
}

/// Wait until the helper closes the connection or asks the engine to exit.
fn wait_until_closed(reader: &mut BufReader<UnixStream>) {
    while let Some(line) = read_line(reader) {
        if line == "signal SIGTERM" {
            say("received signal SIGTERM");
            return;
        }
    }
}

fn ask_for_credentials(
    stream: &mut UnixStream,
    reader: &mut BufReader<UnixStream>,
    challenge: bool,
) {
    let prompt = if challenge {
        ">PASSWORD:Need 'Auth' username/password SC:1,Enter code"
    } else {
        ">PASSWORD:Need 'Auth' username/password"
    };
    send(stream, prompt);
    for _ in 0..2 {
        if let Some(line) = read_line(reader) {
            say(&format!("received {line}"));
        }
    }
}

/// The soft restart the engine does after a CRV1 rejection or a drop: it goes
/// back to the management hold and stays there until it is released.
fn restart(stream: &mut UnixStream, reader: &mut BufReader<UnixStream>) {
    send(stream, ">STATE:1700000000,RECONNECTING,auth-failure,,,,,");
    send(stream, ">HOLD:Waiting for hold release:0");
    while let Some(command) = read_line(reader) {
        say(&format!("management command: {command}"));
        if command == "hold release" {
            return;
        }
    }
    std::process::exit(0);
}

/// A federated sign-in: placeholder credentials first, then the CRV1
/// challenge, whose colon-bearing text carries the identity provider URL,
/// then a soft restart and the query for its answer. The challenge has the shape AWS sends: a
/// state id with slashes and the user field as Python's repr of base64 "N/A".
fn federated_sign_in(stream: &mut UnixStream, reader: &mut BufReader<UnixStream>) {
    ask_for_credentials(stream, reader, false);
    send(
        stream,
        ">PASSWORD:Verification Failed: 'Auth' ['CRV1:R:instance-1/7207504838773445552/1fed7aad-0000:b'Ti9B':https://portal.sso.us-west-2.amazonaws.com/saml/assertion/abc?SAMLRequest=fVJNc5%2Bx&RelayState=r1']",
    );
    restart(stream, reader);
    ask_for_credentials(stream, reader, false);
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let config_path = arg_after(&args, "--config").unwrap_or_default();
    let config = std::fs::read_to_string(&config_path).unwrap_or_default();
    let dir = std::path::Path::new(&config_path)
        .parent()
        .map(std::path::Path::to_path_buf)
        .unwrap_or_default();
    say(&format!(
        "exe={}",
        std::env::current_exe()
            .map(|p| p.display().to_string())
            .unwrap_or_default()
    ));
    say(&format!(
        "config mode={} dir_mode={}",
        mode_of(std::path::Path::new(&config_path)),
        mode_of(&dir)
    ));
    say(&format!("env_vars={}", std::env::vars().count()));
    for name in ["OPENSSL_CONF", "OPENSSL_MODULES", "OPENSSL_ENGINES"] {
        say(&format!(
            "env {name}={}",
            std::env::var(name).unwrap_or_default()
        ));
    }
    for line in config.lines() {
        say(&format!("config| {line}"));
    }
    let host = remote_host(&config);
    if host == "fail.test" {
        std::process::exit(1);
    }
    if host == "silent.test" {
        std::thread::sleep(Duration::from_secs(60));
        return;
    }
    let socket = arg_after(&args, "--management").unwrap_or_default();
    let mut stream = (0..50)
        .find_map(|_| {
            UnixStream::connect(&socket).ok().or_else(|| {
                std::thread::sleep(Duration::from_millis(20));
                None
            })
        })
        .unwrap_or_else(|| std::process::exit(2));
    let mut reader = BufReader::new(stream.try_clone().unwrap_or_else(|_| std::process::exit(2)));
    send(&mut stream, ">HOLD:Waiting for hold release:0");
    for _ in 0..2 {
        if let Some(command) = read_line(&mut reader) {
            say(&format!("management command: {command}"));
            send(&mut stream, "SUCCESS: ok");
        }
    }
    match host.as_str() {
        "auth.test" => ask_for_credentials(&mut stream, &mut reader, false),
        "federated.test" => federated_sign_in(&mut stream, &mut reader),
        "federated-reauth.test" => {
            federated_sign_in(&mut stream, &mut reader);
            send(
                &mut stream,
                ">STATE:1700000000,CONNECTED,SUCCESS,10.8.0.2,1.2.3.4,1194,,",
            );
            restart(&mut stream, &mut reader);
            federated_sign_in(&mut stream, &mut reader);
        }
        "challenge.test" => ask_for_credentials(&mut stream, &mut reader, true),
        "authfail.test" => {
            send(&mut stream, ">PASSWORD:Verification Failed: 'Auth'");
            std::process::exit(1);
        }
        "reconnecting.test" => {
            send(
                &mut stream,
                ">STATE:1700000000,RECONNECTING,auth-failure,,,,,",
            );
            wait_until_closed(&mut reader);
            return;
        }
        _ => {}
    }
    if host != "hold.test" {
        send(
            &mut stream,
            ">STATE:1700000000,CONNECTED,SUCCESS,10.8.0.2,1.2.3.4,1194,,",
        );
    }
    wait_until_closed(&mut reader);
}
