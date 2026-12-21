import type {
  DesktopAwsSessionEntry,
  DesktopAwsState,
  DesktopSsmConnectionConfig,
  DesktopSsmConnectionView,
  DesktopSsmMachineView,
  DesktopSsmSshConfigImport,
  DesktopSsmState,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  configFromDraft,
  idFromName,
  importPanelFrom,
  mapSsmState,
  openTunnelIds,
  stopActionsOf,
  withOpenTunnels,
  type SsmViewContext,
} from "./SsmConnections.logic";
import type { AwsSectionView, SsmConnectionDraft, SsmImportHost } from "./connectionsView";

const NOW = Date.parse("2026-12-19T14:04:00.000Z");
const ago = (seconds: number): string => new Date(NOW - seconds * 1000).toISOString();
const inSeconds = (seconds: number): string => new Date(NOW + seconds * 1000).toISOString();

const awsEntry = (overrides: Partial<DesktopAwsSessionEntry> = {}): DesktopAwsSessionEntry => ({
  id: "acme",
  setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
  status: "valid",
  expiresAt: inSeconds(3600),
  profiles: [],
  activeProfile: null,
  problem: null,
  ...overrides,
});

const awsState = (...sessions: DesktopAwsSessionEntry[]): DesktopAwsState => ({
  status: "idle",
  sessions,
  importable: [],
  flow: null,
  problem: null,
});

const awsView = (names: readonly string[] = ["acme"]): AwsSectionView => ({
  sessions: names.map((name) => ({
    name,
    startUrl: "https://acme.awsapps.com/start",
    region: "sa-east-1",
    state: { kind: "no-session" },
    account: null,
    openTunnels: 0,
  })),
  regions: ["sa-east-1"],
  importable: [],
});

const context = (overrides: Partial<SsmViewContext> = {}): SsmViewContext => ({
  nowMs: NOW,
  formatTime: (iso) => iso.slice(11, 16),
  aws: awsState(awsEntry()),
  awsView: awsView(),
  proxyLines: {},
  importPanel: { status: "no-file" },
  readFailed: false,
  canSearchMachines: true,
  ...overrides,
});

const sshConfig: DesktopSsmConnectionConfig = {
  kind: "ssh-over-ssm",
  id: "workstation",
  label: "Workstation",
  sessionId: "acme",
  region: "sa-east-1",
  targetId: "i-0a1b2c3d4e5f67890",
  sshUser: "ubuntu",
  identityFile: "/home/me/.ssh/id_ed25519",
  forwards: [
    { localPort: 14720, remotePort: 4720, label: "Ahrena Code" },
    { localPort: 13000, remotePort: 3000 },
  ],
};

const connection = (
  overrides: Partial<DesktopSsmConnectionView> = {},
): DesktopSsmConnectionView => ({
  config: sshConfig,
  state: "up",
  since: ago(9 * 3600 + 50 * 60),
  ports: [
    { localPort: 14720, remotePort: 4720, label: "Ahrena Code", probe: "responding", holder: null },
    { localPort: 13000, remotePort: 3000, label: null, probe: "unanswered", holder: null },
  ],
  cloud: { sessionId: "acme", state: "valid", expiresAt: inSeconds(3600) },
  lastError: null,
  actions: { start: false, stop: true, reconnect: true, loginAndStart: false },
  job: null,
  tunnel:
    (overrides.state ?? "up") === "up"
      ? {
          sessionId: (overrides.config ?? sshConfig).sessionId,
          since: ago(9 * 3600 + 50 * 60),
          ended: false,
          stopFailed: false,
        }
      : null,
  ...overrides,
});

const state = (...connections: DesktopSsmConnectionView[]): DesktopSsmState => ({
  status: "idle",
  connections,
  problem: null,
  storeUnreadable: false,
});

const first = (input: DesktopSsmState, ctx = context()) => {
  const view = mapSsmState(input, ctx);
  const [one] = view?.connections ?? [];
  if (one === undefined) throw new Error("expected one mapped connection");
  return one;
};

