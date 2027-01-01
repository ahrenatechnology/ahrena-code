import { assert, describe, it } from "@effect/vitest";
import type {
  DesktopSsmCloudState,
  DesktopSsmConnectionConfig,
  DesktopSsmJob,
  DesktopSsmPortView,
  DesktopSsmReason,
} from "@t3tools/contracts";

import {
  deriveConnection,
  outputTail,
  reasonFromBytes,
  type CloudLookup,
  type DeriveInput,
} from "./SsmConnectionState.ts";
import { ssmTrayLines } from "./SsmTrayLines.ts";

// The table is the Ahrena Console's `deriveConnection` and `LOG_PATTERNS` suite, rewritten for
// this app's inputs: the process Ahrena Code owns and a probe of each forwarded local port take
// the place of the Console's reading of the remote core.
const T0 = Date.parse("2026-11-02T12:00:00.000Z");
const SINCE = "2026-11-02T09:00:00.000Z";

const config: DesktopSsmConnectionConfig = {
  kind: "ssh-over-ssm",
  id: "workstation",
  label: "Workstation",
  sessionId: "acme",
  region: "sa-east-1",
  targetId: "i-0123456789abcdef0",
  sshUser: "dev",
  forwards: [
    { localPort: 14720, remotePort: 4720 },
    { localPort: 13000, remotePort: 3000 },
  ],
};
const port = (
  localPort: number,
  probe: DesktopSsmPortView["probe"],
  holder: string | null = null,
): DesktopSsmPortView => ({
  localPort,
  remotePort: localPort - 10_000,
  label: null,
  probe,
  holder,
});
const valid: CloudLookup = {
  cloud: { sessionId: "acme", state: "valid", expiresAt: "2026-11-02T20:00:00.000Z" },
  loginPossible: true,
};
const cloudIn = (state: DesktopSsmCloudState, loginPossible = true): CloudLookup => ({
  cloud: { sessionId: "acme", state, expiresAt: null },
  loginPossible,
});
const base = (over: Partial<DeriveInput> = {}): DeriveInput => ({
  config,
  job: null,
  jobAlive: false,
  stoppedAt: null,
  failure: null,
  failureRenewed: false,
  autoRestartPending: false,
  tunnel: { alive: false, since: null, sessionId: null, end: null },
  ports: [port(14720, "outside"), port(13000, "outside")],
  cloud: valid,
  now: T0,
  memo: null,
  serverPortMove: null,
  ...over,
});
const answering = (): Partial<DeriveInput> => ({
  tunnel: { alive: true, since: SINCE, sessionId: "acme", end: null },
  ports: [port(14720, "responding"), port(13000, "responding")],
});
const running = (kind: DesktopSsmJob["kind"], step: DesktopSsmJob["step"]): DesktopSsmJob => ({
  kind,
  steps: [step],
  step,
  state: "running",
  startedAt: "2026-11-02T11:59:00.000Z",
  endedAt: null,
  stepStartedAt: "2026-11-02T11:59:00.000Z",
  stepTimeoutSeconds: 180,
});
const NONE = { start: false, stop: false, reconnect: false, loginAndStart: false };

