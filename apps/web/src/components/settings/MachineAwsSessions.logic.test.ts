import {
  EnvironmentId,
  type DesktopAwsSessionEntry,
  type DesktopAwsState,
  type MachineAwsLogin,
} from "@t3tools/contracts";
import type { AwsConnectorView, AwsSessionView } from "@t3tools/shared/machineAws";
import { describe, expect, it } from "vite-plus/test";

import type { MachineAwsEntry, MachineAwsSignInOutcome } from "./MachineAwsSessions";
import {
  buildMachineAwsView,
  machineAwsKey,
  type MachineAwsEnvironment,
  type MachineAwsRun,
  type MachineAwsViewInput,
} from "./MachineAwsSessions.logic";
import { formatUpcomingTimestamp } from "../../timestampFormat";

const RENDER = EnvironmentId.make("render-scenarios");
const LAB = EnvironmentId.make("lab");
const NOW_ISO = "2026-12-19T14:00:00.000Z";
const NOW = Date.parse(NOW_ISO);
const PORTAL_URI = "https://example-portal.awsapps.com/start/#/device?user_code=ABCD-EFGH";

const macEntry = (overrides: Partial<DesktopAwsSessionEntry> = {}): DesktopAwsSessionEntry => ({
  id: "acme",
  setup: { startUrl: "https://example-portal.awsapps.com/start", region: "us-east-2" },
  status: "valid",
  expiresAt: "2100-01-01T22:02:00.000Z",
  profiles: [],
  activeProfile: null,
  problem: null,
  ...overrides,
});
const macState = (overrides: Partial<DesktopAwsState> = {}): DesktopAwsState => ({
  status: "idle",
  sessions: [macEntry()],
  outOfScope: [],
  flow: null,
  problem: null,
  ...overrides,
});

const session = (overrides: Partial<AwsSessionView> = {}): AwsSessionView => ({
  name: "acme",
  kind: "sso-session",
  startUrlHost: "example-portal.awsapps.com",
  region: "us-east-2",
  loginSupported: true,
  state: "expired",
  expiresAt: "2026-12-19T09:15:00.000Z",
  checkedAt: "2026-12-19T14:00:00.000Z",
  profiles: [],
  login: {
    state: "idle",
    mode: null,
    startedAt: null,
    endedAt: null,
    timeoutSeconds: 300,
    exitCode: null,
  },
  ...overrides,
});
const connector = (overrides: Partial<AwsConnectorView> = {}): AwsConnectorView => ({
  state: "expired",
  cli: { found: true, version: 2, deviceCodeSupported: true },
  configFile: { status: "ok" },
  sessions: [session()],
  outOfScope: [],
  ...overrides,
});
const environment = (
  overrides: Partial<MachineAwsEnvironment> = {},
  ready: AwsConnectorView = connector(),
): MachineAwsEnvironment => ({
  environmentId: RENDER,
  label: "Render scenarios",
  isLocal: false,
  read: { status: "ready", connector: ready },
  ...overrides,
});

const login = (deviceCodeUri: string | null): MachineAwsLogin => ({
  state: "running",
  mode: "device-code",
  startedAt: "2026-12-19T14:00:00.000Z",
  endedAt: null,
  timeoutSeconds: 300,
  exitCode: null,
  deviceCode:
    deviceCodeUri === null
      ? null
      : {
          verificationUri: deviceCodeUri,
          userCode: "ABCD-EFGH",
          expiresAt: "2026-12-19T14:09:41.000Z",
        },
});

const build = (overrides: Partial<MachineAwsViewInput> = {}) =>
  buildMachineAwsView({
    local: macState(),
    environments: [],
    runs: new Map(),
    outcomes: new Map(),
    nowMs: NOW,
    formatTime: (iso) => `t(${iso.slice(11, 16)})`,
    ...overrides,
  });
const sessionsOf = (entries: ReadonlyArray<MachineAwsEntry>) =>
  entries.flatMap((entry) => (entry.kind === "session" ? [entry] : []));