describe("#445/AC-2 the section view", () => {
  it("is null while the desktop's SSM module is disabled and empty before the first answer", () => {
    expect(
      mapSsmState(
        { status: "disabled", connections: [], problem: null, storeUnreadable: false },
        context(),
      ),
    ).toBeNull();
    expect(mapSsmState(null, context())?.connections).toEqual([]);
  });

  it("maps an up tunnel with the ports it reads and how long it has been up", () => {
    const view = first(state(connection()));
    expect(view).toMatchObject({
      id: "workstation",
      name: "Workstation",
      kind: "ssh-over-ssm",
      state: "up",
      upSpan: "9 h 50 min",
      machine: "i-0a1b2c3d4e5f67890",
      region: "sa-east-1",
      user: "ubuntu",
      identityFile: "/home/me/.ssh/id_ed25519",
      portsRead: { responding: 1, total: 2 },
      reason: null,
      job: null,
    });
    expect(view.ports.map((port) => port.state)).toEqual(["responding", "nothing-listening"]);
    expect(view.ports[0]).toMatchObject({
      localPort: 14720,
      remotePort: 4720,
      label: "Ahrena Code",
    });
  });

  it("draws a tunnel whose process lives as running, with how long, even though its ports stopped answering", () => {
    const silent = first(
      state(
        connection({
          state: "down",
          since: ago(30),
          tunnel: { sessionId: "acme", since: ago(600), ended: false, stopFailed: false },
          lastError: {
            reason: "core-not-answering",
            at: ago(30),
            exitCode: null,
            holder: null,
            session: null,
          },
          ports: [
            { localPort: 14720, remotePort: 4720, label: null, probe: "unanswered", holder: null },
          ],
        }),
      ),
    );
    expect(silent).toMatchObject({
      state: "down",
      tunnelRunning: true,
      upSpan: "10 min",
      reason: { kind: "core-not-answering" },
    });
    const gone = first(state(connection({ state: "down", since: ago(30) })));
    expect(gone).toMatchObject({ tunnelRunning: false, upSpan: null });
  });

  it("carries the saved forwards and port apart from the ports the running tunnel started with", () => {
    const started = first(
      state(
        connection({
          ports: [
            { localPort: 14000, remotePort: 4000, label: "Old", probe: "responding", holder: null },
          ],
        }),
      ),
    );
    expect(started.ports.map((port) => port.localPort)).toEqual([14000]);
    expect(started.saved).toEqual({
      forwards: [
        { localPort: 14720, remotePort: 4720, label: "Ahrena Code" },
        { localPort: 13000, remotePort: 3000, label: null },
      ],
      remotePort: null,
    });
    const forward = first(
      state(
        connection({
          config: { ...sshConfig, kind: "port-forward", remotePort: 8080 } as never,
          state: "down",
        }),
      ),
    );
    expect(forward.saved).toEqual({ forwards: [], remotePort: 8080 });
  });

  it("keeps a forwarded port's Mac side null until the tunnel is up and reads no ports", () => {
    const view = first(
      state(
        connection({
          config: { ...sshConfig, kind: "port-forward", remotePort: 8080 } as never,
          state: "down",
          ports: [
            { localPort: null, remotePort: 8080, label: null, probe: "outside", holder: null },
          ],
        }),
      ),
    );
    expect(view.ports[0]?.localPort).toBeNull();
    expect(view.ports[0]?.state).toBe("outside-tunnel");
    expect(view.portsRead).toBeNull();
  });

  it("maps the session cell from the link, with the expiry time of an expired session from the AWS state", () => {
    const expired = first(
      state(
        connection({
          state: "down",
          cloud: { sessionId: "acme", state: "expired", expiresAt: null },
        }),
      ),
      context({ aws: awsState(awsEntry({ status: "expired", expiresAt: ago(7 * 60) })) }),
    );
    expect(expired.session).toEqual({
      state: "expired",
      name: "acme",
      expired: { atTime: "13:57", span: "7 min" },
    });
    const unknownExpiry = first(
      state(connection({ cloud: { sessionId: "acme", state: "expired", expiresAt: null } })),
      context({ aws: awsState(awsEntry({ status: "expired", expiresAt: null })) }),
    );
    expect(unknownExpiry.session).toEqual({ state: "expired", name: "acme", expired: null });
    const expiring = first(
      state(
        connection({ cloud: { sessionId: "acme", state: "expiring", expiresAt: inSeconds(240) } }),
      ),
    );
    expect(expiring.session).toEqual({ state: "expiring", name: "acme", span: "4 min" });
    const valid = first(state(connection()));
    expect(valid.session).toEqual({ state: "valid", name: "acme", expiresAtTime: "15:04" });
    for (const [link, cell] of [
      ["never", "none"],
      ["unknown", "none"],
      ["unavailable", "error"],
      ["not-found", "removed"],
    ] as const) {
      const mapped = first(
        state(connection({ cloud: { sessionId: "acme", state: link, expiresAt: null } })),
      );
      expect(mapped.session.state).toBe(cell);
    }
  });

  it("narrows the actions: start is not drawn when the session needs a sign-in, and a missing session offers none", () => {
    const needsLogin = first(
      state(
        connection({
          state: "down",
          cloud: { sessionId: "acme", state: "expired", expiresAt: null },
          actions: { start: true, stop: false, reconnect: true, loginAndStart: true },
        }),
      ),
    );
    expect(needsLogin.actions).toEqual({
      start: false,
      stop: false,
      reconnect: true,
      loginAndStart: true,
    });
    const missing = first(
      state(
        connection({
          state: "down",
          cloud: { sessionId: "acme", state: "not-found", expiresAt: null },
          actions: { start: true, stop: false, reconnect: true, loginAndStart: false },
        }),
      ),
    );
    expect(missing.actions).toEqual({
      start: false,
      stop: false,
      reconnect: false,
      loginAndStart: false,
    });
  });

  it("draws the running job with its elapsed time, and no limit when the desktop sets none", () => {
    const view = first(
      state(
        connection({
          state: "starting",
          job: {
            kind: "login-and-start",
            steps: ["login", "start", "read"],
            step: "login",
            state: "running",
            startedAt: ago(75),
            endedAt: null,
            stepStartedAt: ago(75),
            stepTimeoutSeconds: 120,
          },
        }),
      ),
    );
    expect(view.job).toEqual({ step: "login", elapsed: "1:15", limit: "2:00", thenStart: true });
    const noLimit = first(
      state(
        connection({
          state: "starting",
          job: {
            kind: "start",
            steps: ["start", "read"],
            step: "start",
            state: "running",
            startedAt: ago(5),
            endedAt: null,
            stepStartedAt: ago(5),
            stepTimeoutSeconds: null,
          },
        }),
      ),
    );
    expect(noLimit.job).toEqual({ step: "start", elapsed: "0:05", limit: null, thenStart: false });
  });

  it("shows the sign-in inside the card while its login step runs", () => {
    const view = first(
      state(
        connection({
          state: "starting",
          job: {
            kind: "login-and-start",
            steps: ["login", "start", "read"],
            step: "login",
            state: "running",
            startedAt: ago(3),
            endedAt: null,
            stepStartedAt: ago(3),
            stepTimeoutSeconds: 120,
          },
        }),
      ),
    );
    expect(view.signIn).toEqual({ sessionName: "acme", state: { kind: "no-session" } });
  });

  it("raises the sign-in-not-finished alert only for a login that ended without finishing and still needs it", () => {
    const ended = (jobState: "failed" | "timed-out" | "canceled" | "succeeded") =>
      connection({
        state: "down",
        cloud: { sessionId: "acme", state: "expired", expiresAt: null },
        job: {
          kind: "login-and-start",
          steps: ["login", "start", "read"],
          step: "login",
          state: jobState,
          startedAt: ago(100),
          endedAt: ago(10),
          stepStartedAt: ago(100),
          stepTimeoutSeconds: 120,
        },
      });
    for (const jobState of ["failed", "timed-out", "canceled"] as const) {
      expect(first(state(ended(jobState))).signInNotFinished).toBe(true);
    }
    expect(first(state(ended("succeeded"))).signInNotFinished).toBe(false);
    const signedInSince = connection({
      ...ended("failed"),
      cloud: { sessionId: "acme", state: "valid", expiresAt: inSeconds(3600) },
    });
    expect(first(state(signedInSince)).signInNotFinished).toBe(false);
    const startFailed = connection({
      ...ended("failed"),
      job: { ...ended("failed").job!, kind: "start", step: "start" },
    });
    expect(first(state(startFailed)).signInNotFinished).toBe(false);
  });

  it("picks the reason from the desktop's record, and never carries a line of output", () => {
    const failing = (reason: DesktopSsmConnectionView["lastError"]) =>
      first(state(connection({ state: "failing", lastError: reason })));
    const at = ago(120);
    expect(
      failing({ reason: "ssm-agent-offline", at, exitCode: null, holder: null, session: null })
        .reason,
    ).toEqual({
      kind: "agent-offline",
    });
    expect(
      failing({ reason: "host-unknown", at, exitCode: null, holder: null, session: null }).reason,
    ).toEqual({
      kind: "host-unknown",
    });
    expect(
      failing({ reason: "key-refused", at, exitCode: null, holder: null, session: null }).reason,
    ).toEqual({
      kind: "key-refused",
    });
    expect(
      failing({ reason: "core-not-answering", at, exitCode: null, holder: null, session: null })
        .reason,
    ).toEqual({
      kind: "core-not-answering",
    });
    expect(
      failing({ reason: "exit-code", at, exitCode: 255, holder: null, session: null }).reason,
    ).toEqual({
      kind: "exit-code",
      code: 255,
    });
    expect(
      failing({ reason: "sso-expired", at, exitCode: null, holder: null, session: null }).reason,
    ).toEqual({
      kind: "sso-expired",
      times: null,
      fromRecord: true,
    });
  });

  it("names the process of a busy port only when the desktop knows both the port and the holder", () => {
    const at = ago(60);
    const busyPorts = [
      { localPort: 14720, remotePort: 4720, label: null, probe: "busy", holder: "node" },
    ] as const;
    const named = first(
      state(
        connection({
          state: "down",
          ports: [...busyPorts],
          lastError: { reason: "port-busy", at, exitCode: null, holder: "node", session: null },
        }),
      ),
    );
    expect(named.reason).toEqual({ kind: "port-busy", port: 14720, process: "node" });
    const unnamed = first(
      state(
        connection({
          state: "failing",
          ports: [{ ...busyPorts[0], holder: null }],
          lastError: { reason: "port-busy", at, exitCode: null, holder: null, session: null },
        }),
      ),
    );
    expect(unnamed.reason).toEqual({ kind: "port-busy-record" });
    const fromRecord = first(
      state(
        connection({
          state: "failing",
          ports: [{ ...busyPorts[0], probe: "outside", holder: null }],
          lastError: { reason: "port-busy", at, exitCode: null, holder: null, session: null },
        }),
      ),
    );
    expect(fromRecord.reason).toEqual({ kind: "port-busy-record" });
  });

  it("derives an expired-session reason with the times when the session itself is expired", () => {
    const view = first(
      state(
        connection({
          state: "down",
          since: ago(180),
          cloud: { sessionId: "acme", state: "expired", expiresAt: null },
          lastError: {
            reason: "sso-expired",
            at: ago(180),
            exitCode: null,
            holder: null,
            session: null,
          },
        }),
      ),
      context({ aws: awsState(awsEntry({ status: "expired", expiresAt: ago(7 * 60) })) }),
    );
    expect(view.reason).toEqual({
      kind: "sso-expired",
      times: {
        session: "acme",
        expiredAtTime: "13:57",
        expiredSpan: "7 min",
        droppedAtTime: "14:01",
      },
      fromRecord: false,
    });
  });

  it("carries the proxy command line of the connection, and the saved identity file", () => {
    const view = first(
      state(connection()),
      context({ proxyLines: { workstation: "ProxyCommand x" } }),
    );
    expect(view.proxyCommandLine).toBe("ProxyCommand x");
    expect(first(state(connection())).proxyCommandLine).toBeNull();
  });

  it("lets a machine search start only for a session signed in and not past its expiry by the clock", () => {
    const live = (entry: DesktopAwsSessionEntry) =>
      mapSsmState(state(), context({ aws: awsState(entry) }))?.awsSessions[0]?.live;
    expect(live(awsEntry())).toBe(true);
    expect(live(awsEntry({ status: "signed-out", expiresAt: null }))).toBe(false);
    expect(live(awsEntry({ status: "expired" }))).toBe(false);
    // The desktop may not have noticed the expiry yet: the clock decides here too.
    expect(live(awsEntry({ expiresAt: ago(1) }))).toBe(false);
    expect(live(awsEntry({ expiresAt: null }))).toBe(false);
  });

  it("passes on whether the desktop can search machines", () => {
    expect(mapSsmState(state(), context())?.canSearchMachines).toBe(true);
    expect(mapSsmState(state(), context({ canSearchMachines: false }))?.canSearchMachines).toBe(
      false,
    );
  });

  it("lists the AWS sessions to choose from, flags the expired one, and marks an unreadable list", () => {
    const view = mapSsmState(
      state(),
      context({
        aws: awsState(awsEntry(), awsEntry({ id: "beta", status: "expired" })),
        awsView: awsView(["acme", "beta"]),
      }),
    );
    expect(view?.awsSessions).toEqual([
      { name: "acme", region: "sa-east-1", expired: false, live: true },
      { name: "beta", region: "sa-east-1", expired: true, live: false },
    ]);
    expect(view?.unreadable).toBe(false);
    const unreadable = mapSsmState(
      { status: "idle", connections: [], problem: "storage-unavailable", storeUnreadable: true },
      context(),
    );
    expect(unreadable?.unreadable).toBe(true);
    // A first save the desktop refused is a problem, not an unreadable file: the list stays empty and normal.
    const refusedSave = mapSsmState(
      { status: "idle", connections: [], problem: "storage-unavailable", storeUnreadable: false },
      context(),
    );
    expect(refusedSave?.unreadable).toBe(false);
    expect(mapSsmState(null, context({ readFailed: true }))?.unreadable).toBe(true);
  });
});

