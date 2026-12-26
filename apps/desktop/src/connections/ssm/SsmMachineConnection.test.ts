import { assert, describe, it } from "@effect/vitest";

import { deriveMachine, type MachineDeriveInput } from "./SsmMachineConnection.ts";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const ISO = "2026-12-20T12:00:00.000Z";

const base: MachineDeriveInput = {
  machine: {
    id: "mj-workstation",
    label: "Workstation",
    source: "machines-json",
    port: 14720,
    remotePort: null,
    forwards: [],
    hasStop: true,
    sourceUnreadable: false,
  },
  job: null,
  jobAlive: false,
  stoppedAt: null,
  failure: null,
  probe: null,
  forwardProbes: new Map(),
  assumedUp: false,
  cloud: null,
  now: NOW,
  memo: null,
};

const derive = (patch: Partial<MachineDeriveInput>) => deriveMachine({ ...base, ...patch }).view;

const expired = {
  cloud: { sessionId: "aws-1", state: "expired", expiresAt: null },
  loginPossible: true,
} as const;

describe("#520/AC-2 the state of a machine", () => {
  it("#520/AC-2 a port that answers is up, with stop and reconnect and no start", () => {
    const view = derive({ probe: { probe: "responding", holder: "ssh" } });
    assert.equal(view.state, "up");
    assert.deepEqual(view.actions, {
      start: false,
      stop: true,
      reconnect: true,
      loginAndStart: false,
    });
    assert.deepEqual(view.ports, [
      { localPort: 14720, remotePort: 14720, label: null, probe: "responding", holder: "ssh" },
    ]);
    assert.isNull(view.lastError);
  });

  it("#520/AC-2 a machine without a stop command cannot stop", () => {
    const view = derive({
      machine: { ...base.machine, hasStop: false },
      probe: { probe: "responding", holder: "ssh" },
    });
    assert.isFalse(view.actions.stop);
  });

  it("#520/AC-2 a port nobody holds is down with no error, and can start", () => {
    const view = derive({ probe: { probe: "outside", holder: null } });
    assert.equal(view.state, "down");
    assert.isNull(view.lastError);
    assert.isTrue(view.actions.start);
    assert.isFalse(view.actions.stop);
  });

  it("#520/AC-2 another process on the port is port-busy with its holder", () => {
    const view = derive({ probe: { probe: "busy", holder: "node" } });
    assert.equal(view.lastError?.reason, "port-busy");
    assert.equal(view.lastError?.holder, "node");
  });

  it("#520/AC-2 an ssh that holds the port while the far side is silent is core-not-answering", () => {
    const view = derive({ probe: { probe: "unanswered", holder: "ssh" } });
    assert.equal(view.state, "down");
    assert.equal(view.lastError?.reason, "core-not-answering");
  });

  it("#520/AC-2 an expired linked session wins over the other reasons and offers login-and-start", () => {
    const view = derive({
      cloud: expired,
      probe: { probe: "busy", holder: "node" },
      failure: { reason: "exit-code", at: ISO, exitCode: 255, session: null },
    });
    assert.equal(view.lastError?.reason, "sso-expired");
    assert.deepEqual(view.lastError?.session, { sessionId: "aws-1", expiredAt: null });
    assert.isTrue(view.actions.loginAndStart);
    assert.deepEqual(view.cloud, expired.cloud);
  });

  it("#520/AC-2 no linked session means no cloud link and no login-and-start", () => {
    const view = derive({ probe: { probe: "outside", holder: null } });
    assert.isNull(view.cloud);
    assert.isFalse(view.actions.loginAndStart);
  });

  it("#520/AC-2 a failed run is failing with its reason and exit code", () => {
    const view = derive({
      probe: { probe: "outside", holder: null },
      failure: { reason: "ssm-agent-offline", at: ISO, exitCode: 255, session: null },
    });
    assert.equal(view.state, "failing");
    assert.equal(view.lastError?.reason, "ssm-agent-offline");
    assert.equal(view.lastError?.exitCode, 255);
  });

  it("#520/AC-2 a stop by the person is stopped, and reconnect is not offered", () => {
    const view = derive({ stoppedAt: ISO, probe: { probe: "outside", holder: null } });
    assert.equal(view.state, "stopped");
    assert.equal(view.since, ISO);
    assert.isFalse(view.actions.reconnect);
  });

  it("#520/AC-2 a running job is starting or stopping and offers no action", () => {
    const job = {
      kind: "start",
      steps: ["start", "read"],
      step: "start",
      state: "running",
      startedAt: ISO,
      endedAt: null,
      stepStartedAt: ISO,
      stepTimeoutSeconds: 180,
    } as const;
    const starting = derive({ job, jobAlive: true });
    assert.equal(starting.state, "starting");
    assert.deepEqual(starting.actions, {
      start: false,
      stop: false,
      reconnect: false,
      loginAndStart: false,
    });
    assert.equal(
      derive({ job: { ...job, kind: "stop", steps: ["stop"], step: "stop" }, jobAlive: true })
        .state,
      "stopping",
    );
  });

  it("#521/AC-3 a machine without a port is up while the start it ran is believed", () => {
    const portless = { ...base.machine, port: null };
    const up = derive({ machine: portless, assumedUp: true });
    assert.equal(up.state, "up");
    assert.deepEqual(up.ports, []);
    assert.equal(derive({ machine: portless }).state, "down");
  });

  it("#520/AC-2 keeps `since` while the state does not change", () => {
    const first = deriveMachine({
      ...base,
      probe: { probe: "responding", holder: "ssh" },
      now: NOW,
    });
    const later = deriveMachine({
      ...base,
      probe: { probe: "responding", holder: "ssh" },
      now: NOW + 60_000,
      memo: first.memo,
    });
    assert.equal(later.view.since, first.view.since);
  });
});