describe("#444/AC-4 the connection state, derived", () => {
  it("#444/AC-4 up: the tunnel answers; since is the process start; the ports are the probes", () => {
    const { view } = deriveConnection(base(answering()));
    assert.equal(view.state, "up");
    assert.equal(view.since, SINCE);
    assert.deepEqual(
      view.ports.map((p) => p.localPort),
      [14720, 13000],
    );
    assert.isNull(view.lastError);
    assert.deepEqual(view.actions, {
      start: false,
      stop: true,
      reconnect: true,
      loginAndStart: false,
    });
  });

  it("#444/AC-4 down: nothing answers and no start failed; no reason when only the ports are outside", () => {
    const { view } = deriveConnection(base());
    assert.equal(view.state, "down");
    assert.isNull(view.lastError);
    assert.deepEqual(view.actions, {
      start: true,
      stop: false,
      reconnect: true,
      loginAndStart: false,
    });
  });

  it("#444/AC-4 starting and stopping while a job runs; no action is offered then", () => {
    for (const [kind, step, want] of [
      ["start", "start", "starting"],
      ["login-and-start", "login", "starting"],
      ["reconnect", "stop", "starting"],
      ["stop", "stop", "stopping"],
      ["stop", "read", "stopping"],
    ] as const) {
      const { view } = deriveConnection(base({ job: running(kind, step), jobAlive: true }));
      assert.equal(view.state, want, `${kind}/${step}`);
      assert.equal(view.since, "2026-11-02T11:59:00.000Z");
      assert.deepEqual(view.actions, NONE);
      assert.equal(view.job?.step, step);
    }
  });

  it("#444/AC-4 failing: the last start failed and nothing answers; the reason of that run", () => {
    const failure = {
      reason: "ssm-agent-offline" as DesktopSsmReason,
      at: "2026-11-02T11:58:00.000Z",
      exitCode: 255,
      session: null,
    };
    const { view } = deriveConnection(base({ failure }));
    assert.equal(view.state, "failing");
    assert.equal(view.since, failure.at);
    assert.deepEqual(view.lastError, {
      reason: "ssm-agent-offline",
      at: failure.at,
      exitCode: 255,
      holder: null,
      session: null,
    });
    assert.equal(deriveConnection(base({ failure, ...answering() })).view.state, "up");
  });

  it("#444/AC-4 stopped: after a stop the person asked for, only Start is offered and no reason shows", () => {
    const { view } = deriveConnection(
      base({
        stoppedAt: "2026-11-02T11:00:00.000Z",
        failure: { reason: "exit-code", at: "x", exitCode: 1, session: null },
      }),
    );
    assert.equal(view.state, "stopped");
    assert.equal(view.since, "2026-11-02T11:00:00.000Z");
    assert.isNull(view.lastError, "a stop is not a drop");
    assert.deepEqual(view.actions, {
      start: true,
      stop: false,
      reconnect: false,
      loginAndStart: false,
    });
  });

  it("#444/AC-4 since is kept while the state holds, and moves when it changes", () => {
    const first = deriveConnection(base({ now: T0 }));
    const second = deriveConnection(base({ now: T0 + 60_000, memo: first.memo }));
    assert.equal(second.view.since, first.view.since);
    const third = deriveConnection(
      base({
        now: T0 + 120_000,
        memo: second.memo,
        failure: {
          reason: "exit-code",
          at: "2026-11-02T12:01:30.000Z",
          exitCode: 2,
          session: null,
        },
      }),
    );
    assert.equal(third.view.since, "2026-11-02T12:01:30.000Z");
  });

  it("#444/AC-4 a tunnel with no forwards is up while its process lives", () => {
    const bare = { ...config, forwards: [] };
    const { view } = deriveConnection(
      base({
        config: bare,
        ports: [],
        tunnel: { alive: true, since: SINCE, sessionId: "acme", end: null },
      }),
    );
    assert.equal(view.state, "up");
  });
});

describe("#956/AC-1 a restart the app has scheduled after a drop", () => {
  const dropped = {
    reason: "exit-code" as DesktopSsmReason,
    at: "2026-11-02T11:58:00.000Z",
    exitCode: 1,
    session: null,
  };

  it("#956/AC-1 reads starting with no reason, so no reconnect card is raised, and can be stopped", () => {
    const { view } = deriveConnection(
      base({
        failure: dropped,
        autoRestartPending: true,
        job: { ...running("start", "read"), state: "succeeded" },
      }),
    );
    assert.equal(view.state, "starting");
    assert.isNull(view.lastError);
    assert.equal(view.since, "2026-11-02T12:00:00.000Z", "the pending restart, not the old job");
    assert.deepEqual(view.actions, {
      start: true,
      stop: true,
      reconnect: true,
      loginAndStart: false,
    });
  });

  it("#956/AC-2 reads failing with the last failure once no restart is pending", () => {
    const { view } = deriveConnection(base({ failure: dropped, autoRestartPending: false }));
    assert.equal(view.state, "failing");
    assert.equal(view.lastError?.reason, "exit-code");
  });
});