describe("#445/AC-2 the tunnels a session holds", () => {
  it("counts the up tunnels of each session onto the AWS view", () => {
    const view = withOpenTunnels(
      awsView(["acme", "beta"]),
      state(
        connection(),
        connection({ config: { ...sshConfig, id: "second" } }),
        connection({ config: { ...sshConfig, id: "third", sessionId: "beta" }, state: "down" }),
      ),
    );
    expect(view.sessions.map((session) => session.openTunnels)).toEqual([2, 0]);
    expect(withOpenTunnels(awsView(), null).sessions[0]?.openTunnels).toBe(0);
  });

  it("holds a tunnel by the session it started with, not the one saved after an edit", () => {
    const edited = connection({ config: { ...sshConfig, sessionId: "beta" } });
    const input = state({
      ...edited,
      tunnel: { sessionId: "acme", since: ago(60), ended: false, stopFailed: false },
    });
    expect(openTunnelIds(input, "acme")).toEqual(["workstation"]);
    expect(openTunnelIds(input, "beta")).toEqual([]);
    expect(stopActionsOf(input, "acme")).toEqual([{ action: "stop", id: "workstation" }]);
    expect(stopActionsOf(input, "beta")).toEqual([]);
  });

  it("stops a tunnel whose process lives while its ports do not answer, and skips one with no process", () => {
    const silent = connection({
      state: "down",
      tunnel: { sessionId: "acme", since: ago(600), ended: false, stopFailed: false },
      lastError: {
        reason: "core-not-answering",
        at: ago(30),
        exitCode: null,
        holder: null,
        session: null,
      },
      actions: { start: true, stop: true, reconnect: true, loginAndStart: false },
    });
    const gone = connection({ config: { ...sshConfig, id: "gone" }, state: "down" });
    const input = state(silent, gone);
    expect(openTunnelIds(input, "acme")).toEqual(["workstation"]);
    expect(stopActionsOf(input, "acme")).toEqual([{ action: "stop", id: "workstation" }]);
  });

  it("cancels a job of the session, and leaves a stop that already runs alone", () => {
    const job = (kind: "start" | "stop") => ({
      kind,
      steps: ["start"] as const,
      step: "start" as const,
      state: "running" as const,
      startedAt: ago(5),
      endedAt: null,
      stepStartedAt: ago(5),
      stepTimeoutSeconds: null,
    });
    const starting = connection({ state: "starting", job: job("start") });
    const stopping = connection({
      config: { ...sshConfig, id: "leaving" },
      state: "stopping",
      job: job("stop"),
      tunnel: { sessionId: "acme", since: ago(600), ended: false, stopFailed: false },
    });
    const input = state(starting, stopping);
    expect(stopActionsOf(input, "acme")).toEqual([{ action: "cancel", id: "workstation" }]);
    expect(openTunnelIds(input, "acme")).toEqual([]);
    const reconnecting = connection({
      config: { ...sshConfig, sessionId: "beta" },
      state: "starting",
      job: job("start"),
      tunnel: { sessionId: "acme", since: ago(600), ended: false, stopFailed: false },
    });
    expect(stopActionsOf(state(reconnecting), "acme")).toEqual([
      { action: "cancel", id: "workstation" },
    ]);
  });

  it("lists the ids of the up tunnels of one session", () => {
    const input = state(
      connection(),
      connection({ config: { ...sshConfig, id: "second", sessionId: "beta" } }),
      connection({ config: { ...sshConfig, id: "third" }, state: "stopped" }),
    );
    expect(openTunnelIds(input, "acme")).toEqual(["workstation"]);
    expect(openTunnelIds(null, "acme")).toEqual([]);
  });
});

