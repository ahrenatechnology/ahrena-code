mod common;

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use ahrena_vpn_helper::client::{Backoff, forward_with};

use ahrena_vpn_helper::log::Logger;
use ahrena_vpn_helper::peer::{
    CLIENT_IDENTIFIER, CS_RUNTIME, CodeSignature, PeerError, PeerPolicy, PeerToken, SigningInfo,
};
use ahrena_vpn_helper::redact::SecretRegistry;
use ahrena_vpn_helper::server::Server;
use ahrena_vpn_helper::supervisor::Supervisor;
use common::{profile, session_dirs};
use serde_json::{Value, json};

struct Fixed(bool);

impl CodeSignature for Fixed {
    fn peer_token(&self, _: &UnixStream) -> Result<PeerToken, PeerError> {
        Ok(PeerToken::new([501, 501, 20, 501, 20, 1, 1, 1]))
    }
    fn signing_info(&self, _: &PeerToken) -> Result<SigningInfo, PeerError> {
        Ok(SigningInfo::new(CS_RUNTIME, vec![]))
    }
    fn console_user_uid(&self) -> Result<u32, PeerError> {
        Ok(501)
    }
    fn satisfies(&self, _: &PeerToken, _: &str) -> Result<bool, PeerError> {
        Ok(self.0)
    }
}

struct Harness {
    env: common::Env,
    socket: std::path::PathBuf,
    server: Arc<Server>,
    supervisor: Arc<Supervisor>,
}

/// Takes `slow_calls` authorizations, each of which waits `delay` and fails,
/// then authorizes every later caller at once. The first callers are the
/// flood; the one that comes after is the real client.
struct Flood {
    calls: AtomicUsize,
    slow_calls: usize,
    delay: Duration,
}

impl Flood {
    fn new(slow_calls: usize, delay: Duration) -> Self {
        Self {
            calls: AtomicUsize::new(0),
            slow_calls,
            delay,
        }
    }
}

impl CodeSignature for Flood {
    fn peer_token(&self, _: &UnixStream) -> Result<PeerToken, PeerError> {
        Ok(PeerToken::new([501, 501, 20, 501, 20, 1, 1, 1]))
    }
    fn signing_info(&self, _: &PeerToken) -> Result<SigningInfo, PeerError> {
        Ok(SigningInfo::new(CS_RUNTIME, vec![]))
    }
    fn console_user_uid(&self) -> Result<u32, PeerError> {
        Ok(501)
    }
    fn satisfies(&self, _: &PeerToken, _: &str) -> Result<bool, PeerError> {
        if self.calls.fetch_add(1, Ordering::SeqCst) < self.slow_calls {
            std::thread::sleep(self.delay);
            return Ok(false);
        }
        Ok(true)
    }
}

fn harness(signed: bool) -> Harness {
    harness_with(Box::new(Fixed(signed)))
}

fn harness_with(signature: Box<dyn CodeSignature>) -> Harness {
    let env = common::env();
    let socket = env._tmp.path().join("helper.sock");
    let listener = UnixListener::bind(&socket).expect("bind");
    let supervisor = Arc::new(common::env_in(&env));
    let policy = PeerPolicy::for_team("ABCDE12345", CLIENT_IDENTIFIER, signature).expect("policy");
    let logger = Logger::new(env.sink.clone(), SecretRegistry::default());
    let server = Arc::new(Server::new(
        listener,
        policy,
        Arc::clone(&supervisor),
        logger,
    ));
    Harness {
        env,
        socket,
        server,
        supervisor,
    }
}

fn spawn_run(h: &Harness) {
    let server = Arc::clone(&h.server);
    std::thread::spawn(move || {
        let _ = server.run();
    });
}

fn serve_one(h: &Harness) -> std::thread::JoinHandle<()> {
    let server = Arc::clone(&h.server);
    std::thread::spawn(move || server.serve_one().expect("serve"))
}

struct Client {
    writer: UnixStream,
    reader: BufReader<UnixStream>,
}

