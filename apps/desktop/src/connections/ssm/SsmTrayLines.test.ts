import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import type {
  DesktopSsmConnectionView,
  DesktopSsmMachineView,
  DesktopSsmState,
} from "@t3tools/contracts";
import { ssmTrayLines, span, short } from "./SsmTrayLines.ts";

const NOW = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-01-01T12:00:00.000Z"));
const ago = (minutes: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW - minutes * 60_000));

const clockOf = (iso: string): string =>
  DateTime.formatLocal(DateTime.makeUnsafe(iso), {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

const view = (patch: Partial<DesktopSsmConnectionView>): DesktopSsmConnectionView =>
  ({
    config: {
      id: "db",
      label: "Database",
      sessionId: "s1",
      region: "us-east-1",
      targetId: "i-0123456789abcdef0",
      kind: "port-forward",
      remotePort: 5432,
    },
    state: "down",
    since: null,
    ports: [],
    tunnel: null,
    cloud: { sessionId: "s1", state: "valid", expiresAt: null },
    lastError: null,
    actions: { start: true, stop: false, reconnect: false, loginAndStart: false },
    job: null,
    ...patch,
  }) as DesktopSsmConnectionView;

const idle = (...views: DesktopSsmConnectionView[]): DesktopSsmState => ({
  status: "idle",
  connections: views,
  problem: null,
  storeUnreadable: false,
});

const lines = (...views: DesktopSsmConnectionView[]) =>
  ssmTrayLines(idle(...views), NOW).map((line) => line.label);

it("#444/AC-4 formats spans and holder names", () => {
  assert.equal(span(30_000), "less than 1 min");
  assert.equal(span(14 * 60_000), "14 min");
  assert.equal(span((9 * 60 + 50) * 60_000), "9 h 50 min");
  assert.equal(span((2 * 1440 + 3 * 60) * 60_000), "2 d 3 h");
  assert.equal(short("x".repeat(60)).length, 41);
});

it("#444/AC-4 shows a tunnel that is up with its uptime and port count", () => {
  const port = {
    localPort: 5433,
    remotePort: 5432,
    label: null,
    probe: "responding",
    holder: null,
  };
  assert.deepEqual(
    lines(view({ state: "up", since: ago(590), ports: [port, port, port, port] as never })),
    ["Database: Tunnel up for 9 h 50 min · 4 ports"],
  );
});

it("#445/AC-2 a tunnel whose process lives but whose far side is silent reads as up with that reason, not as no connection", () => {
  const port = {
    localPort: 5433,
    remotePort: 5432,
    label: null,
    probe: "unanswered",
    holder: null,
  };
  assert.deepEqual(
    lines(
      view({
        state: "down",
        since: ago(1),
        tunnel: { sessionId: "s1", since: ago(30), ended: false, stopFailed: false },
        ports: [port] as never,
        lastError: {
          reason: "core-not-answering",
          at: ago(1),
          exitCode: null,
          holder: null,
          session: null,
        },
      }),
    ),
    ["Database: Tunnel up for 30 min · 1 port", "  Tunnel up, the far side is not answering"],
  );
});

it("#444/AC-4 names the reason beneath a tunnel that is down", () => {
  assert.deepEqual(
    lines(
      view({
        lastError: {
          reason: "sso-expired",
          at: ago(1),
          exitCode: null,
          holder: null,
          session: { sessionId: "s1", expiredAt: ago(14) },
        },
        cloud: { sessionId: "s1", state: "expired", expiresAt: ago(14) },
      }),
    ),
    ["Database: No connection", `  AWS login expired at ${clockOf(ago(14))}`],
  );
  assert.deepEqual(
    lines(
      view({
        lastError: {
          reason: "port-busy",
          at: ago(1),
          exitCode: null,
          holder: "postgres",
          session: null,
        },
      }),
    )[1],
    "  Port busy on this Mac by postgres",
  );
  assert.deepEqual(
    lines(
      view({
        lastError: { reason: "exit-code", at: ago(1), exitCode: 3, holder: null, session: null },
      }),
    )[1],
    "  Tunnel down: the command exited with code 3",
  );
});

it("#444/AC-4 shows a stopped tunnel, a job in progress and nothing when Labs is off", () => {
  assert.deepEqual(lines(view({ state: "stopped" })), ["Database: Stopped by you"]);
  const job = { kind: "login-and-start", step: "login", state: "running" } as never;
  assert.deepEqual(lines(view({ job })), ["Database: Signing in to AWS · waiting for the browser"]);
  assert.deepEqual(
    ssmTrayLines(
      { status: "disabled", connections: [], problem: null, storeUnreadable: false },
      NOW,
    ),
    [],
  );
});

it("#444/AC-4 never prints a log line or a credential", () => {
  const text = lines(
    view({
      lastError: { reason: "exit-code", at: ago(1), exitCode: 1, holder: null, session: null },
    }),
  ).join("\n");
  assert.notInclude(text, "AKIA");
});

it("#445/AC-2 a tunnel on an expired session reads as down with the expiry, the same as the card, even while its process still lives", () => {
  const expired = {
    reason: "sso-expired",
    at: ago(1),
    exitCode: null,
    holder: null,
    session: { sessionId: "s1", expiredAt: ago(5) },
  } as const;
  assert.deepEqual(
    lines(
      view({
        state: "down",
        since: ago(1),
        tunnel: { sessionId: "s1", since: ago(300), ended: true, stopFailed: false },
        lastError: expired,
      }),
    ),
    [
      `Database: No connection since ${clockOf(ago(1))}`,
      `  AWS login expired at ${clockOf(ago(5))}`,
    ],
  );
});

it.each([
  {
    title: "the cached end that has passed, for a reason from the run's record",
    expiresAt: ago(14),
    expiredAt: null,
    line: `  AWS login expired at ${clockOf(ago(14))}`,
  },
  {
    title: "the drop's time while the cached end is still ahead",
    expiresAt: ago(-60),
    expiredAt: ago(5),
    line: `  AWS login expired at ${clockOf(ago(5))}`,
  },
  {
    title: "no time when none has passed",
    expiresAt: ago(-60),
    expiredAt: ago(-30),
    line: "  AWS login expired",
  },
  {
    title: "no time when none is known",
    expiresAt: null,
    expiredAt: null,
    line: "  AWS login expired",
  },
  {
    title: "the session's cached end although the link reads valid with no time",
    state: "valid" as const,
    expiresAt: null,
    cachedEnd: ago(14),
    expiredAt: null,
    line: `  AWS login expired at ${clockOf(ago(14))}`,
  },
])(
  "#771/AC-4 an expired login says $title",
  ({ state = "expired" as const, expiresAt, cachedEnd, expiredAt, line }) => {
    const shown = view({
      lastError: {
        reason: "sso-expired",
        at: ago(1),
        exitCode: 255,
        holder: null,
        session: expiredAt === null ? null : { sessionId: "s1", expiredAt },
      },
      cloud: { sessionId: "s1", state, expiresAt },
    });
    const sessions =
      cachedEnd === undefined
        ? []
        : [
            {
              id: "s1",
              setup: { startUrl: "https://acme.awsapps.com/start", region: "us-east-1" },
              status: "valid" as const,
              expiresAt: cachedEnd,
              profiles: [],
              activeProfile: null,
              problem: null,
            },
          ];
    assert.equal(ssmTrayLines(idle(shown), NOW, sessions)[1]?.label, line);
  },
);

it("#771/AC-2 names a ProxyCommand failure on its own line, without the output lines", () => {
  assert.deepEqual(
    lines(
      view({
        lastError: {
          reason: "proxy-command-failed",
          at: ago(1),
          exitCode: 255,
          holder: null,
          session: null,
          outputTail: ["closed by <host>"],
        },
      }),
    ),
    ["Database: No connection", "  Tunnel down: the SSH ProxyCommand failed"],
  );
});

it("#445/AC-2 a stop that did not finish says so beneath a tunnel that is still up", () => {
  const port = {
    localPort: 5433,
    remotePort: 5432,
    label: null,
    probe: "responding",
    holder: null,
  };
  assert.deepEqual(
    lines(
      view({
        state: "up",
        since: ago(30),
        ports: [port] as never,
        tunnel: { sessionId: "s1", since: ago(30), ended: false, stopFailed: true },
      }),
    ),
    ["Database: Tunnel up for 30 min · 1 port", "  The tunnel did not stop in time"],
  );
});

const machineView = (patch: Partial<DesktopSsmMachineView>): DesktopSsmMachineView => ({
  id: "mj-workstation",
  label: "Workstation",
  source: "machines-json",
  port: 14720,
  state: "down",
  since: null,
  ports: [],
  cloud: null,
  lastError: null,
  actions: { start: true, stop: false, reconnect: true, loginAndStart: false },
  job: null,
  sourceUnreadable: false,
  ...patch,
});

it("#520/AC-2 lists machines after the connections with the Console's wording", () => {
  const port = {
    localPort: 14720,
    remotePort: 14720,
    label: null,
    probe: "responding",
    holder: "ssh",
  } as const;
  const state: DesktopSsmState = {
    status: "idle",
    connections: [view({})],
    machines: [
      machineView({ state: "up", since: ago(590), ports: [port] }),
      machineView({
        label: "lab",
        lastError: {
          reason: "ssm-agent-offline",
          at: ago(1),
          exitCode: 255,
          holder: null,
          session: null,
        },
      }),
    ],
    problem: null,
    storeUnreadable: false,
  };
  assert.deepEqual(
    ssmTrayLines(state, NOW).map((line) => line.label),
    [
      "Database: No connection",
      "Workstation: Tunnel up for 9 h 50 min · 1 port",
      "lab: No connection",
      "  Tunnel down: SSM agent of lab is offline",
    ],
  );
});

it("#771/AC-1 an up machine whose other forwarded port is silent gets no reason", () => {
  const port = {
    localPort: 14720,
    remotePort: 4720,
    label: null,
    probe: "responding",
    holder: null,
  } as const;
  const state: DesktopSsmState = {
    status: "idle",
    connections: [],
    machines: [
      machineView({
        state: "up",
        since: ago(5),
        ports: [port, { ...port, localPort: 18080, probe: "unanswered" }],
      }),
    ],
    problem: null,
    storeUnreadable: false,
  };
  assert.deepEqual(
    ssmTrayLines(state, NOW).map((line) => line.label),
    ["Workstation: Tunnel up for 5 min · 2 ports"],
  );
});