describe("#445/AC-2 saving a connection", () => {
  const draft = (overrides: Partial<SsmConnectionDraft> = {}): SsmConnectionDraft => ({
    name: "Workstation",
    kind: "ssh-over-ssm",
    session: "acme",
    region: "sa-east-1",
    machine: "i-0a1b2c3d4e5f67890",
    user: "ubuntu",
    forwards: [
      { localPort: "14720", remotePort: "4720", label: "Ahrena Code" },
      { localPort: "13000", remotePort: "3000", label: "" },
    ],
    remotePort: "",
    identityFile: "/home/me/.ssh/id_ed25519",
    ...overrides,
  });

  it("builds the config the contract accepts, keeping the labels and the identity file", () => {
    expect(configFromDraft(draft(), "workstation")).toEqual(sshConfig);
    expect(
      configFromDraft(
        draft({ kind: "port-forward", remotePort: " 8080 ", identityFile: null }),
        "api",
      ),
    ).toEqual({
      kind: "port-forward",
      id: "api",
      label: "Workstation",
      sessionId: "acme",
      region: "sa-east-1",
      targetId: "i-0a1b2c3d4e5f67890",
      remotePort: 8080,
    });
  });

  it("returns null for what the contract would reject", () => {
    expect(configFromDraft(draft({ machine: "vm-1" }), "workstation")).toBeNull();
    expect(configFromDraft(draft({ user: "-x" }), "workstation")).toBeNull();
    expect(configFromDraft(draft({ name: "a".repeat(65) }), "workstation")).toBeNull();
    expect(configFromDraft(draft({ name: "a\nb" }), "workstation")).toBeNull();
    expect(configFromDraft(draft({ identityFile: "relative" }), "workstation")).toBeNull();
    expect(
      configFromDraft(
        draft({ forwards: [{ localPort: "70000", remotePort: "1", label: "" }] }),
        "w",
      ),
    ).toBeNull();
  });

  it("derives a unique connection id from the name", () => {
    expect(idFromName("Workstation", [])).toBe("workstation");
    expect(idFromName("Staging DB (read-only)", [])).toBe("staging-db-read-only");
    expect(idFromName("Workstation", ["workstation"])).toBe("workstation-2");
    expect(idFromName("Workstation", ["workstation", "workstation-2"])).toBe("workstation-3");
    expect(idFromName("!!!", [])).toBe("connection");
    expect(idFromName("a".repeat(80), [])).toHaveLength(63);
  });
});