fn connect(h: &Harness) -> Client {
    let writer = UnixStream::connect(&h.socket).expect("connect");
    writer
        .set_read_timeout(Some(Duration::from_secs(10)))
        .expect("timeout");
    Client {
        reader: BufReader::new(writer.try_clone().expect("clone")),
        writer,
    }
}

impl Client {
    fn send(&mut self, request: &Value) -> Value {
        self.send_raw(format!("{request}\n").as_bytes())
    }

    fn send_raw(&mut self, bytes: &[u8]) -> Value {
        self.writer.write_all(bytes).expect("write");
        self.read_response()
    }

    fn read_response(&mut self) -> Value {
        let mut line = String::new();
        self.reader.read_line(&mut line).expect("read");
        serde_json::from_str(&line).expect("json response")
    }
}

#[test]
fn a_caller_not_signed_with_the_team_is_refused_before_any_command_runs() {
    let h = harness(false);
    let handle = serve_one(&h);
    let mut client = connect(&h);
    // A refused peer is answered before anything it sends is read, and then
    // dropped, so the response is read first and the request is never needed.
    let response = client.read_response();
    assert_eq!(response["type"], "error");
    assert_eq!(response["code"], "unauthorized");
    let _ = client.writer.write_all(
        format!(
            "{}\n",
            json!({"type": "start", "profile": profile("connect.test")})
        )
        .as_bytes(),
    );
    handle.join().expect("server thread");
    assert_eq!(
        h.supervisor.status().state,
        ahrena_vpn_helper::protocol::State::Idle
    );
    assert!(session_dirs(&h.env.work_root).is_empty());
    assert!(
        h.env
            .sink
            .lines()
            .iter()
            .all(|l| !l.contains("fake-engine"))
    );
}

#[test]
fn an_idle_client_does_not_lock_out_a_second_authorized_client() {
    let h = harness(true);
    spawn_run(&h);
    // The first client connects and then says nothing.
    let _idle = connect(&h);
    let mut second = connect(&h);
    assert_eq!(second.send(&json!({"type": "status"}))["state"], "idle");
}

