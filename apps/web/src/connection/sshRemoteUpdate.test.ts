import type {
  DesktopBridge,
  DesktopSshEnvironmentBootstrap,
  DesktopSshEnvironmentTarget,
  EnvironmentId,
} from "@t3tools/contracts";
import { ServerSelfUpdateError } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { refusedByLegacyLauncher, updateOverSsh } from "./sshRemoteUpdate";

const target = { alias: "workstation" } as unknown as DesktopSshEnvironmentTarget;
const environmentId = "env-legacy" as EnvironmentId;

const bridgeLaunching = (launch: () => Promise<DesktopSshEnvironmentBootstrap>) => {
  const launches: Array<unknown> = [];
  const bridge = {
    ensureSshEnvironment: (...args: Array<unknown>) => {
      launches.push(args);
      return launch();
    },
    getSshEnvironmentRemoteUpdateFailure: async () => null,
  } as unknown as DesktopBridge;
  return { bridge, launches };
};

describe("updating over SSH after a pre-0.15 launcher refuses", () => {
  it("#1304/AC-1 recognises only the launcher's missing-runtime refusal", () => {
    expect(
      refusedByLegacyLauncher(
        new ServerSelfUpdateError({
          reason: "The requested target runtime is missing or incomplete.",
        }),
      ),
    ).toBe(true);
    expect(
      refusedByLegacyLauncher(
        new ServerSelfUpdateError({ reason: "A server update is already in progress." }),
      ),
    ).toBe(false);
    expect(refusedByLegacyLauncher(new Error("The requested target runtime is missing"))).toBe(
      false,
    );
  });

  it("#1304/AC-1 runs the SSH launch, which updates the service, instead of failing", async () => {
    const { bridge, launches } = bridgeLaunching(
      async () =>
        ({
          remoteUpdate: null,
        }) as unknown as DesktopSshEnvironmentBootstrap,
    );
    expect(await updateOverSsh(bridge, environmentId, target)).toBe(true);
    expect(launches).toEqual([[target, { issuePairingToken: false }]]);
  });

  it("reports the failure when the SSH update fails too", async () => {
    const failed = bridgeLaunching(async () => {
      throw new Error("ssh: connect refused");
    });
    expect(await updateOverSsh(failed.bridge, environmentId, target)).toBe(false);
    const reported = bridgeLaunching(
      async () =>
        ({
          remoteUpdate: { status: "failed" },
        }) as unknown as DesktopSshEnvironmentBootstrap,
    );
    expect(await updateOverSsh(reported.bridge, environmentId, target)).toBe(false);
  });
});