describe("#445/AC-2 the import panel", () => {
  const result = (
    overrides: Partial<DesktopSsmSshConfigImport> = {},
  ): DesktopSsmSshConfigImport => ({
    status: "ok",
    hosts: [
      {
        alias: "workstation",
        config: { ...sshConfig, forwards: [{ localPort: 14720, remotePort: 4720 }] },
      },
    ],
    issues: [],
    skipped: 0,
    proxyCommand: null,
    ...overrides,
  });

  it("maps the statuses the desktop reports", () => {
    expect(importPanelFrom(result({ status: "missing", hosts: [] }))).toEqual({
      status: "no-file",
    });
    expect(importPanelFrom(result({ status: "unreadable", hosts: [] }))).toEqual({
      status: "unreadable",
    });
    expect(importPanelFrom(result({ status: "disabled", hosts: [] }))).toEqual({
      status: "unreadable",
    });
    expect(importPanelFrom(result({ hosts: [] }))).toEqual({ status: "no-usable-host" });
  });

  it("lists the hosts with the count of forwards the desktop skipped, and drops line numbers", () => {
    const panel = importPanelFrom(
      result({
        issues: [
          { alias: "workstation", reason: "invalid-forward" },
          { alias: "workstation", reason: "forward-not-local" },
          { alias: "workstation", reason: "identity-not-absolute" },
          { alias: "other", reason: "invalid-forward" },
        ],
      }),
    );
    expect(panel).toEqual({
      status: "hosts",
      hosts: [
        {
          alias: "workstation",
          hostname: "i-0a1b2c3d4e5f67890",
          user: "ubuntu",
          forwards: [{ localPort: 14720, remotePort: 4720 }],
          skippedForwards: 2,
          identityFile: "/home/me/.ssh/id_ed25519",
        },
      ],
    });
  });
});