#[test]
fn a_signed_caller_can_start_poll_and_stop() {
    let h = harness(true);
    let handle = serve_one(&h);
    let mut client = connect(&h);
    assert_eq!(client.send(&json!({"type": "status"}))["state"], "idle");
    let started = client.send(&json!({"type": "start", "profile": profile("connect.test")}));
    assert_eq!(started["type"], "ok");
    let deadline = Instant::now() + Duration::from_secs(10);
    while client.send(&json!({"type": "status"}))["state"] != "connected" {
        assert!(Instant::now() < deadline, "never connected");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(client.send(&json!({"type": "stop"}))["type"], "ok");
    while client.send(&json!({"type": "status"}))["state"] != "idle" {
        assert!(Instant::now() < deadline, "never stopped");
        std::thread::sleep(Duration::from_millis(20));
    }
    drop(client);
    handle.join().expect("server thread");
}

#[test]
fn errors_map_to_codes_and_a_bad_request_keeps_the_connection() {
    let h = harness(true);
    let handle = serve_one(&h);
    let mut client = connect(&h);
    let bad = client.send_raw(b"not json\n");
    assert_eq!(
        (bad["type"].as_str(), bad["code"].as_str()),
        (Some("error"), Some("bad_request"))
    );
    let evil = client.send(
        &json!({"type": "start", "profile": format!("{}up /bin/sh\n", profile("connect.test"))}),
    );
    assert_eq!(evil["code"], "invalid_profile");
    let path = client
        .send(&json!({"type": "start", "profile": profile("connect.test"), "engine": "/bin/sh"}));
    assert_eq!(path["code"], "bad_request");
    assert_eq!(client.send(&json!({"type": "stop"}))["code"], "not_running");
    let no_prompt =
        client.send(&json!({"type": "answer", "prompt": "auth", "username": "u", "password": "p"}));
    assert_eq!(no_prompt["code"], "no_prompt");
    assert!(session_dirs(&h.env.work_root).is_empty());
    drop(client);
    handle.join().expect("server thread");
}

#[test]
fn requests_are_never_written_to_the_log() {
    let h = harness(true);
    let handle = serve_one(&h);
    let mut client = connect(&h);
    client.send(&json!({"type": "answer", "prompt": "auth", "username": "alice-secret-user", "password": "hunter-two"}));
    client.send(&json!({"type": "start", "profile": "client\nremote a.test\n<key>\nKEYBYTESxyz\n</key>\nup x\n"}));
    drop(client);
    handle.join().expect("server thread");
    for line in h.env.sink.lines() {
        for secret in ["alice-secret-user", "hunter-two", "KEYBYTESxyz"] {
            assert!(!line.contains(secret), "leaked in {line}");
        }
    }
}

#[test]
fn an_oversized_request_closes_the_connection() {
    let h = harness(true);
    let handle = serve_one(&h);
    let mut client = connect(&h);
    let huge = vec![b'a'; ahrena_vpn_helper::protocol::MAX_REQUEST_BYTES + 100];
    let response = client.send_raw(&huge);
    assert_eq!(response["code"], "bad_request");
    let mut rest = String::new();
    assert_eq!(client.reader.read_line(&mut rest).expect("eof"), 0);
    handle.join().expect("server thread");
}

#[test]
fn connections_still_being_authorized_are_capped_and_the_rest_are_told_busy() {
    let h = harness_with(Box::new(Flood::new(100, Duration::from_millis(500))));
    spawn_run(&h);
    // Four connections that are still being authorized take every slot.
    let _flood: Vec<Client> = (0..4).map(|_| connect(&h)).collect();
    std::thread::sleep(Duration::from_millis(100));
    let mut fifth = connect(&h);
    let response = fifth.read_response();
    assert_eq!(response["code"], "busy");
    assert_eq!(response["message"], "too many connections");
}

#[test]
fn authorized_connections_are_capped_at_sixteen() {
    let h = harness(true);
    spawn_run(&h);
    // One at a time: a burst of sixteen would meet the cap on pending ones.
    let mut held: Vec<Client> = Vec::new();
    for _ in 0..16 {
        let mut client = connect(&h);
        assert_eq!(client.send(&json!({"type": "status"}))["state"], "idle");
        held.push(client);
    }
    let mut extra = connect(&h);
    let response = extra.read_response();
    assert_eq!(response["code"], "busy");
    assert_eq!(response["message"], "too many connections");
    // Once one leaves, its slot is free again.
    drop(held.pop());
    std::thread::sleep(Duration::from_millis(200));
    let mut next = connect(&h);
    assert_eq!(next.send(&json!({"type": "status"}))["state"], "idle");
}

fn forward_status(h: &Harness, backoff: &Backoff) -> Value {
    let mut out = Vec::new();
    forward_with(
        std::io::Cursor::new(b"{\"type\":\"status\"}\n".to_vec()),
        &mut out,
        &h.socket,
        backoff,
    )
    .expect("forward");
    serde_json::from_slice(&out).expect("json response")
}

#[test]
fn a_flood_of_unauthorized_connections_does_not_leave_an_authorized_client_busy() {
    let h = harness_with(Box::new(Flood::new(4, Duration::from_millis(150))));
    spawn_run(&h);
    let _flood: Vec<Client> = (0..4).map(|_| connect(&h)).collect();
    std::thread::sleep(Duration::from_millis(30));
    // Without retries the client meets the flood and is told busy.
    let once = forward_status(&h, &Backoff::new(1, Duration::from_millis(20)));
    assert_eq!(once["code"], "busy");
    // With the bounded backoff it outlasts the flood: the unauthorized
    // connections give their slots back as soon as they are refused.
    let retried = forward_status(&h, &Backoff::new(5, Duration::from_millis(40)));
    assert_eq!(retried["state"], "idle", "{retried}");
}
