# ahrena-vpn-helper

A small macOS launchd daemon that does the one thing the Ahrena Code app must
not do as root: start the bundled OpenVPN engine, which creates the VPN
interface. The app registers it with `SMAppService` (macOS 13+; one approval
in System Settings > Login Items) and talks to it over a local Unix socket.

The helper runs only a verified, root-owned copy of the engine that ships next
to it, only for the app's dedicated client binary, and only on a profile it has
vetted.

Issue #441, part of epic #439. Packaging the helper into the app and setting
the pins is #443; bundling the engine is #440; the SAML sign-in flow in the app
is #447. Windows and Linux are out of scope.

## Trust model

| Step            | What the helper does                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accept          | Reads the peer's audit token (`LOCAL_PEERTOKEN`) and asks the Security framework whether that code satisfies the requirement below. Nothing is read from the peer before every check passes. Any error, including a check that cannot run, refuses.                                                                                                                                                                                                                     |
| Hardened client | The peer's signature must carry the hardened runtime flag (`CS_RUNTIME`, 0x10000) and neither `com.apple.security.cs.disable-library-validation` nor `com.apple.security.cs.allow-dyld-environment-variables`.                                                                                                                                                                                                                                                          |
| Console user    | The peer's effective uid (from the audit token) must equal the uid of the user logged in at the console (`SCDynamicStoreCopyConsoleUser`). No console user, or root at the console, refuses.                                                                                                                                                                                                                                                                            |
| Engine          | The bundled engine (`<bundle>/Contents/Resources/vpn/openvpn`, derived from the helper's own path) belongs to whoever installed the app, so it is **never executed**. See "Engine integrity". There is no field in the protocol for a program or a path. The engine runs with a cleared environment, `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, `/` as its directory and stdin closed, and always with `--verb 3` after `--config`, so a profile cannot raise the log level. |
| Profile         | Parsed and re-serialised by `sanitizer`; see below. Written to `<work root>/s<pid>-<n>/profile.ovpn`, mode 0600, in a 0700 directory under a 0700 work root (`/var/run/technology.ahrena.code.vpn-helper`) owned by the helper's user (root). Opened with `O_NOFOLLOW`, never overwritten. `persist-key` is added.                                                                                                                                                      |
| Cleanup         | The profile is deleted when the engine reports `CONNECTED`, and again when the session ends however it ends, including a failed start. The session directory is removed with it. Leftovers from a crashed run are removed at startup.                                                                                                                                                                                                                                   |
| Secrets         | Passwords, OTPs, challenge responses and key material live in memory only. Every log line passes through `redact`: registered secrets (and their escaped and base64 forms), PEM blocks, management `username`/`password` commands and `CRV1:`/`SCRV1:` tokens are replaced. Requests are never logged, only their type.                                                                                                                                                 |

### Who may connect: the dedicated client

The helper does not trust the main Electron app. It accepts one program,
`vpn-helper-client` (code-signing identifier `technology.ahrena.code.vpn-client`,
built from `src/client_bin.rs`). The app spawns it and talks to it over
stdin/stdout with the same newline-delimited JSON as the socket. The client
checks each line parses as a request, forwards it unchanged to the one socket
compiled into it, and returns the response. It has no arguments, no
environment switches, reads no file and runs nothing.

The requirement the helper applies (`<TEAM_ID>` is the build-time team id):

```text
anchor apple generic and identifier "technology.ahrena.code.vpn-client"
and certificate 1[field.1.2.840.113635.100.6.2.6] exists
and certificate leaf[field.1.2.840.113635.100.6.1.13] exists
and certificate leaf[subject.OU] = "<TEAM_ID>"
```

The two `exists` clauses require an Apple Developer ID Application certificate
chain, so a certificate from a different Apple program with the same team id
does not pass.

**Signing the client** (part of packaging, #443): sign it with the team's
Developer ID Application identity, `--options runtime` (hardened runtime) and
**no entitlements**, with identifier `technology.ahrena.code.vpn-client`. The
helper refuses a client without the runtime flag or with either injection
entitlement above, so nothing can be loaded into the process that is allowed to
reach it.

**The main app.** Because the helper trusts only the client, the main
Electron app is no longer a caller. What the app must still guarantee is that
nothing else can make it launch the client with chosen input: the Electron
fuses `RunAsNode`, `EnableNodeOptionsEnvironmentVariable` (`NODE_OPTIONS`) and
`EnableNodeCliInspectArguments` (inspect) must stay disabled. That is tracked
separately and is not changed here.

**Stated limitation (approved trade-off for option b1).** The helper cannot
tell the app's use of the client from any other use of it. Any process running
as the console user can start `vpn-helper-client` and drive the helper exactly
as the app can: start a session on a profile, answer prompts, stop. What such a
process can do is bounded by the profile allowlist below and by the checks on
the engine; it cannot run a program, load code or choose the engine. It cannot
act as another user. Anything that needs more than that is outside this
helper's trust model.

**Pinning.** At build time `AHRENA_VPN_CLIENT_CDHASH` and
`AHRENA_VPN_ENGINE_CDHASH` (hex code directory hashes, comma- or
space-separated: one per architecture or per accepted build) narrow "signed by
the team with this identifier" to those exact builds. Packaging (#443) sets
them. Pinning does not fail open: a build that has a team id (a release
build) stops at compile time, through `build.rs`, unless both variables are
set and non-blank, and the helper also refuses to start at runtime if it finds
an empty pin list next to a team id. Only a build with no team id (development
and tests) may leave the pins unset; the team-plus-identifier check then
stands alone and the helper logs at startup that pinning is off. A value that
does not parse stops the helper.

**Connections.** The socket is open to every local user, so the helper keeps
two separate limits. At most 4 connections may be waiting to prove who they
are; a fifth gets `too_many_connections` and is closed. A refused stranger gives its place
back as soon as it is refused, so a flood holds those places only briefly and
never takes one from an authorized connection. At most 16 authorized
connections are served at once, each on its own thread, so an idle client
cannot lock out another; a 17th gets `too_many_connections`. Both answers are sent before anything the peer wrote is read.
`vpn-helper-client` retries that answer, and only that one, up to 5 tries with
a wait of 200 ms that doubles (about three seconds), then reports `too_many_connections` to
the app. The supervisor still runs one session at a time and answers `busy`
to a second `start`; the client does not retry that.

### Engine integrity

The engine in the app bundle can be replaced by the user who installed the app,
so a signature check on it alone would be checked at one time and used at
another. The helper therefore runs a copy in a directory only root can write:

- **Location:** `/Library/Application Support/technology.ahrena.code/vpn/openvpn`.
  The directory is 0755 root:wheel and the file 0755 root:wheel. It is created
  by the helper on first use.
- **Verify, then copy:** the helper checks the bundled engine's static code
  signature (`SecStaticCodeCheckValidity` with `kSecCSStrictValidate`) against
  the build-time team id and the engine's identifier (build-time default
  `technology.ahrena.code.openvpn`; the final value is decided in #440), using
  the same Developer ID requirement shape as above. It writes the copy to a
  temporary file in that directory (`O_NOFOLLOW`, create-new), then renames it
  over the installed name, so a start never sees half a file and a symlink at
  the installed name is replaced, not followed.
- **Update rule:** the copy is replaced when its code directory hash (cdhash)
  differs from the bundled engine's, or when it fails any check below. An app
  update that ships a new engine therefore updates the copy on the next start.
- **What the signature check demands.** `SecStaticCodeCheckValidity` with
  `kSecCSStrictValidate` (1<<4, which validates the code's own pages) and
  `kSecCSCheckAllArchitectures` (every slice of a universal binary), against
  the Developer ID requirement. Then the signing information must show the
  hardened runtime flag and neither `disable-library-validation` nor
  `allow-dyld-environment-variables`, the same rule applied to the client; and
  the cdhash must be one of the pinned values when the build has pins.
- **OpenSSL cannot load anything of its own.** The engine starts with
  `OPENSSL_CONF=/dev/null`, and `OPENSSL_MODULES` and `OPENSSL_ENGINES` set to
  `/Library/Application Support/technology.ahrena.code/vpn/empty`, a directory
  the helper creates (0755 root:wheel), checks like the engine's ancestors and
  requires to be empty before every start.
- **Before every start, not only at startup:** the copy must be a regular file
  owned by uid 0, not writable by group or others, with every directory above
  it owned by uid 0 and not writable by group or others (a sticky directory is
  tolerated); its signature must validate again; and its cdhash must equal the
  bundled engine's. The same applies to the `empty` directory. Only then is it executed, and only the copy is executed.
  A failed check fails the start with `engine_unavailable` and leaves nothing
  behind.

### Build-time team id

`build.rs` reads `AHRENA_VPN_HELPER_TEAM_ID`, falling back to
`AHRENA_CODE_APPLE_TEAM_ID` (the variable the desktop packaging already uses). A team
id is public and is not a secret. Without one the helper builds but refuses to
start, since it would have nobody to accept.

```sh
AHRENA_VPN_HELPER_TEAM_ID=ABCDE12345 cargo build --release --locked
```

### Profile sanitizer

`sanitizer::sanitize` is an **allowlist**. It tokenises each line the way
OpenVPN does and emits the profile again from what it parsed (comments dropped,
every argument quoted), so what the engine parses is what was checked. The
whole profile is refused on the first line that fails.

- **Names:** a directive name must match `^[a-z0-9][a-z0-9-]*$` (a leading `--`
  is accepted) and be on the list of OpenVPN 2.6 client directives in
  `ALLOWED_DIRECTIVES`. Anything else, including a directive a later release
  adds, is refused until it has been read and added. A quoted whole line such as
  `"plugin /tmp/x.dylib"` is one token with spaces in it, so it is not a name
  and is refused.
- **Programs and code:** nothing that runs a program or loads code is on the
  list (`up`, `down`, `route-up`, `tls-verify`, `auth-user-pass-verify`,
  `plugin`, `provider`, `providers`, `engine`, `iproute`, ...).
  `script-security` may be 0 or 1. `setenv` is allowed only for names matching
  `[A-Z][A-Z0-9_]*` that do not start with `DYLD_`, `LD_` or `PATH`;
  `setenv opt` and `ignore-unknown-option` are not on the list.
- **Files:** `ca`, `cert`, `key`, `dh`, `pkcs12`, `tls-auth`, `tls-crypt`,
  `tls-crypt-v2`, `crl-verify`, `extra-certs`, `secret`, `askpass`,
  `replay-persist`, `auth-user-pass`, `http-proxy-user-pass` and `port-share`
  are allowed only inline or with no file argument; a file in the auth slot of
  `http-proxy` or `socks-proxy` is refused. Bare `auth-user-pass` is allowed:
  the engine then asks through management.
- **Server mode:** `mode server`, `server`, `server-bridge`, `tls-server`,
  `client-to-client` and the other server directives are refused.
- **Logging:** `verb` above 4 is refused, and the helper forces `--verb 3`
  after `--config` regardless. `log`, `log-append`, `status` and `management*`
  are not on the list.
- **Inline blocks** are allowed only for the key-material tags (`ca`, `cert`,
  `key`, `dh`, `pkcs12`, `tls-auth`, `tls-crypt`, `tls-crypt-v2`, `crl-verify`,
  `extra-certs`, `secret`, `peer-fingerprint`, `auth-user-pass`,
  `http-proxy-user-pass`) and pass through untouched. Because OpenVPN closes a
  block at a body line that merely _starts_ with the close tag, a body line
  whose left-trimmed text starts with `</` must be exactly the matching close
  tag; `</ca>x` is refused. `<connection>` blocks are parsed like the rest.

#### AWS Client VPN (federated sign-in)

The profile AWS hands out is accepted as downloaded, including `auth-user-pass`
(no file), `auth-federate`, `auth-retry interact`, `reneg-sec 0`, `proto udp`,
port 443 and AES-256-GCM. `auth-federate` is an AWS-only directive that stock
OpenVPN rejects, so the sanitizer **removes** it from the profile the engine
reads, and records the session as federated. `status` then reports
`"federated":true`, so the app knows to run the SAML flow.

In a federated session the helper answers the engine's first credential query
with AWS's placeholder credentials, and surfaces the engine's CRV1 challenge
(whose text is the identity provider URL) as a `dynamic_challenge` prompt. AWS
writes the challenge's user field as Python's repr of base64 bytes
(`b'Ti9B'`); the helper accepts that exact wrapper, or plain base64. The app
opens the URL, runs the SAML listener and the browser flow, and answers with
the URL-encoded SAMLResponse it collected. The helper only relays it. When a
connected tunnel re-authenticates, the helper starts the same flow again: it
answers the placeholder credentials again and surfaces the new challenge.

### Updates and replacement

The engine pins are compiled into the helper, and launchd keeps the process
running across app updates. So the helper records its own executable at
startup (device, inode, size and modification time) and looks again every 5
seconds, and on every `start`. When another file is at that path:

- idle, it logs `executable replaced; exiting so launchd starts the current
  helper` and exits with success; `KeepAlive` starts the helper from the
  current bundle;
- with a session running, it waits for the session to end first, so an update
  never cuts a tunnel;
- a `start` is refused with `helper_replaced` ("the helper was updated; try
  again"). An engine that holds no tunnel (starting, waiting for a sign-in or
  reconnecting) is stopped first, since the caller wants a new session; a
  connected one is kept. The helper exits once the reply is written and the
  engine is gone.

A missing executable is not a replacement: the helper stays until a file
appears. A helper that was not replaced never exits because the engine fails
its checks. No `sudo`, reboot or re-approval is needed. A helper from a build
without this check still has to be restarted once by hand
(`sudo launchctl kickstart -k system/technology.ahrena.code.vpn-helper`) or by
a reboot.

## Socket protocol

Newline-delimited JSON on `/var/run/technology.ahrena.code.vpn-helper.sock`
(mode 0666; the signature check is the gate). One response per request. A
request line is at most 1 MiB + 4 KiB. Unknown fields are refused.

| Request                                                                                                                     | Response                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `{"type":"start","profile":"<ovpn text>"}`                                                                                  | `{"type":"ok"}` or an error                                                                |
| `{"type":"stop"}`                                                                                                           | `{"type":"ok"}`; poll `status` until `idle`                                                |
| `{"type":"status"}`                                                                                                         | `{"type":"status","state":..,"prompt":..,"failure":..,"failure_detail":..,"federated":..}` |
| `{"type":"answer","prompt":"auth"\|"private_key"\|"dynamic_challenge","username":..,"password":..,"challenge_response":..}` | `{"type":"ok"}` or an error                                                                |

`state` is `idle`, `starting`, `connecting`, `awaiting_input`, `connected`,
`stopping` or `failed` (`failure` then holds a failure code, see below). When the engine asks
for something, `state` is `awaiting_input` and `prompt` is
`{"kind":"auth"|"private_key"|"dynamic_challenge","challenge":<text or null>,"echo":<bool>}`.
Answer it with a matching `answer`:

- `auth` needs `username` and `password`; add `challenge_response` exactly when
  `challenge` is not null (the helper builds the `SCRV1:` form).
- `private_key` needs `password` only.
- `dynamic_challenge` (a CRV1 challenge, such as a federated sign-in) needs
  `challenge_response` only, up to 16 KiB. `challenge` holds the text the
  engine sent, which may contain colons. The helper answers the engine with the
  user name from the challenge and `CRV1::<state id>::<response>`. The response
  is held in memory only and redacted from logs.

Errors are `{"type":"error","code":..,"message":..}` with `code` one of
`unauthorized`, `bad_request`, `invalid_profile`, `busy`, `not_running`,
`no_prompt`, `invalid_answer`, `engine_unavailable`, `helper_replaced`, `internal`,
`too_many_connections`. A refused peer gets one `unauthorized` and is disconnected. A line that is too long or not
UTF-8 gets `bad_request` and is disconnected. Messages never repeat request
content.

A failed session reports `failure` as one of `auth_failed` (the engine
rejected the credentials), `engine_fatal` (the engine reported a fatal error),
`engine_exited` (the engine exited with an error, or before it was ready),
`management_timeout` (the engine did not open its management connection in
time) or `management_unavailable` (the helper could not use that connection).
`failure_detail` is `null` unless `failure` is set.

`status` also carries `"version"`, the `CFBundleShortVersionString` of the app
bundle the helper runs from, when its `Info.plist` names one; the field is left
out otherwise. The app re-registers a helper whose version is not its own.

### Text for the user

The helper never ships prose meant for the user. `code` and `failure` are the
stable contract, and they are the only fields a client may branch on. `message`
and `failure_detail` are English diagnostics for logs: they can change between
versions, and no screen shows them. The app (#443) maps every `code` and every
`failure` to its own pt-BR screen text, and falls back to a generic message for
a value it does not know, since both enums can grow.

The helper starts the engine with `--management <socket in the session dir>
unix --management-client --management-hold --management-query-passwords
--script-security 1` (after `--config <profile> --verb 3`), listens on that socket itself, then sends `state on` and
`hold release`. The engine goes back to the hold on every soft restart (after
the CRV1 rejection, or a dropped connection), and the helper releases it again
unless a stop was requested. A value that contains a control character is
refused, so an answer cannot add a management command.

## Layout

| File                                                                 | Concern                                                                                                                      |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `src/sanitizer.rs`                                                   | profile allowlist and re-serialisation                                                                                       |
| `src/redact.rs`, `src/log.rs`                                        | scrubbing and the log sink                                                                                                   |
| `src/workdir.rs`                                                     | private directory and profile file                                                                                           |
| `src/engine_path.rs`, `src/engine_install.rs`, `src/engine_macos.rs` | bundled engine location; verified root-owned copy and the checks before every start; the static signature check (macOS only) |
| `src/peer.rs`, `src/peer_macos.rs`, `src/security_macos.rs`          | peer policy (portable) and the Security and SystemConfiguration calls (macOS only)                                           |
| `src/client.rs`, `src/client_bin.rs`                                 | the dedicated `vpn-helper-client` forwarding loop and its binary                                                             |
| `src/protocol.rs`, `src/management.rs`                               | socket protocol; engine management protocol                                                                                  |
| `src/supervisor.rs`                                                  | session lifecycle                                                                                                            |
| `src/replacement.rs`                                                 | noticing that an update replaced the helper, and exiting when idle                                                           |
| `src/server.rs`, `src/main.rs`                                       | socket server and daemon entry point                                                                                         |
| `launchd/`                                                           | launchd plist template (not wired into packaging)                                                                            |
| `tests/support/fake_engine.rs`                                       | test-only stand-in for the engine (`fake-engine` feature)                                                                    |

## Develop

```sh
cargo test --locked          # unit tests, plus lifecycle and server tests on a fake engine
cargo clippy --locked --all-targets --all-features -- -D warnings
cargo fmt -- --check
```

The `fake-engine` binary is built only for `cargo test` (the crate lists itself
as a dev-dependency with that feature) and never by `cargo build`. CI runs the
crate on Linux (portable code, with fakes for the platform checks) and on
`macos-15`, where `peer_macos`, `engine_macos` and `security_macos` compile
and their tests run against the real frameworks.

## Left for native validation (#446)

Needs a signed app on a Mac, which unit tests cannot give:

- A real `vpn-helper-client` signed as described above passes, and a client
  signed by another team, unsigned, without the hardened runtime, or with
  either injection entitlement fails, through `SystemCodeSignature`. The tests
  cover the token read, the unsigned refusal, a malformed requirement, and the
  decision logic with a fake; the Developer ID certificate-chain clauses and
  the real entitlement and flag values need a signed binary.
- `SCDynamicStoreCopyConsoleUser` from a launchd daemon: that it returns the
  logged-in user's uid when the daemon runs as root, and the behaviour at the
  login window and with fast user switching.
- The real engine signature: `StaticCodeSignature` accepting the team's
  Developer ID signed engine (identifier and cdhash), and the copy into
  `/Library/Application Support/technology.ahrena.code/vpn/` as root,
  including replacement after an app update.
- `SMAppService` registration and the Login Items approval, with the plist in
  `launchd/`.
- The real OpenVPN 2.6 engine: the management dialogue (`--management ... unix
  --management-client`, hold, prompts, `SCRV1` and `CRV1`) matches what the
  fake engine speaks; that a later release adds no directive that runs a
  program (the allowlist refuses new names by default); and an AWS Client VPN
  federated sign-in end to end, with the app's SAML flow (#447).
- Interface creation, routes and DNS as root, and the engine's behaviour on
  `signal SIGTERM`.