describe("#444/AC-4 the reason, in the order of the closed list", () => {
  const failure = {
    reason: "host-unknown" as DesktopSsmReason,
    at: "2026-11-02T11:58:00.000Z",
    exitCode: 255,
    session: null,
  };

  it("#444/AC-4 (1) the linked session expired wins over everything, and offers login-and-start", () => {
    const { view } = deriveConnection(
      base({
        cloud: cloudIn("expired"),
        ports: [port(14720, "busy", "node"), port(13000, "outside")],
        failure,
      }),
    );
    assert.equal(view.lastError?.reason, "sso-expired");
    assert.equal(view.cloud.state, "expired");
    assert.isTrue(view.actions.loginAndStart);
    const noLogin = deriveConnection(base({ cloud: cloudIn("expired", false) })).view;
    assert.isFalse(noLogin.actions.loginAndStart);
    assert.isFalse(deriveConnection(base({ cloud: valid })).view.actions.loginAndStart);
  });

  it("#444/AC-4 login-and-start is offered for the Console's re-login states and not for the others", () => {
    const offered = (state: DesktopSsmCloudState) =>
      deriveConnection(base({ cloud: cloudIn(state) })).view.actions.loginAndStart;
    for (const state of ["expired", "expiring", "never", "unknown"] as const) {
      assert.isTrue(offered(state), state);
    }
    for (const state of ["valid", "not-found", "unavailable"] as const) {
      assert.isFalse(offered(state), state);
    }
    assert.isFalse(
      deriveConnection(base({ cloud: cloudIn("expired"), ...answering() })).view.actions
        .loginAndStart,
      "never while it is up",
    );
  });

  it("#444/AC-4 (2) the port held by another process, with its name", () => {
    const { view } = deriveConnection(
      base({ ports: [port(14720, "busy", "node"), port(13000, "outside")], failure }),
    );
    assert.isNotNull(view.since);
    assert.deepEqual(view.lastError, {
      reason: "port-busy",
      at: view.since ?? "",
      exitCode: null,
      holder: "node",
      session: null,
    });
  });

  it("#444/AC-4 (3) the tunnel up and nothing answering on the far side", () => {
    const { view } = deriveConnection(
      base({
        tunnel: { alive: true, since: SINCE, sessionId: "acme", end: null },
        ports: [port(14720, "unanswered"), port(13000, "unanswered")],
        failure,
      }),
    );
    assert.equal(view.state, "failing");
    assert.equal(view.lastError?.reason, "core-not-answering");
    const partly = deriveConnection(
      base({
        tunnel: { alive: true, since: SINCE, sessionId: "acme", end: null },
        ports: [port(14720, "unanswered"), port(13000, "responding")],
      }),
    ).view;
    assert.equal(partly.state, "up", "one forward with nothing behind it does not drop the tunnel");
  });

  it("#445/AC-2 a tunnel whose process lives but whose ports stopped answering is down, can still be stopped, and is published as running", () => {
    const silentTunnel = { alive: true, since: SINCE, sessionId: "acme", end: null };
    const { view } = deriveConnection(
      base({ tunnel: silentTunnel, ports: [port(14720, "unanswered"), port(13000, "unanswered")] }),
    );
    assert.equal(view.state, "down");
    assert.equal(view.lastError?.reason, "core-not-answering");
    assert.deepEqual(view.tunnel, {
      sessionId: "acme",
      since: SINCE,
      ended: false,
      stopFailed: false,
    });
    assert.isTrue(view.actions.stop, "the process is alive, so stop is accepted");
    assert.isTrue(view.actions.reconnect);
    const gone = deriveConnection(base()).view;
    assert.isNull(gone.tunnel);
    assert.isFalse(gone.actions.stop, "no process, nothing to stop");
    const busy = deriveConnection(
      base({ tunnel: silentTunnel, job: running("start", "read"), jobAlive: true }),
    ).view;
    assert.isFalse(busy.actions.stop, "while a job runs only cancel applies");
  });

  it("#445/AC-2 the running tunnel's session is the one it started with, not the saved one", () => {
    const edited = { ...config, sessionId: "beta" };
    const { view } = deriveConnection(
      base({ config: edited, tunnel: { alive: true, since: SINCE, sessionId: "acme", end: null } }),
    );
    assert.equal(view.config.sessionId, "beta");
    assert.equal(view.tunnel?.sessionId, "acme");
  });

  it("#444/AC-4 (4) after a failed start, the reason found in that run's record; port-busy takes the probe's holder", () => {
    assert.deepEqual(deriveConnection(base({ failure })).view.lastError, {
      reason: "host-unknown",
      at: failure.at,
      exitCode: 255,
      holder: null,
      session: null,
    });
    const busyInLog = deriveConnection(
      base({
        failure: { ...failure, reason: "port-busy" },
        ports: [port(14720, "outside"), port(13000, "outside")],
      }),
    ).view.lastError;
    assert.equal(busyInLog?.reason, "port-busy");
  });

  it("#444/AC-4 the view carries the code of a reason and never a line of the record", () => {
    const sentinel = "sentinel-record-line-0f1e2d3c";
    const { view } = deriveConnection(
      base({ failure: { reason: "exit-code", at: "x", exitCode: 1, output: sentinel } as never }),
    );
    assert.notInclude(JSON.stringify(view), sentinel);
  });
});

