import { assert, describe, it } from "@effect/vitest";

import type { MachineEntry } from "./SsmMachinesFile.ts";
import { buildMachines } from "./SsmMachineList.ts";
import type { DetectedHost } from "./SsmSshDetect.ts";

const SSH = "/usr/bin/ssh";
const NODE = "mi-0123456789abcdef0";
const OTHER = "i-0fedcba9876543210";

const workstation: MachineEntry = {
  id: "workstation",
  label: "Workstation",
  port: 14720,
  start: {
    argv: [SSH, "-f", "-N", "-o", "ControlPersist=no", "-o", "ConnectTimeout=120", "ahrena-tunnel"],
    timeoutSeconds: 180,
  },
  stop: { argv: [SSH, "-O", "exit", "ahrena-tunnel"], timeoutSeconds: null },
  cloudProfile: "ahrena-workstation",
};

const host = (patch: Partial<DetectedHost>): DetectedHost => ({
  aliases: ["lab"],
  target: OTHER,
  profile: null,
  region: null,
  port: null,
  ...patch,
});

const build = (input: {
  readonly entries?: ReadonlyArray<MachineEntry>;
  readonly detected?: ReadonlyArray<DetectedHost>;
  readonly savedTargets?: ReadonlyArray<string>;
  readonly takenIds?: ReadonlyArray<string>;
}) =>
  buildMachines({
    entries: input.entries ?? [],
    detected: input.detected ?? [],
    sshPath: SSH,
    savedTargets: new Set(input.savedTargets ?? []),
    takenIds: new Set(input.takenIds ?? []),
  });

describe("#520/AC-1 #521/AC-3 the machine list", () => {
  it("#520/AC-1 a machines.json machine keeps its argv, port and profile", () => {
    const { machines } = build({ entries: [workstation] });
    assert.deepEqual(machines, [
      {
        id: "mj-workstation",
        label: "Workstation",
        source: "machines-json",
        port: 14720,
        remotePort: null,
        forwards: [],
        hostNames: [],
        start: workstation.start,
        stop: workstation.stop,
        profile: "ahrena-workstation",
        region: null,
      },
    ]);
  });

  it("#521/AC-3 a detected host gets the fixed ssh start and stop, the alias being the only variable", () => {
    const { machines } = build({
      detected: [host({ profile: "acme", region: "us-east-1", port: 9000 })],
    });
    assert.deepEqual(machines, [
      {
        id: "sc-lab",
        label: "lab",
        source: "ssh-config",
        port: 9000,
        remotePort: null,
        forwards: [],
        hostNames: [],
        start: {
          argv: [SSH, "-f", "-N", "-o", "ControlPersist=no", "-o", "ConnectTimeout=120", "lab"],
          timeoutSeconds: 180,
        },
        stop: { argv: [SSH, "-O", "exit", "lab"], timeoutSeconds: null },
        profile: "acme",
        region: "us-east-1",
      },
    ]);
  });

  it("#521/AC-3 skips a block when any of its aliases is an argument of a machines.json start or stop", () => {
    const { machines } = build({
      entries: [workstation],
      detected: [
        host({ aliases: ["ahrena-workstation", "ahrena-tunnel"], target: NODE }),
        host({ aliases: ["lab"] }),
      ],
    });
    assert.deepEqual(
      machines.map((machine) => machine.id),
      ["mj-workstation", "sc-lab"],
    );
  });

  it("#521/AC-3 skips a block whose target is a saved connection's target", () => {
    const { machines } = build({
      detected: [
        host({ aliases: ["lab"], target: OTHER }),
        host({ aliases: ["box"], target: NODE }),
      ],
      savedTargets: [OTHER],
    });
    assert.deepEqual(
      machines.map((machine) => machine.id),
      ["sc-box"],
    );
  });

  it("#521/AC-3 never builds a command from an alias that could read as an option or a pattern", () => {
    const { machines } = build({
      detected: [
        host({ aliases: ["-oProxyCommand=evil"] }),
        host({ aliases: ["has space"] }),
        host({ aliases: ["wild*"] }),
        host({ aliases: ["x".repeat(65)] }),
        host({ aliases: ["-bad", "good"] }),
      ],
    });
    assert.deepEqual(
      machines.map((machine) => machine.start.argv.at(-1)),
      ["good"],
    );
  });

  it("#520/AC-1 an id that collides with a saved connection, or with another machine, is skipped and counted", () => {
    const { machines, dropped } = build({
      entries: [workstation],
      detected: [host({ aliases: ["Lab"] }), host({ aliases: ["lab"], target: NODE })],
      takenIds: ["mj-workstation"],
    });
    assert.deepEqual(
      machines.map((machine) => machine.id),
      ["sc-lab"],
    );
    assert.deepEqual(dropped, ["id-collision", "id-collision"]);
  });

  it("#520/AC-1 the list is bounded", () => {
    const entries = Array.from({ length: 70 }, (_, i) => ({ ...workstation, id: `m${i}` }));
    const { machines, dropped } = build({ entries });
    assert.equal(machines.length, 64);
    assert.equal(dropped.length, 6);
  });
});

describe("#771/AC-1 the remote port of a machine", () => {
  const sshConfig = [
    "Host acme-tunnel",
    "  LocalForward 18080 127.0.0.1:18080",
    "  LocalForward 14720 127.0.0.1:4720",
    "Host acme-box acme-tunnel",
    "  HostName mi-0123456789abcdef0",
  ].join("\n");
  const entry: MachineEntry = {
    ...workstation,
    start: { argv: [SSH, "-f", "-N", "acme-tunnel"], timeoutSeconds: 180 },
  };
  const remotePorts = (entries: ReadonlyArray<MachineEntry>, text: string | null) =>
    buildMachines({
      entries,
      detected: [],
      sshPath: SSH,
      savedTargets: new Set<string>(),
      takenIds: new Set<string>(),
      sshConfig: text,
    }).machines.map((machine) => machine.remotePort);

  it("is the target of the forward of the host the start command names", () => {
    assert.deepEqual(remotePorts([{ ...entry, port: 14720 }], sshConfig), [4720]);
  });

  it("lists every forward of the host, and the names it is known by", () => {
    const [built] = buildMachines({
      entries: [{ ...entry, port: 14720 }],
      detected: [],
      sshPath: SSH,
      savedTargets: new Set<string>(),
      takenIds: new Set<string>(),
      sshConfig,
    }).machines;
    assert.deepEqual(built?.forwards, [
      { localPort: 18080, remotePort: 18080 },
      { localPort: 14720, remotePort: 4720 },
    ]);
    assert.deepEqual(built?.hostNames, ["acme-tunnel", "acme-box", "mi-0123456789abcdef0"]);
  });

  it("is unknown with no ssh config, no such host or no forward of that port", () => {
    assert.deepEqual(remotePorts([{ ...entry, port: 14720 }], null), [null]);
    assert.deepEqual(remotePorts([{ ...entry, port: 9999 }], sshConfig), [null]);
  });
});
