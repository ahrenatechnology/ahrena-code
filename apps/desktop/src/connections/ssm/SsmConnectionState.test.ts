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
  LOG_PATTERNS,
  reasonFromBytes,
  type CloudLookup,
  type DeriveInput,
} from "./SsmConnectionState.ts";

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
  tunnel: { alive: false, since: null, sessionId: null },
  ports: [port(14720, "outside"), port(13000, "outside")],
  cloud: valid,
  now: T0,
  memo: null,
  ...over,
});
const answering = (): Partial<DeriveInput> => ({
  tunnel: { alive: true, since: SINCE, sessionId: "acme" },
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
    };
    const { view } = deriveConnection(base({ failure }));
    assert.equal(view.state, "failing");
    assert.equal(view.since, failure.at);
    assert.deepEqual(view.lastError, {
      reason: "ssm-agent-offline",
      at: failure.at,
      exitCode: 255,
      holder: null,
    });
    assert.equal(deriveConnection(base({ failure, ...answering() })).view.state, "up");
  });

  it("#444/AC-4 stopped: after a stop the person asked for, only Start is offered and no reason shows", () => {
    const { view } = deriveConnection(
      base({
        stoppedAt: "2026-11-02T11:00:00.000Z",
        failure: { reason: "exit-code", at: "x", exitCode: 1 },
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
        failure: { reason: "exit-code", at: "2026-11-02T12:01:30.000Z", exitCode: 2 },
      }),
    );
    assert.equal(third.view.since, "2026-11-02T12:01:30.000Z");
  });

  it("#444/AC-4 a tunnel with no forwards is up while its process lives", () => {
    const bare = { ...config, forwards: [] };
    const { view } = deriveConnection(
      base({ config: bare, ports: [], tunnel: { alive: true, since: SINCE, sessionId: "acme" } }),
    );
    assert.equal(view.state, "up");
  });
});

describe("#444/AC-4 the reason, in the order of the closed list", () => {
  const failure = {
    reason: "host-unknown" as DesktopSsmReason,
    at: "2026-11-02T11:58:00.000Z",
    exitCode: 255,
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
    });
  });

  it("#444/AC-4 (3) the tunnel up and nothing answering on the far side", () => {
    const { view } = deriveConnection(
      base({
        tunnel: { alive: true, since: SINCE, sessionId: "acme" },
        ports: [port(14720, "unanswered"), port(13000, "unanswered")],
        failure,
      }),
    );
    assert.equal(view.state, "failing");
    assert.equal(view.lastError?.reason, "core-not-answering");
    const partly = deriveConnection(
      base({
        tunnel: { alive: true, since: SINCE, sessionId: "acme" },
        ports: [port(14720, "unanswered"), port(13000, "responding")],
      }),
    ).view;
    assert.equal(partly.state, "up", "one forward with nothing behind it does not drop the tunnel");
  });

  it("#445/AC-2 a tunnel whose process lives but whose ports stopped answering is down, can still be stopped, and is published as running", () => {
    const silentTunnel = { alive: true, since: SINCE, sessionId: "acme" };
    const { view } = deriveConnection(
      base({ tunnel: silentTunnel, ports: [port(14720, "unanswered"), port(13000, "unanswered")] }),
    );
    assert.equal(view.state, "down");
    assert.equal(view.lastError?.reason, "core-not-answering");
    assert.deepEqual(view.tunnel, { sessionId: "acme", since: SINCE });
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
      base({ config: edited, tunnel: { alive: true, since: SINCE, sessionId: "acme" } }),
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
    assert.equal(LOG_PATTERNS.length, 5);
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
    assert.equal(reasonFromBytes(bytes(head + filler), 0, filler.length), "exit-code");
    assert.equal(reasonFromBytes(bytes(head + filler), 0), "key-refused");
  });
});