describe("#444/AC-4 the patterns, only in the bytes the run wrote", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const samples: ReadonlyArray<readonly [string, DesktopSsmReason]> = [
    [
      "An error occurred (TargetNotConnected) when calling the StartSession operation",
      "ssm-agent-offline",
    ],
    ["ssh: Could not resolve hostname i-0123: nodename nor servname provided", "host-unknown"],
    ["dev@i-0123: Permission denied (publickey).", "key-refused"],
    ["bind [127.0.0.1]:14720: Address already in use", "port-busy"],
    ["Error when retrieving token from sso: Token has expired and refresh failed", "sso-expired"],
    ["Error loading SSO Token: Token for acme does not exist", "sso-expired"],
    ["something else entirely", "exit-code"],
  ];

  it("#444/AC-4 each pattern of the list maps to its reason; nothing matched is exit-code", () => {
    const earlier = "earlier run: nothing here\n";
    for (const [line, want] of samples) {
      assert.equal(reasonFromBytes(bytes(`${earlier}${line}\n`), earlier.length), want, line);
    }
  });

  it("#444/AC-4 a pattern in the EARLIER bytes is never matched", () => {
    const earlier = "An error occurred (TargetNotConnected)\nPermission denied (publickey).\n";
    const run = "ssh: Could not resolve hostname i-0123\n";
    assert.equal(reasonFromBytes(bytes(earlier + run), earlier.length), "host-unknown");
    assert.equal(
      reasonFromBytes(bytes(earlier + run), earlier.length + run.length),
      "exit-code",
      "a run that wrote nothing",
    );
  });

  it("#444/AC-4 a file rotated when the run opened it is read from 0; no offset is exit-code", () => {
    const text = bytes("Permission denied (publickey).\n");
    assert.equal(reasonFromBytes(text, 10_000), "key-refused");
    assert.equal(reasonFromBytes(text, null), "exit-code");
  });

  it("#444/AC-4 only the last part of a long run is searched", () => {
    const head = "Permission denied (publickey).\n";
    const filler = "x".repeat(64);
    assert.equal(reasonFromBytes(bytes(head + filler), 0, null, filler.length), "exit-code");
    assert.equal(reasonFromBytes(bytes(head + filler), 0), "key-refused");
  });
});