const renderKey = () =>
  machineAwsKey({ kind: "environment", environmentId: RENDER, label: "Render scenarios" }, "acme");

describe("#1017/AC-1 the expiry a row reads", () => {
  it("#1017/AC-1 dates an expired token from another day, with its time", () => {
    const fourDaysAgo = "2026-12-15T10:42:00.000Z";
    const time = formatUpcomingTimestamp(fourDaysAgo, "24-hour", NOW);
    const [entry] = sessionsOf(
      build({
        local: null,
        environments: [
          environment({}, connector({ sessions: [session({ expiresAt: fourDaysAgo })] })),
        ],
        formatTime: (iso) => formatUpcomingTimestamp(iso, "24-hour", NOW),
      }).entries,
    );
    expect(entry?.state).toBe("expired");
    expect(entry?.time?.phrase).toBe("expired");
    expect(entry?.time?.atTime).toBe(time);
    expect(time).toMatch(/\d.*\d{2}:\d{2}/);
    expect(time).not.toBe(formatUpcomingTimestamp(NOW_ISO, "24-hour", NOW));
  });

  it("#1017/AC-1 reads an environment's refreshable token near its end as valid", () => {
    const soon = "2026-12-19T14:05:00.000Z";
    const near = (refreshable: boolean) =>
      sessionsOf(
        build({
          local: null,
          environments: [
            environment(
              {},
              connector({ sessions: [session({ state: "valid", expiresAt: soon, refreshable })] }),
            ),
          ],
        }).entries,
      )[0]?.state;
    expect(near(true)).toBe("valid");
    expect(near(false)).toBe("expiring");
  });
});

describe("buildMachineAwsView rows", () => {
  it("lists the Mac first, then each environment, with the account and role each machine reports", () => {
    const withAccount = session({
      profiles: [
        { name: "acme-admin", region: "us-east-2", accountId: "123456789012", roleName: "Admin" },
        { name: "acme-bare", region: "us-east-2" },
      ] as AwsSessionView["profiles"],
    });
    const view = build({
      local: macState({
        sessions: [
          macEntry({ activeProfile: { accountId: "111122223333", roleName: "ReadOnly" } }),
        ],
      }),
      environments: [
        environment({}, connector({ sessions: [withAccount] })),
        environment({ environmentId: LAB, label: "Lab" }, connector({ sessions: [session()] })),
      ],
    });

    const rows = sessionsOf(view.entries);
    expect(rows.map((entry) => [entry.row.machine.label, entry.row.name])).toEqual([
      [null, "acme"],
      ["Render scenarios", "acme"],
      ["Lab", "acme"],
    ]);
    expect(rows.map((entry) => entry.profiles)).toEqual([
      [{ accountId: "111122223333", roleName: "ReadOnly" }],
      // A profile without both fields stays in the list; the cell skips it.
      [
        { accountId: "123456789012", roleName: "Admin" },
        { accountId: undefined, roleName: undefined },
      ],
      [],
    ]);
    expect(rows.map((entry) => entry.time?.atTime)).toEqual(["t(22:02)", "t(09:15)", "t(09:15)"]);
  });

  it("leaves out the environment the desktop hosts and a session the machine reports no expiry for", () => {
    const view = build({
      local: macState({ sessions: [macEntry({ status: "signed-out", expiresAt: null })] }),
      environments: [environment({ isLocal: true })],
    });

    expect(view.entries).toHaveLength(1);
    expect(sessionsOf(view.entries)[0]?.time).toBeNull();
  });

  it("draws no Mac rows without a desktop", () => {
    const view = build({ local: null, environments: [environment()] });

    expect(view.entries.map((entry) => entry.kind)).toEqual(["session"]);
  });
});

