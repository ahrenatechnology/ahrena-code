import type { DesktopSsmConnectionConfig, DesktopSsmPortView } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  checkServerPortMove,
  movedPortProbeSpec,
  savedWithMovedPort,
  serverPortMoveOf,
} from "./SsmServerPortCheck.ts";
import type { TunnelSpec } from "./SsmTunnelSpec.ts";

type SshOverSsm = Extract<DesktopSsmConnectionConfig, { kind: "ssh-over-ssm" }>;

const sshOverSsm = (id: string, forwards: SshOverSsm["forwards"]): SshOverSsm => ({
  id,
  label: id,
  sessionId: "default",
  region: "us-east-1",
  targetId: "i-0123456789abcdef0",
  kind: "ssh-over-ssm",
  sshUser: "dev",
  forwards,
});

const port = (remotePort: number, probe: DesktopSsmPortView["probe"]): DesktopSsmPortView => ({
  localPort: 23773,
  remotePort,
  label: null,
  probe,
  holder: null,
});

/** A probe double: counts its calls and answers as the host would. */
const probeDouble = (answers: boolean) => {
  let calls = 0;
  return {
    probe: Effect.sync(() => {
      calls += 1;
      return answers;
    }),
    calls: () => calls,
  };
};

describe("#1309 detecting a remote that moved from 3773 to 3780 over SSM", () => {
  it.effect("#1306/AC-1 an unanswered 3773 on a host whose 3780 answers records a move", () =>
    Effect.gen(function* () {
      const double = probeDouble(true);
      const check = yield* checkServerPortMove([port(3773, "unanswered")], double.probe);
      assert.deepEqual(check.moves, [{ localPort: 23773, from: 3773, to: 3780 }]);
      assert.deepEqual(check.evidence, { servesMovedPort: true });
      assert.strictEqual(double.calls(), 1);
    }),
  );

  it.effect("records no move when the host's 3780 does not answer either", () =>
    Effect.gen(function* () {
      const check = yield* checkServerPortMove(
        [port(3773, "unanswered")],
        probeDouble(false).probe,
      );
      assert.deepEqual(check.moves, []);
      assert.deepEqual(check.evidence, { servesMovedPort: false });
    }),
  );

  it.effect("does not probe the host while 3773 answers", () =>
    Effect.gen(function* () {
      const double = probeDouble(true);
      const check = yield* checkServerPortMove([port(3773, "responding")], double.probe);
      assert.strictEqual(check.evidence, null);
      assert.deepEqual(check.moves, []);
      assert.strictEqual(double.calls(), 0);
    }),
  );

  it("probes 3780 once over the same ssh session, with no forward of its own", () => {
    const tunnel: TunnelSpec = {
      command: "/usr/bin/ssh",
      args: [
        "-N",
        "-T",
        "-o",
        "BatchMode=yes",
        "-L",
        "127.0.0.1:23773:localhost:3773",
        "-l",
        "dev",
        "i-0123456789abcdef0",
      ],
      env: {},
      localPorts: [23773],
      inheritEnv: "without-aws",
    };
    const spec = movedPortProbeSpec(tunnel);
    assert.strictEqual(spec.command, "/usr/bin/ssh");
    assert.deepEqual(spec.localPorts, []);
    assert.strictEqual(spec.inheritEnv, "without-aws");
    assert.isFalse(spec.args.includes("-N"));
    assert.isFalse(spec.args.includes("-L"));
    assert.deepEqual(spec.args.slice(0, 7), [
      "-T",
      "-o",
      "BatchMode=yes",
      "-l",
      "dev",
      "i-0123456789abcdef0",
      "--",
    ]);
    const remote = spec.args.slice(7).join(" ");
    assert.include(remote, "127.0.0.1");
    assert.include(remote, "3780");
    assert.notInclude(remote, "3773");
  });

  it("#1306/AC-2 after the next successful connect the saved profile targets 3780 and keeps no 3773 forward", () => {
    const moved = sshOverSsm("workstation", [
      { localPort: 23773, remotePort: 3773 },
      { localPort: 23780, remotePort: 3780 },
    ]);
    const other = sshOverSsm("laptop", [{ localPort: 24773, remotePort: 3773 }]);
    const next = savedWithMovedPort([moved, other], "workstation", { servesMovedPort: true });
    assert.isNotNull(next);
    const saved = next?.find((config) => config.id === "workstation");
    assert.deepEqual(saved?.kind === "ssh-over-ssm" ? saved.forwards : null, [
      { localPort: 23780, remotePort: 3780 },
    ]);
    assert.deepEqual(
      next?.find((config) => config.id === "laptop"),
      other,
    );
  });

  it("saves nothing when the profile already targets 3780 or no move was found", () => {
    const current = sshOverSsm("workstation", [{ localPort: 23780, remotePort: 3780 }]);
    assert.isNull(savedWithMovedPort([current], "workstation", { servesMovedPort: true }));
    const legacy = sshOverSsm("workstation", [{ localPort: 23773, remotePort: 3773 }]);
    assert.isNull(savedWithMovedPort([legacy], "workstation", { servesMovedPort: false }));
    assert.isNull(savedWithMovedPort([legacy], "absent", { servesMovedPort: true }));
  });
});

describe("#1310 the move the connection view carries", () => {
  it.effect("#1306/AC-1 a recorded move reaches the view with its old and new port", () =>
    Effect.gen(function* () {
      const check = yield* checkServerPortMove([port(3773, "unanswered")], probeDouble(true).probe);
      assert.deepEqual(serverPortMoveOf(check), { from: 3773, to: 3780 });
    }),
  );

  it.effect("#1306/AC-1 no look, or a look that found no move, reaches the view as none", () =>
    Effect.gen(function* () {
      const noMove = yield* checkServerPortMove(
        [port(3773, "unanswered")],
        probeDouble(false).probe,
      );
      assert.isNull(serverPortMoveOf(noMove));
      assert.isNull(serverPortMoveOf(null));
    }),
  );
});
