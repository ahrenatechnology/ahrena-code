# ahrena-vpn-helper

A small macOS launchd daemon that does the one thing the Ahrena Code app must
not do as root: start the bundled OpenVPN engine, which creates the VPN
interface. The app registers it with `SMAppService` (macOS 13+; one approval
in System Settings > Login Items) and talks to it over a local Unix socket.

The helper runs only the engine that ships next to it, only for a caller signed
with the Ahrena Code team, and only on a profile it has vetted.

Issue #441, part of epic #439. Packaging the helper and the engine into the app
is #440. Windows and Linux are out of scope.

## Trust model

| Step | What the helper does |
|---|---|
| Accept | Reads the peer's audit token (`LOCAL_PEERTOKEN`) and asks the Security framework whether that code satisfies `anchor apple generic and certificate leaf[subject.OU] = "<TEAM_ID>"`. Nothing is read from the peer before this passes. Any error refuses. |
| Engine | Always `<bundle>/Contents/Resources/vpn/openvpn`, derived from the helper's own path (`<bundle>/Contents/MacOS/<helper>`). It must be a regular file, not a symlink, and not group- or world-writable. There is no field in the protocol for a program or a path. The engine runs with a cleared environment, `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, `/` as its directory and stdin closed. |
| Profile | Parsed and re-serialised by `sanitizer`; see below. Written to `<work root>/s<pid>-<n>/profile.ovpn`, mode 0600, in a 0700 directory under a 0700 work root (`/var/run/technology.ahrena.code.vpn-helper`) owned by the helper's user (root). Opened with `O_NOFOLLOW`, never overwritten. `persist-key` is added. |
| Cleanup | The profile is deleted when the engine reports `CONNECTED`, and again when the session ends however it ends, including a failed start. The session directory is removed with it. Leftovers from a crashed run are removed at startup. |
| Secrets | Passwords, OTPs and key material live in memory only. Every log line passes through `redact`: registered secrets (and their escaped and base64 forms), PEM blocks, management `username`/`password` commands and `SCRV1:` tokens are replaced. Requests are never logged, only their type. |

### Build-time team id

`build.rs` reads `AHRENA_VPN_HELPER_TEAM_ID`, falling back to
`T3CODE_APPLE_TEAM_ID` (the variable the desktop packaging already uses). A team
id is public and is not a secret. Without one the helper builds but refuses to
start, since it would have nobody to accept.

```sh
AHRENA_VPN_HELPER_TEAM_ID=ABCDE12345 cargo build --release --locked
```

### Profile sanitizer

`sanitizer::sanitize` tokenises each line the way OpenVPN does, rejects the
whole profile on the first denied directive, and emits the profile again from
what it parsed (comments dropped, every argument quoted), so what the engine
parses is what was checked. A leading `--` and upper-case names are handled.

Rejected, in any spelling:

- **Runs a program or loads code:** `up`, `down`, `down-pre`, `up-restart`,
  `route-up`, `route-pre-down`, `ipchange`, `tls-verify`,
  `auth-user-pass-verify`, `client-connect`, `client-disconnect`,
  `learn-address`, `tls-crypt-v2-verify`, `dns-updown`, `iproute`, `plugin`,
  `pkcs11-providers`, `provider`, `engine`, `config`, `script-security` above
  1, `inetd`, `daemon`, `syslog`, `genkey`, `mktun`, `rmtun`, `test-crypto`,
  `show-*`, and `setenv` of `DYLD_*`, `LD_*` or `PATH`.
- **Writes or depends on a path:** `log`, `log-append`, `status`, `writepid`,
  `memstats`, `cd`, `chroot`, `tmp-dir`, `tls-export-cert`,
  `ifconfig-pool-persist`, `dev-node`, `client-config-dir`,
  `auth-gen-token-secret`, `user`, `group`, `setcon`.
- **Management set by the profile:** every `management*` directive.
- **Reads a file as root:** `ca`, `capath`, `cert`, `key`, `dh`, `pkcs12`,
  `tls-auth`, `tls-crypt`, `tls-crypt-v2`, `crl-verify`, `extra-certs`,
  `secret`, `askpass`, `auth-user-pass` and `http-proxy-user-pass` given a
  path, and a file in the auth slot of `http-proxy` or `socks-proxy`. Bare
  `auth-user-pass` is allowed: the engine then asks through management.