describe("#445/AC-2 what the card says when the desktop ends or fails a tunnel", () => {
  const droppedBy = { sessionId: "acme", expiredAt: ago(7 * 60) };

  it("names the session and the time of a drop the desktop made, with no claim of a record", () => {
    const view = first(
      state(
        connection({
          state: "failing",
          since: ago(120),
          tunnel: null,
          cloud: { sessionId: "acme", state: "valid", expiresAt: inSeconds(3600) },
          lastError: {
            reason: "sso-expired",
            at: ago(120),
            exitCode: null,
            holder: null,
            session: droppedBy,
          },
        }),
      ),
    );
    expect(view.reason).toEqual({
      kind: "sso-expired",
      times: {
        session: "acme",
        expiredAtTime: "13:57",
        expiredSpan: "7 min",
        droppedAtTime: "14:02",
      },
      fromRecord: false,
    });
  });

  it("states no times, and no record, when the drop carries no expiry instant", () => {
    const view = first(
      state(
        connection({
          state: "failing",
          tunnel: null,
          lastError: {
            reason: "sso-expired",
            at: ago(120),
            exitCode: null,
            holder: null,
            session: { sessionId: "acme", expiredAt: null },
          },
        }),
      ),
    );
    expect(view.reason).toEqual({ kind: "sso-expired", times: null, fromRecord: false });
  });

  it("marks a tunnel the desktop is closing, and one whose stop did not finish", () => {
    const closing = first(
      state(
        connection({
          state: "failing",
          tunnel: { sessionId: "acme", since: ago(600), ended: true, stopFailed: false },
        }),
      ),
    );
    expect(closing).toMatchObject({
      tunnelRunning: true,
      tunnelEnded: true,
      stopNotFinished: false,
    });
    const stuck = first(
      state(
        connection({
          tunnel: { sessionId: "acme", since: ago(600), ended: false, stopFailed: true },
        }),
      ),
    );
    expect(stuck).toMatchObject({ tunnelEnded: false, stopNotFinished: true });
    const endedAndStuck = first(
      state(
        connection({
          state: "failing",
          tunnel: { sessionId: "acme", since: ago(600), ended: true, stopFailed: false },
          job: {
            kind: "stop",
            steps: ["stop"],
            step: "stop",
            state: "timed-out",
            startedAt: ago(5),
            endedAt: ago(4),
            stepStartedAt: ago(5),
            stepTimeoutSeconds: 30,
          },
        }),
      ),
    );
    expect(endedAndStuck).toMatchObject({ tunnelEnded: true, stopNotFinished: false });
    expect(first(state(connection()))).toMatchObject({
      tunnelEnded: false,
      stopNotFinished: false,
    });
  });
});