describe("#445/AC-2 one state when the session a live tunnel started with has expired", () => {
  const endedAt = "2026-11-02T07:00:00.000Z";
  const end = { sessionId: "acme", expiredAt: endedAt };
  const lives = (over: Partial<DeriveInput["tunnel"]> = {}): DeriveInput["tunnel"] => ({
    alive: true,
    since: SINCE,
    sessionId: "acme",
    end,
    ...over,
  });
  const expiredLink: CloudLookup = {
    cloud: { sessionId: "acme", state: "expired", expiresAt: endedAt },
    loginPossible: true,
  };

  it.each([
    ["silent", [port(14720, "unanswered"), port(13000, "unanswered")]],
    ["answering", [port(14720, "responding"), port(13000, "responding")]],
  ] as const)(
    "#445/AC-2 a live process with %s ports is down with the expiry, not up, and the tunnel stays published",
    (_name, ports) => {
      const { view } = deriveConnection(base({ tunnel: lives(), ports, cloud: expiredLink }));
      assert.equal(view.state, "down");
      assert.deepEqual(view.lastError, {
        reason: "sso-expired",
        at: view.since ?? "",
        exitCode: null,
        holder: null,
        session: end,
      });
      assert.deepEqual(view.tunnel, {
        sessionId: "acme",
        since: SINCE,
        ended: true,
        stopFailed: false,
      });
      assert.isTrue(view.actions.stop, "Sign out and Remove session still stop it");
      assert.isTrue(view.actions.loginAndStart);
    },
  );

  it("#445/AC-2 the expiry is the started session's: an edited session that expired does not name a valid tunnel", () => {
    const edited = { ...config, sessionId: "beta" };
    const betaExpired: CloudLookup = {
      cloud: { sessionId: "beta", state: "expired", expiresAt: endedAt },
      loginPossible: true,
    };
    const silent = [port(14720, "unanswered"), port(13000, "unanswered")];
    const validTunnel = deriveConnection(
      base({
        config: edited,
        tunnel: lives({ end: null }),
        ports: silent,
        cloud: betaExpired,
      }),
    ).view;
    assert.equal(validTunnel.lastError?.reason, "core-not-answering");
    assert.isFalse(validTunnel.tunnel?.ended);
    const dead = deriveConnection(
      base({
        config: edited,
        tunnel: lives({ end: { sessionId: "acme", expiredAt: endedAt } }),
        ports: silent,
        cloud: valid,
      }),
    ).view;
    assert.equal(dead.lastError?.reason, "sso-expired");
    assert.equal(dead.lastError?.session?.sessionId, "acme");
  });

  it("#445/AC-2 a drop the desktop made carries its session, and the expiry of a session that was renewed is no reason any more", () => {
    const drop = {
      reason: "sso-expired" as const,
      at: "2026-11-02T07:00:10.000Z",
      exitCode: null,
      session: end,
    };
    const dropped = deriveConnection(base({ failure: drop })).view;
    assert.equal(dropped.state, "failing");
    assert.notEqual(dropped.state, "stopped");
    assert.deepEqual(dropped.lastError, {
      reason: "sso-expired",
      at: drop.at,
      exitCode: null,
      holder: null,
      session: end,
    });
    const editedAway = deriveConnection(
      base({ config: { ...config, sessionId: "beta" }, failure: drop }),
    ).view;
    assert.equal(editedAway.lastError?.session?.sessionId, "acme");
    const renewed = deriveConnection(base({ failure: drop, failureRenewed: true })).view;
    assert.equal(renewed.state, "failing");
    assert.isNull(renewed.lastError);
    assert.isTrue(renewed.actions.start);
    assert.isFalse(renewed.actions.loginAndStart);
  });

  it("#445/AC-2 a reason found in a run's record names no session", () => {
    const { view } = deriveConnection(
      base({ failure: { reason: "sso-expired", at: "x", exitCode: 1, session: null } }),
    );
    assert.equal(view.lastError?.reason, "sso-expired");
    assert.isNull(view.lastError?.session);
  });

  it("#445/AC-2 a stop that did not finish in its time reads as a tunnel that still lives, never as stopped", () => {
    const timedOut = { ...running("stop", "stop"), state: "timed-out" as const };
    const { view } = deriveConnection(
      base({ ...answering(), job: timedOut, jobAlive: false, stoppedAt: null }),
    );
    assert.equal(view.state, "up");
    assert.isTrue(view.tunnel?.stopFailed);
    assert.isTrue(view.actions.stop);
    const reconnecting = deriveConnection(
      base({ ...answering(), job: { ...timedOut, kind: "reconnect" } }),
    ).view;
    assert.isTrue(reconnecting.tunnel?.stopFailed, "a reconnect stopped at its first step too");
    const startTimedOut = deriveConnection(
      base({ ...answering(), job: { ...timedOut, kind: "start", step: "start" } }),
    ).view;
    assert.isFalse(startTimedOut.tunnel?.stopFailed);
    const gone = deriveConnection(base({ job: timedOut, stoppedAt: "2026-11-02T12:00:00.000Z" }));
    assert.equal(gone.view.state, "stopped");
    assert.isNull(gone.view.tunnel);
  });

  it("#445/AC-2 a tunnel whose session ended is State 24 even when its stop did not finish, on the view and on the tray", () => {
    const timedOut = { ...running("stop", "stop"), state: "timed-out" as const };
    const ended = deriveConnection(
      base({
        ...answering(),
        tunnel: {
          alive: true,
          since: SINCE,
          sessionId: "acme",
          end: { sessionId: "acme", expiredAt: SINCE },
        },
        job: timedOut,
        jobAlive: false,
      }),
    ).view;
    assert.isTrue(ended.tunnel?.ended);
    assert.isFalse(ended.tunnel?.stopFailed);
    assert.equal(ended.lastError?.reason, "sso-expired");
    const tray = ssmTrayLines(
      { status: "idle", connections: [ended], problem: null, storeUnreadable: false },
      T0,
    ).map((line) => line.label);
    assert.isTrue(tray.some((line) => line.includes("AWS login expired")));
    assert.isFalse(tray.some((line) => line.includes("did not stop")));
  });
});