- **Inline blocks** are allowed only for `ca`, `cert`, `key`, `dh`, `pkcs12`,
  `tls-auth`, `tls-crypt`, `tls-crypt-v2`, `crl-verify`, `extra-certs`, `secret`,
  `peer-fingerprint`, `auth-user-pass` and `http-proxy-user-pass`, and pass
  through untouched. `<connection>` blocks are parsed like the rest.

Anything not on these lists passes through. The list is a denylist taken from
the OpenVPN 2.6 manual; a directive added by a later release needs a review
before it is trusted (see "Left for native validation").

## Socket protocol

Newline-delimited JSON on `/var/run/technology.ahrena.code.vpn-helper.sock`
(mode 0666; the signature check is the gate). One response per request. A
request line is at most 1 MiB + 4 KiB. Unknown fields are refused.

| Request | Response |
|---|---|
| `{"type":"start","profile":"<ovpn text>"}` | `{"type":"ok"}` or an error |
| `{"type":"stop"}` | `{"type":"ok"}`; poll `status` until `idle` |
| `{"type":"status"}` | `{"type":"status","state":..,"prompt":..,"failure":..}` |
| `{"type":"answer","prompt":"auth"\|"private_key","username":..,"password":..,"challenge_response":..}` | `{"type":"ok"}` or an error |

`state` is `idle`, `starting`, `connecting`, `awaiting_input`, `connected`,
`stopping` or `failed` (`failure` then holds a reason). When the engine asks
for something, `state` is `awaiting_input` and `prompt` is
`{"kind":"auth"|"private_key","challenge":<text or null>,"echo":<bool>}`.
Answer it with a matching `answer`:

- `auth` needs `username` and `password`; add `challenge_response` exactly when
  `challenge` is not null (the helper builds the `SCRV1:` form).
- `private_key` needs `password` only.

Errors are `{"type":"error","code":..,"message":..}` with `code` one of
`unauthorized`, `bad_request`, `invalid_profile`, `busy`, `not_running`,
`no_prompt`, `invalid_answer`, `engine_unavailable`, `internal`. A refused peer
gets one `unauthorized` and is disconnected. A line that is too long or not
UTF-8 gets `bad_request` and is disconnected. Messages never repeat request
content.

The helper starts the engine with `--management <socket in the session dir>
unix --management-client --management-hold --management-query-passwords
--script-security 1`, listens on that socket itself, then sends `state on` and
`hold release`. A value that contains a control character is refused, so an
answer cannot add a management command.

## Layout

| File | Concern |
|---|---|
| `src/sanitizer.rs` | profile denylist and re-serialisation |
| `src/redact.rs`, `src/log.rs` | scrubbing and the log sink |
| `src/workdir.rs` | private directory and profile file |
| `src/engine_path.rs` | engine location and checks |
| `src/peer.rs`, `src/peer_macos.rs` | peer policy (portable) and the Security framework calls (macOS only) |
| `src/protocol.rs`, `src/management.rs` | socket protocol; engine management protocol |
| `src/supervisor.rs` | session lifecycle |
| `src/server.rs`, `src/main.rs` | socket server and daemon entry point |
| `launchd/` | launchd plist template (not wired into packaging) |
| `tests/support/fake_engine.rs` | test-only stand-in for the engine (`fake-engine` feature) |

## Develop

```sh
cargo test --locked          # unit tests, plus lifecycle and server tests on a fake engine
cargo clippy --locked --all-targets -- -D warnings
cargo fmt -- --check
```

The `fake-engine` binary is built only for `cargo test` (the crate lists itself
as a dev-dependency with that feature) and never by `cargo build`.

## Left for native validation (#446)

Needs a signed app on a Mac, which unit tests cannot give:

- A peer really signed with the team passes, and a peer signed by another team
  or unsigned fails, through `SystemCodeSignature` (the tests cover the token
  read, the unsigned refusal and a malformed requirement).
- `SMAppService` registration and the Login Items approval, with the plist in
  `launchd/`.
- The real OpenVPN 2.6 engine: the management dialogue (`--management ... unix
  --management-client`, hold, prompts, `SCRV1`) matches what the fake engine
  speaks; and that a later release adds no directive that runs a program.
- Interface creation, routes and DNS as root, and the engine's behaviour on
  `signal SIGTERM`.