const machine = (overrides: Partial<DesktopSsmMachineView> = {}): DesktopSsmMachineView => ({
  id: "mj-staging-db",
  label: "Staging DB",
  source: "machines-json",
  port: 15432,
  state: "up",
  since: ago(2 * 3600),
  ports: [{ localPort: 15432, remotePort: 15432, label: null, probe: "responding", holder: null }],
  cloud: { sessionId: "acme", state: "valid", expiresAt: inSeconds(3600) },
  lastError: null,
  actions: { start: false, stop: true, reconnect: true, loginAndStart: false },
  job: null,
  ...overrides,
});

const withMachines = (
  machines: readonly DesktopSsmMachineView[],
  ...connections: DesktopSsmConnectionView[]
): DesktopSsmState => ({ ...state(...connections), machines });

const firstMachine = (input: DesktopSsmState, ctx = context()) => {
  const [one] = mapSsmState(input, ctx)?.machines ?? [];
  if (one === undefined) throw new Error("expected one mapped machine");
  return one;
};

describe("#520/AC-1 the machines the desktop reports", () => {
  it("maps each machine into a read-only card with its label, port and linked session", () => {
    const view = mapSsmState(withMachines([machine()]), context());
    expect(view?.connections).toEqual([]);
    expect(view?.machines).toHaveLength(1);
    expect(firstMachine(withMachines([machine()]))).toMatchObject({
      id: "mj-staging-db",
      name: "Staging DB",
      origin: "machine",
      state: "up",
      tunnelRunning: true,
      upSpan: "2 h",
      session: { state: "valid", name: "acme" },
      ports: [{ localPort: 15432, remotePort: 15432, state: "responding" }],
      portsRead: { responding: 1, total: 1 },
      actions: { start: false, stop: true, reconnect: true, loginAndStart: false },
      proxyCommandLine: null,
    });
  });

  it("marks saved connections as saved, and an old desktop without machines as none", () => {
    const view = mapSsmState(state(connection()), context());
    expect(view?.connections[0]?.origin).toBe("saved");
    expect(view?.machines).toEqual([]);
  });

  it("draws a machine with no linked session and no port without a name for the session", () => {
    const view = firstMachine(withMachines([machine({ cloud: null, port: null, ports: [] })]));
    expect(view.session).toEqual({ state: "none", name: "" });
    expect(view.ports).toEqual([]);
    expect(view.portsRead).toBeNull();
  });

  it("offers the sign-in-and-start for a machine whose linked session expired", () => {
    const view = firstMachine(
      withMachines([
        machine({
          state: "down",
          since: ago(300),
          ports: [
            { localPort: 15432, remotePort: 15432, label: null, probe: "outside", holder: null },
          ],
          cloud: { sessionId: "acme", state: "expired", expiresAt: ago(600) },
          lastError: {
            reason: "sso-expired",
            at: ago(300),
            exitCode: null,
            holder: null,
            session: { sessionId: "acme", expiredAt: ago(600) },
          },
          actions: { start: true, stop: false, reconnect: true, loginAndStart: true },
        }),
      ]),
      context({ aws: awsState(awsEntry({ status: "expired", expiresAt: ago(600) })) }),
    );
    expect(view).toMatchObject({
      state: "down",
      tunnelRunning: false,
      session: { state: "expired", name: "acme" },
      actions: { start: false, loginAndStart: true, reconnect: true },
      reason: { kind: "sso-expired", fromRecord: false },
    });
  });

  it("treats a machine whose port is held by an unanswered tunnel as running", () => {
    const view = firstMachine(
      withMachines([
        machine({
          state: "down",
          ports: [
            {
              localPort: 15432,
              remotePort: 15432,
              label: null,
              probe: "unanswered",
              holder: "ssh",
            },
          ],
          lastError: {
            reason: "core-not-answering",
            at: ago(10),
            exitCode: null,
            holder: null,
            session: null,
          },
        }),
      ]),
    );
    expect(view.tunnelRunning).toBe(true);
    expect(view.reason).toEqual({ kind: "core-not-answering" });
  });

  it.each([
    ["host-unknown", { kind: "host-unknown" }],
    ["key-refused", { kind: "key-refused" }],
    ["ssm-agent-offline", { kind: "agent-offline" }],
    ["exit-code", { kind: "exit-code", code: 255 }],
  ] as const)("shows the existing reason row for a machine that failed with %s", (reason, row) => {
    const view = firstMachine(
      withMachines([
        machine({
          state: "failing",
          ports: [],
          port: null,
          lastError: {
            reason,
            at: ago(5),
            exitCode: reason === "exit-code" ? 255 : null,
            holder: null,
            session: null,
          },
        }),
      ]),
    );
    expect(view.reason).toEqual(row);
  });

  it("draws the running job of a machine, with the sign-in of its linked session", () => {
    const job = {
      kind: "login-and-start",
      steps: ["login", "start", "read"],
      step: "login",
      state: "running",
      startedAt: ago(48),
      endedAt: null,
      stepStartedAt: ago(48),
      stepTimeoutSeconds: 300,
    } as const;
    const view = firstMachine(
      withMachines([
        machine({
          state: "starting",
          job,
          cloud: { sessionId: "acme", state: "expired", expiresAt: ago(600) },
          actions: { start: false, stop: false, reconnect: false, loginAndStart: false },
        }),
      ]),
      context({
        awsView: {
          ...awsView(),
          sessions: [
            {
              name: "acme",
              startUrl: "https://acme.awsapps.com/start",
              region: "sa-east-1",
              state: { kind: "signing-in", userCode: "ABCD-EFGH", codeRemaining: "9:42" },
              account: null,
              openTunnels: 0,
            },
          ],
        },
      }),
    );
    expect(view.job).toEqual({ step: "login", elapsed: "0:48", limit: "5:00", thenStart: true });
    expect(view.signIn).toEqual({
      sessionName: "acme",
      state: { kind: "signing-in", userCode: "ABCD-EFGH", codeRemaining: "9:42" },
    });
  });

  it("offers no start for a machine whose linked session no longer exists", () => {
    const view = firstMachine(
      withMachines([
        machine({
          state: "down",
          cloud: { sessionId: "gone", state: "not-found", expiresAt: null },
          actions: { start: true, stop: false, reconnect: true, loginAndStart: false },
        }),
      ]),
    );
    expect(view.actions).toEqual({
      start: false,
      stop: false,
      reconnect: false,
      loginAndStart: false,
    });
  });
});

