import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  listMachineAwsEnvironments,
  phasesOf,
  reconnectedEnvironments,
} from "./machineAwsEnvironments.logic";

const LOCAL = EnvironmentId.make("local");

function environment(
  id: string,
  options: { pinned?: boolean; enabled?: boolean; phase?: "connected" | "unsupported" } = {},
) {
  return {
    environmentId: EnvironmentId.make(id),
    pinned: options.pinned ?? false,
    entry: { enabled: options.enabled ?? true },
    connection: { phase: options.phase ?? ("connected" as const) },
  };
}

const listedIds = (environments: ReadonlyArray<ReturnType<typeof environment>>) =>
  listMachineAwsEnvironments(environments, LOCAL).map((entry) => entry.environmentId);

describe("listMachineAwsEnvironments", () => {
  it("leaves out the environment on this computer", () => {
    expect(listedIds([environment("local"), environment("lab")])).toEqual(["lab"]);
  });

  it("leaves out a disabled environment", () => {
    expect(listedIds([environment("off", { enabled: false }), environment("lab")])).toEqual([
      "lab",
    ]);
  });

  it("leaves out an unsupported environment", () => {
    expect(listedIds([environment("old", { phase: "unsupported" }), environment("lab")])).toEqual([
      "lab",
    ]);
  });

  it("puts pinned environments first and keeps the order within each group", () => {
    const environments = [
      environment("a"),
      environment("b", { pinned: true }),
      environment("c"),
      environment("d", { pinned: true }),
    ];

    expect(listedIds(environments)).toEqual(["b", "d", "a", "c"]);
  });
});

describe("reconnectedEnvironments", () => {
  it("names each environment that went from not connected to connected, once (#932/AC-3)", () => {
    const lab = EnvironmentId.make("lab");
    const render = EnvironmentId.make("render");
    const previous = new Map([
      [lab, "reconnecting" as const],
      [render, "connected" as const],
    ]);
    const now = [
      { environmentId: lab, connection: { phase: "connected" as const } },
      { environmentId: render, connection: { phase: "connected" as const } },
      { environmentId: EnvironmentId.make("new"), connection: { phase: "connected" as const } },
    ];
    expect(reconnectedEnvironments(previous, now)).toEqual([lab]);
    expect(reconnectedEnvironments(phasesOf(now), now)).toEqual([]);
  });
});