describe("buildMachineAwsView machine bands", () => {
  it("gives each machine that is not a list its own band and keeps the others' rows", () => {
    const view = build({
      environments: [
        environment({ environmentId: LAB, label: "Lab", read: { status: "loading" } }),
        environment({ read: { status: "unreadable" } }),
        environment(
          { environmentId: EnvironmentId.make("bare"), label: "Bare" },
          connector({
            state: "missing-cli",
            cli: { found: false, version: null, deviceCodeSupported: false },
            sessions: [],
          }),
        ),
        environment(
          { environmentId: EnvironmentId.make("empty"), label: "Empty" },
          connector({ state: "not-configured", sessions: [] }),
        ),
      ],
    });

    expect(
      view.entries.map((entry) =>
        entry.kind === "session"
          ? "session"
          : entry.kind === "no-sessions"
            ? `${entry.kind}:${entry.reason}:${entry.machine.label}`
            : `${entry.kind}:${entry.machine.label}`,
      ),
    ).toEqual([
      "session",
      "loading:Lab",
      "unreadable:Render scenarios",
      "no-sessions:missing-cli:Bare",
      "no-sessions:not-configured:Empty",
    ]);
  });

  it("reads the Mac's missing CLI from the desktop's problem when it has no sessions", () => {
    const view = build({ local: macState({ sessions: [], problem: "cli-missing" }) });

    expect(view.entries).toMatchObject([
      { kind: "no-sessions", reason: "missing-cli", machine: { kind: "local" } },
    ]);
  });

  it("lists the profiles outside IAM Identity Center per machine, only for machines that have some", () => {
    const view = build({
      local: macState({ outOfScope: ["default"] }),
      environments: [
        environment({}, connector({ outOfScope: [{ name: "legacy", reason: "no-sso" }] })),
        environment({ environmentId: LAB, label: "Lab" }),
      ],
    });

    expect(view.outOfScope.map((group) => [group.machine.label, group.names])).toEqual([
      [null, ["default"]],
      ["Render scenarios", ["legacy"]],
    ]);
  });
});

describe("buildMachineAwsView sign-in", () => {
  const withRun = (run: MachineAwsRun) =>
    sessionsOf(
      build({ environments: [environment()], runs: new Map([[renderKey(), run]]) }).entries,
    )[1];

  it("draws a started sign-in as waiting for the code until an accepted code arrives", () => {
    const waiting = withRun({ login: null });
    expect(waiting?.row).toMatchObject({
      signingIn: true,
      signInAvailable: false,
      deviceCode: null,
    });

    const withCode = withRun({ login: login(PORTAL_URI) });
    expect(withCode?.row.deviceCode?.userCode).toBe("ABCD-EFGH");
    expect(withCode?.row.deviceCode?.verificationUri).toBe(PORTAL_URI);
    // The code is valid until 14:09:41 and it is 14:00:00.
    expect(withCode?.codeRemaining).toBe("9:41");
  });

  it("never draws a link that is not an AWS https link, and counts an unreadable expiry as run out", () => {
    expect(
      withRun({ login: login("http://example-portal.awsapps.com/device") })?.row,
    ).toMatchObject({
      signingIn: true,
      deviceCode: null,
    });
    expect(withRun({ login: login("https://evil.example.com/device") })?.row.deviceCode).toBeNull();

    const brokenExpiry: MachineAwsLogin = {
      ...login(PORTAL_URI),
      deviceCode: { verificationUri: PORTAL_URI, userCode: "ABCD-EFGH", expiresAt: "not a time" },
    };
    expect(withRun({ login: brokenExpiry })?.codeRemaining).toBe("0:00");
  });

  it("judges the code of a sign-in the machine reports running as well, drawing only an AWS https link", () => {
    const running = environment(
      {},
      connector({
        sessions: [
          session({ login: { ...session().login, state: "running", mode: "device-code" } }),
        ],
      }),
    );
    const rowWith = (run: MachineAwsRun) =>
      sessionsOf(
        build({ environments: [running], runs: new Map([[renderKey(), run]]) }).entries,
      )[1];

    expect(rowWith({ login: login(PORTAL_URI) })?.row.deviceCode?.verificationUri).toBe(PORTAL_URI);
    expect(
      rowWith({ login: login("http://example-portal.awsapps.com/device") })?.row,
    ).toMatchObject({
      signingIn: true,
      deviceCode: null,
    });
    expect(rowWith({ login: login("https://evil.example.com/device") })?.row.deviceCode).toBeNull();
  });

  it("shows an outcome only on a row that is not signing in, and reads the Mac's from the desktop's problem", () => {
    const outcomes = new Map<string, MachineAwsSignInOutcome>([[renderKey(), "timed-out"]]);
    const settled = sessionsOf(build({ environments: [environment()], outcomes }).entries);
    expect(settled[1]?.outcome).toBe("timed-out");

    const running = sessionsOf(
      build({
        environments: [environment()],
        outcomes,
        runs: new Map([[renderKey(), { login: null }]]),
      }).entries,
    );
    expect(running[1]?.outcome).toBeNull();

    const problems = (["failed", "unreachable", "expired", "cancelled", "busy"] as const).map(
      (problem) =>
        sessionsOf(
          build({
            local: macState({ sessions: [macEntry({ status: "expired", problem })] }),
          }).entries,
        )[0]?.outcome,
    );
    expect(problems).toEqual(["failed", "failed", "timed-out", null, null]);
  });
});