describe("#771/AC-2 the ProxyCommand's output", () => {
  const bytes = (lines: ReadonlyArray<string>) => new TextEncoder().encode(`${lines.join("\n")}\n`);
  const KEX = "kex_exchange_identification: Connection closed by remote host";

  it.each([
    "SSO expirado \u2014 abrindo o login no navegador...",
    "login SSO nao concluido",
    "SSO continua invalido",
  ])("#771/AC-4 %s is the AWS login, also when ssh then reports the closed proxy", (line) => {
    assert.equal(reasonFromBytes(bytes([line]), 0, 1), "sso-expired");
    assert.equal(
      reasonFromBytes(bytes([line, KEX, "Connection closed by UNKNOWN port 65535"]), 0, 255),
      "sso-expired",
    );
  });

  it.each([
    [KEX, 255],
    ["Connection closed by UNKNOWN port 65535", 255],
    ["/bin/sh: /home/dev/.ssh/acme-ssm-proxy.sh: No such file or directory", 255],
  ] as const)("#771/AC-2 %s is a failed ProxyCommand", (line, exitCode) => {
    assert.equal(reasonFromBytes(bytes([line]), 0, exitCode), "proxy-command-failed");
  });

  it("#771/AC-2 a line that only names a proxy is no cause without ssh's exit 255", () => {
    assert.equal(reasonFromBytes(bytes(["using the proxy"]), 0, 1), "exit-code");
  });

  it("#771/AC-2 waiting for another connection's login is not by itself a failure of the login", () => {
    const waiting = "login SSO ja em andamento em outra conexao \u2014 aguardando...";
    assert.equal(
      reasonFromBytes(bytes([waiting, "dev@host: Permission denied (publickey)."]), 0, 255),
      "key-refused",
    );
  });

  it("#771/AC-2 the tail keeps the last eight lines, each at most 200 characters", () => {
    const lines = Array.from({ length: 12 }, (_, index) => `line ${index}`);
    assert.deepEqual(outputTail(bytes(lines), 0), lines.slice(4));
    assert.deepEqual(outputTail(bytes(["word ".repeat(100)]), 0)[0]?.length, 200);
    assert.deepEqual(outputTail(bytes(["", "   "]), 0), []);
  });

  it("#771/AC-2 the tail holds no control sequence, identifier or token", () => {
    const secret = "IQoJb3JpZ2luX2VjEXAMPLEexampleEXAMPLE0123456789";
    const [line] = outputTail(
      bytes([
        "\u001b[31mfail\u001b[0m\u0007 111111111111 arn:aws:iam::111111111111:role/Admin " +
          `AKIAABCDEFGHIJKLMNOP ${secret} mi-0123456789abcdef0 dev@10.0.0.7 ` +
          "https://acme.awsapps.com/start/#/device?user_code=ABCD-EFGH ABCD-EFGH /Users/ada/.ssh/config",
      ]),
      0,
    );
    assert.equal(
      line,
      "fail <account> <arn> <access-key> <token> <target> <address> <url> <code> ~/.ssh/config",
    );
  });

  it("#771/AC-2 the tail hides an SSM session id, and redacts only the start of a very long line", () => {
    assert.deepEqual(
      outputTail(bytes(["Starting session with SessionId: ada-0123456789abcdef0"]), 0),
      ["Starting session with SessionId: <session>"],
    );
    const long = `${"a/".repeat(500_000)} 111111111111`;
    assert.equal(outputTail(bytes([long]), 0)[0]?.length, 200);
  });

  const known = { hosts: ["acme-box", "db01.acme.internal"], profiles: ["acme-prod"] };
  it.each([
    [
      "a host the desktop knows",
      "ssh: connect to db01.acme.internal from acme-box",
      "ssh: connect to <host> from <host>",
    ],
    [
      "a host only ssh's own message names",
      'Authenticated to bastion.local ([10.0.0.7]:22) using "publickey".',
      'Authenticated to <host> ([<ip>]:22) using "publickey".',
    ],
    [
      "an IPv6 address",
      "from fe80::1%en0 to 2001:db8:0:0:0:8a2e:370:7334: ::ffff:10.0.0.7 at 12:34:56",
      "from <ip> to <ip>: <ip> at 12:34:56",
    ],
    [
      "a profile in AWS's message",
      "The config profile (beta-admin) could not be found",
      "The config profile (<profile>) could not be found",
    ],
    [
      "a profile flag",
      "aws ssm start-session --profile beta-admin --region us-east-1",
      "aws ssm start-session --profile <profile> --region us-east-1",
    ],
    [
      "a profile the desktop knows",
      "no credentials for acme-prod, not for acme-production",
      "no credentials for <profile>, not for acme-production",
    ],
    [
      "an AWS private DNS name",
      "connecting to ip-10-0-1-23.ec2.internal on 22",
      "connecting to <host> on 22",
    ],
    ["a bare AWS private host name", "no route from ip-10-0-1-23", "no route from <host>"],
    [
      "the host ssh -v is connecting to",
      "debug1: Connecting to db01.corp.example [10.0.0.7] port 22.",
      "debug1: Connecting to <host> [<ip>] port 22.",
    ],
    [
      "a single-label host ssh -v is connecting to",
      "debug1: Connecting to jumpbox [10.0.0.7] port 22.",
      "debug1: Connecting to <host> [<ip>] port 22.",
    ],
    [
      "a single-label host ssh -v is authenticating to",
      "debug1: Authenticating to jumpbox:22",
      "debug1: Authenticating to <host>:22",
    ],
    [
      "the login ssh -v authenticates as",
      "debug1: Authenticating to db01.acme.internal:22 as 'jane.doe'",
      "debug1: Authenticating to <host>:22 as '<user>'",
    ],
    [
      "a dotted host name in any message",
      "tunnel via bastion.local, then 10.0.0.7.nip.io and my_db.corp.example.",
      "tunnel via <host>, then <host> and <host>.",
    ],
    [
      "the AWS profile variable",
      "+ export AWS_PROFILE=beta-admin",
      "+ export AWS_PROFILE=<profile>",
    ],
    [
      "a quoted AWS profile variable",
      '+ AWS_PROFILE="beta admin" aws sso login',
      "+ AWS_PROFILE=<profile> aws sso login",
    ],
    [
      "any environment value",
      "+ AWS_SESSION_TOKEN=abc123 AWS_REGION='us east' _HOST=db01 run",
      "+ AWS_SESSION_TOKEN=<value> AWS_REGION=<value> _HOST=<value> run",
    ],
    [
      "an IPv6 address ssh names as the host",
      "debug1: Connecting to 2001:db8::5 [2001:db8::5] port 22.",
      "debug1: Connecting to <ip> [<ip>] port 22.",
    ],
    [
      "the forward target ssh -v declares",
      "debug1: Local connections to LOCALHOST:15432 forwarded to remote address pgbox:5432",
      "debug1: Local connections to LOCALHOST:15432 forwarded to remote address <host>:5432",
    ],
    [
      "the forward target of a requested connection",
      "debug1: Connection to port 15432 forwarding to pgbox port 5432 requested.",
      "debug1: Connection to port 15432 forwarding to <host> port 5432 requested.",
    ],
    [
      "the forward target of a freed channel",
      "debug1: channel 3: free: direct-tcpip: listening port 15432 for pgbox port 5432, x",
      "debug1: channel 3: free: direct-tcpip: listening port 15432 for <host> port 5432, x",
    ],
    [
      "the target of a local forward ssh names",
      "debug1: Requesting forwarding of local forward 127.0.0.1:15432 -> pgbox:5432",
      "debug1: Requesting forwarding of local forward <ip>:15432 -> <host>:5432",
    ],
    [
      "nothing in a line without an identifier",
      "kex_exchange_identification: Connection closed by remote host",
      "kex_exchange_identification: Connection closed by remote host",
    ],
    [
      "nothing in the script's own line",
      "SSO expirado. Login SSO nao concluido (e.g. timeout).",
      "SSO expirado. Login SSO nao concluido (e.g. timeout).",
    ],
  ])("#771/AC-2 the tail hides %s", (_, line, expected) => {
    assert.deepEqual(outputTail(bytes([line]), 0, known), [expected]);
  });

  it("#771/AC-2 a failed ProxyCommand carries its tail too, the one cause a heuristic decides", () => {
    const failure = { at: "x", exitCode: 255, session: null, outputTail: ["last words"] };
    const { view } = deriveConnection(
      base({ failure: { ...failure, reason: "proxy-command-failed" } }),
    );
    assert.deepEqual(view.lastError?.outputTail, ["last words"]);
  });

  it("#771/AC-2 an unmatched failure carries its tail to the view; a named one carries none", () => {
    const failure = { at: "x", exitCode: 1, session: null, outputTail: ["last words"] };
    const unmatched = deriveConnection(base({ failure: { ...failure, reason: "exit-code" } }));
    assert.deepEqual(unmatched.view.lastError?.outputTail, ["last words"]);
    const named = deriveConnection(base({ failure: { ...failure, reason: "key-refused" } }));
    assert.notInclude(JSON.stringify(named.view), "last words");
  });

  it("#771/AC-4 a login the run's own output found expired offers login and start", () => {
    const { view } = deriveConnection(
      base({ failure: { reason: "sso-expired", at: "x", exitCode: 255, session: null } }),
    );
    assert.isTrue(view.actions.loginAndStart);
  });
});

describe("#1310 the port move, passed to the view", () => {
  it("#1306/AC-1 carries a recorded move, and none when there is none", () => {
    const moved = deriveConnection(base({ serverPortMove: { from: 3773, to: 3780 } })).view;
    assert.deepEqual(moved.serverPortMove, { from: 3773, to: 3780 });
    assert.isFalse("serverPortMove" in deriveConnection(base()).view);
  });
});