describe("#522/AC-2 the import list leaves out what is already shown", () => {
  const host = (alias: string, hostname = "i-0aaaaaaaaaaaaaaaa"): SsmImportHost => ({
    alias,
    hostname,
    user: "ubuntu",
    forwards: [],
    skippedForwards: 0,
    identityFile: null,
  });
  const panelOf = (input: DesktopSsmState, ...hosts: SsmImportHost[]) =>
    mapSsmState(input, context({ importPanel: { status: "hosts", hosts } }))?.importPanel;

  it("drops a Host shown as a machine, by its ssh-config id or by its label", () => {
    const shown = withMachines([
      machine({ id: "sc-bastion-eu", label: "bastion-eu", source: "ssh-config" }),
      machine({ id: "mj-db", label: "build-box" }),
    ]);
    expect(
      panelOf(shown, host("Bastion-EU"), host("build-box"), host("fresh", "i-0bbbbbbbbbbbbbbbb")),
    ).toEqual({ status: "hosts", hosts: [host("fresh", "i-0bbbbbbbbbbbbbbbb")] });
  });

  it("drops a Host that matches a saved connection by its machine id or its name", () => {
    const saved = state(connection());
    expect(
      panelOf(
        saved,
        host("anything", "i-0a1b2c3d4e5f67890"),
        host("workstation", "i-0cccccccccccccccc"),
        host("fresh", "i-0bbbbbbbbbbbbbbbb"),
      ),
    ).toEqual({ status: "hosts", hosts: [host("fresh", "i-0bbbbbbbbbbbbbbbb")] });
  });

  it("falls back to the no-usable-host row when every Host is already shown, and keeps other statuses", () => {
    expect(panelOf(state(connection()), host("workstation"))).toEqual({
      status: "no-usable-host",
    });
    expect(
      mapSsmState(state(connection()), context({ importPanel: { status: "reading" } }))
        ?.importPanel,
    ).toEqual({ status: "reading" });
  });
});
