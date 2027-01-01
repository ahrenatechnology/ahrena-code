import type { DesktopSsmConnectionConfig, DesktopSsmPortView } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import {
  LEGACY_SERVER_PORT,
  SERVER_PORT,
  retargetMovedServerPort,
  serverPortMoves,
} from "./SsmServerPortMove.ts";

const base = {
  id: "workstation",
  label: "Workstation",
  sessionId: "default",
  region: "us-east-1",
  targetId: "i-0123456789abcdef0",
} as const;

type SshOverSsm = Extract<DesktopSsmConnectionConfig, { kind: "ssh-over-ssm" }>;

const sshOverSsm = (forwards: SshOverSsm["forwards"]): SshOverSsm => ({
  ...base,
  kind: "ssh-over-ssm",
  sshUser: "dev",
  forwards,
});

const port = (
  remotePort: number,
  probe: DesktopSsmPortView["probe"],
  localPort: number | null = 23773,
): DesktopSsmPortView => ({ localPort, remotePort, label: null, probe, holder: null });

describe("#1306 a forward that still targets the pre-0.15 server port", () => {
  it("#1306/AC-1 a refused 3773 on a host serving 3780 names the port to point the forward at", () => {
    const moves = serverPortMoves([port(LEGACY_SERVER_PORT, "unanswered")], {
      servesMovedPort: true,
    });
    assert.deepEqual(moves, [{ localPort: 23773, from: 3773, to: 3780 }]);
  });

  it("#1306/AC-1 names no move when the host is not found serving 3780", () => {
    assert.deepEqual(
      serverPortMoves([port(LEGACY_SERVER_PORT, "unanswered")], { servesMovedPort: false }),
      [],
    );
  });

  it("#1306/AC-1 names no move for a 3773 forward that still answers", () => {
    assert.deepEqual(
      serverPortMoves([port(LEGACY_SERVER_PORT, "responding")], { servesMovedPort: true }),
      [],
    );
  });

  it("#1306/AC-1 names no move for a forward to another port", () => {
    assert.deepEqual(
      serverPortMoves([port(5173, "unanswered", 5173)], { servesMovedPort: true }),
      [],
    );
  });

  it("#1306/AC-2 a saved 3773 forward moves to 3780 on a host serving 3780", () => {
    const saved = sshOverSsm([
      { localPort: 23773, remotePort: LEGACY_SERVER_PORT, label: "Ahrena" },
      { localPort: 5173, remotePort: 5173 },
    ]);
    const next = retargetMovedServerPort(saved, { servesMovedPort: true });
    assert.deepEqual(next, {
      ...saved,
      forwards: [
        { localPort: 23773, remotePort: SERVER_PORT, label: "Ahrena" },
        { localPort: 5173, remotePort: 5173 },
      ],
    });
  });

  it("#1306/AC-2 a saved port-forward to 3773 moves to 3780 on a host serving 3780", () => {
    const saved: Extract<DesktopSsmConnectionConfig, { kind: "port-forward" }> = {
      ...base,
      kind: "port-forward",
      remotePort: LEGACY_SERVER_PORT,
    };
    assert.deepEqual(retargetMovedServerPort(saved, { servesMovedPort: true }), {
      ...saved,
      remotePort: SERVER_PORT,
    });
  });

  it("#1306/AC-2 a saved profile is left as it is when the host is not found serving 3780", () => {
    const saved = sshOverSsm([{ localPort: 23773, remotePort: LEGACY_SERVER_PORT }]);
    assert.strictEqual(retargetMovedServerPort(saved, { servesMovedPort: false }), saved);
  });

  it("#1306/AC-2 a saved profile with no 3773 forward is left as it is", () => {
    const saved = sshOverSsm([{ localPort: 23780, remotePort: SERVER_PORT }]);
    assert.strictEqual(retargetMovedServerPort(saved, { servesMovedPort: true }), saved);
  });

  it("#1306/AC-3 a 3773 forward beside a 3780 one is dropped, never kept as a bridge", () => {
    const saved = sshOverSsm([
      { localPort: 23773, remotePort: LEGACY_SERVER_PORT },
      { localPort: 23780, remotePort: SERVER_PORT },
    ]);
    const next = retargetMovedServerPort(saved, { servesMovedPort: true });
    assert.deepEqual(next, { ...saved, forwards: [{ localPort: 23780, remotePort: SERVER_PORT }] });
  });
});
