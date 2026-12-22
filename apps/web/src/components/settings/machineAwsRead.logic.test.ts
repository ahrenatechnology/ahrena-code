import { EnvironmentId } from "@t3tools/contracts";
import type { AwsConnectorView } from "@t3tools/shared/machineAws";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { machineAwsReadAtomFamily } from "./machineAwsRead.logic";

const LAB = EnvironmentId.make("lab");
const CONNECTOR: AwsConnectorView = {
  state: "expired",
  cli: { found: true, version: 2, deviceCodeSupported: true },
  configFile: { status: "ok" },
  sessions: [],
  outOfScope: [],
};
const FAILURE = Cause.fail("unreachable");

function openRead() {
  const sessions = Atom.make<AsyncResult.AsyncResult<AwsConnectorView, string>>(
    AsyncResult.initial(true),
  );
  const atom = machineAwsReadAtomFamily(() => sessions)(LAB);
  const registry = AtomRegistry.make();
  registry.mount(atom);
  return (result: AsyncResult.AsyncResult<AwsConnectorView, string>) => {
    registry.set(sessions, result);
    return registry.get(atom);
  };
}

describe("machineAwsReadAtomFamily", () => {
  it("keeps the same read while the machine is read again", () => {
    const answer = openRead();
    const first = answer(AsyncResult.success(CONNECTOR));

    expect(answer(AsyncResult.success(CONNECTOR, { waiting: true }))).toBe(first);
  });

  it("gives a new read when the machine answers again", () => {
    const answer = openRead();
    const first = answer(AsyncResult.success(CONNECTOR));
    answer(AsyncResult.success(CONNECTOR, { waiting: true }));

    const second = answer(AsyncResult.success(CONNECTOR));

    expect(second).toEqual({ status: "ready", connector: CONNECTOR });
    expect(second).not.toBe(first);
  });

  it("reads as loading while a failed machine is asked again, then unreadable anew", () => {
    const answer = openRead();
    const first = answer(AsyncResult.failure(FAILURE));

    expect(answer(AsyncResult.failure(FAILURE, { waiting: true }))).toEqual({ status: "loading" });
    const second = answer(AsyncResult.failure(FAILURE));

    expect(second).toEqual({ status: "unreadable" });
    expect(second).not.toBe(first);
  });

  it("takes an answer that arrives waiting after an unreadable read", () => {
    const answer = openRead();
    answer(AsyncResult.failure(FAILURE));

    expect(answer(AsyncResult.success(CONNECTOR, { waiting: true }))).toEqual({
      status: "ready",
      connector: CONNECTOR,
    });
  });
});