describe("#810/AC-1 the word and time of a row", () => {
  const PAST = "2026-12-19T09:15:00.000Z";
  const rows = (input: Partial<MachineAwsViewInput>) =>
    sessionsOf(build(input).entries).map(({ state, time }) => ({ state, time: time?.phrase }));

  it("T3 reads a valid session whose time has passed as expired, on any machine", () => {
    expect(
      rows({
        local: macState({ sessions: [macEntry({ expiresAt: PAST })] }),
        environments: [
          environment({}, connector({ sessions: [session({ state: "valid", expiresAt: PAST })] })),
        ],
      }),
    ).toEqual([
      { state: "expired", time: "expired" },
      { state: "expired", time: "expired" },
    ]);
  });

  it("T12 reads this Mac's row as the card does after a run said the login expired", () => {
    expect(
      rows({
        local: macState(),
        environments: [],
        loginFailures: new Map([["acme", NOW - 1_000]]),
      }),
    ).toEqual([{ state: "expired", time: "last-known" }]);
  });
});

describe("buildMachineAwsView retry", () => {
  const bandOf = (view: ReturnType<typeof build>) =>
    view.entries.find((entry) => entry.kind !== "session");

  it("keeps a machine being read again after a retry drawn as unreadable, retrying (#932/AC-2)", () => {
    const view = build({
      local: null,
      environments: [environment({ read: { status: "loading" } })],
      retrying: new Set([RENDER]),
    });
    expect(bandOf(view)).toMatchObject({ kind: "unreadable", retrying: true });
  });

  it("gives a failed retry the time of the attempt and its reason (#932/AC-2)", () => {
    const view = build({
      local: null,
      environments: [environment({ read: { status: "unreadable" }, connected: false })],
      lastAttempts: new Map([[RENDER, NOW]]),
    });
    expect(bandOf(view)).toMatchObject({
      kind: "unreadable",
      retrying: false,
      lastAttempt: { atTime: "t(14:00)", reason: "not-connected" },
    });
  });
});

describe("buildMachineAwsView sign in to all", () => {
  it("offers it once per session to sign in again on several machines, in place of each sign in again (#932/AC-4)", () => {
    const view = build({
      local: macState({ sessions: [macEntry({ status: "expired" })] }),
      environments: [
        environment(),
        environment({ environmentId: LAB, label: "Lab" }),
        environment(
          { environmentId: EnvironmentId.make("solo"), label: "Solo" },
          connector({ sessions: [session({ name: "other" })] }),
        ),
      ],
    });
    expect(sessionsOf(view.entries).map((entry) => [entry.row.name, entry.signInAll])).toEqual([
      ["acme", "offer"],
      ["acme", "covered"],
      ["acme", "covered"],
      ["other", null],
    ]);
  });
});