describe("#771/AC-1 the machine's ports and login", () => {
  it("shows the port the ssh config forwards to on the far side", () => {
    const view = derive({ machine: { ...base.machine, remotePort: 4720 } });
    assert.deepEqual(
      view.ports.map((port) => [port.localPort, port.remotePort]),
      [[14720, 4720]],
    );
    assert.equal(view.port, 14720);
  });

  it("lists every forwarded port, its own first, and takes state and reason from its own only", () => {
    const forwards = [
      { localPort: 18080, remotePort: 8080 },
      { localPort: 14720, remotePort: 4720 },
      { localPort: 15432, remotePort: 5432 },
    ];
    const view = derive({
      machine: { ...base.machine, remotePort: 4720, forwards },
      probe: { probe: "responding", holder: null },
      forwardProbes: new Map([[18080, { probe: "busy", holder: "node" }]]),
    });
    assert.deepEqual(
      view.ports.map((port) => [port.localPort, port.remotePort, port.probe, port.holder]),
      [
        [14720, 4720, "responding", null],
        [18080, 8080, "busy", "node"],
        [15432, 5432, "outside", null],
      ],
    );
    assert.equal(view.state, "up");
    assert.isNull(view.lastError);
  });

  it("lists no more than the contract's 64 ports", () => {
    const forwards = Array.from({ length: 70 }, (_, i) => ({
      localPort: 20000 + i,
      remotePort: 80,
    }));
    const view = derive({ machine: { ...base.machine, forwards } });
    assert.equal(view.ports.length, 64);
    assert.equal(view.ports[0]?.localPort, 14720);
  });

  it("#771/AC-4 offers login and start when the run's output says the login expired", () => {
    const view = derive({
      failure: { reason: "sso-expired", at: ISO, exitCode: 255, session: null },
      cloud: {
        cloud: { sessionId: "aws-1", state: "valid", expiresAt: null },
        loginPossible: true,
      },
    });
    assert.isTrue(view.actions.loginAndStart);
  });
});
