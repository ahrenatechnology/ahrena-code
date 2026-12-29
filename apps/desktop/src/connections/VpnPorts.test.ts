import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ElectronLoginItems from "../electron/ElectronLoginItems.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as VpnPorts from "./VpnPorts.ts";

describe("tunnelAddresses", () => {
  it("keeps the IPv4 addresses of utun interfaces only", () => {
    const addresses = VpnPorts.tunnelAddresses({
      en0: [{ address: "192.168.0.5", family: "IPv4", internal: false }],
      lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      utun4: [
        { address: "10.8.0.6", family: "IPv4", internal: false },
        { address: "fe80::1", family: "IPv6", internal: false },
      ],
    });
    assert.deepStrictEqual([...addresses], ["10.8.0.6"]);
  });
});

const registration = (
  status: ElectronLoginItems.LoginItemStatus,
  options: { readonly inApplications?: boolean; readonly registered?: string[] } = {},
) =>
  VpnPorts.helperRegistrationLayer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ElectronLoginItems.ElectronLoginItems, {
          daemonStatus: () => Effect.succeed(status),
          registerDaemon: (serviceName) =>
            Effect.sync(() => {
              options.registered?.push(serviceName);
              return "enabled" as const;
            }),
          unregisterDaemon: (serviceName) =>
            Effect.sync(() => void options.registered?.push(`unregister ${serviceName}`)),
          runsFromApplications: Effect.succeed(options.inApplications ?? true),
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- helper registration only needs the shell to open System Settings; the other shell calls are unused here.
        Layer.succeed(ElectronShell.ElectronShell, {
          openExternal: () => Effect.succeed(true),
          openSystemSettings: () => Effect.succeed(true),
          copyText: () => Effect.void,
          showItemInFolder: () => Effect.void,
        }),
      ),
    ),
  );

describe("VpnHelperRegistration", () => {
  it.effect("maps what macOS reports to the contract's helper status", () =>
    Effect.gen(function* () {
      const read = (status: ElectronLoginItems.LoginItemStatus) =>
        Effect.gen(function* () {
          const port = yield* VpnPorts.VpnHelperRegistration;
          return yield* port.status;
        }).pipe(Effect.provide(registration(status)));
      assert.equal(yield* read("enabled"), "approved");
      assert.equal(yield* read("requires-approval"), "approval-pending");
      assert.equal(yield* read("not-registered"), "not-installed");
      assert.equal(yield* read("not-found"), "not-installed");
    }),
  );

  it.effect("#1003/AC-2 registers from /Applications and reports the status afterwards", () => {
    const registered: string[] = [];
    return Effect.gen(function* () {
      const port = yield* VpnPorts.VpnHelperRegistration;
      assert.equal(yield* port.register, "approved");
      assert.deepStrictEqual(registered, ["technology.ahrena.code.vpn-helper.plist"]);
    }).pipe(Effect.provide(registration("not-registered", { registered })));
  });

  it.effect("#1003/AC-2 never registers the helper from a copy outside /Applications", () => {
    const registered: string[] = [];
    return Effect.gen(function* () {
      const port = yield* VpnPorts.VpnHelperRegistration;
      assert.equal(yield* port.status, "outside-applications");
      assert.equal(yield* port.register, "outside-applications");
      assert.deepStrictEqual(registered, []);
    }).pipe(Effect.provide(registration("enabled", { inApplications: false, registered })));
  });
});

describe("helperRenewal", () => {
  const renewal = (helperVersion: string | undefined, tunnelUp: boolean) =>
    VpnPorts.helperRenewal({ appVersion: "0.14.0", helperVersion, tunnelUp });

  it("#1016/AC-2 keeps a helper of the app's own version, tunnel up or not", () => {
    assert.equal(renewal("0.14.0", false), "keep");
    assert.equal(renewal("0.14.0", true), "keep");
  });

  it("#1016/AC-2 registers again a helper of another version, or of none, when no tunnel is up", () => {
    assert.equal(renewal("0.12.0", false), "reregister");
    assert.equal(renewal(undefined, false), "reregister");
  });

  it("#1016/AC-2 waits for the tunnel to end before replacing a helper of another version", () => {
    assert.equal(renewal("0.12.0", true), "wait");
    assert.equal(renewal(undefined, true), "wait");
  });
});

describe("VpnHelperRegistration.reregister", () => {
  it.effect("#1016/AC-2 unregisters the helper, then registers it from this app's bundle", () => {
    const registered: string[] = [];
    return Effect.gen(function* () {
      const port = yield* VpnPorts.VpnHelperRegistration;
      assert.equal(yield* port.reregister, "approved");
      assert.deepStrictEqual(registered, [
        "unregister technology.ahrena.code.vpn-helper.plist",
        "technology.ahrena.code.vpn-helper.plist",
      ]);
    }).pipe(Effect.provide(registration("enabled", { registered })));
  });

  it.effect("never touches the registration from a copy outside /Applications", () => {
    const registered: string[] = [];
    return Effect.gen(function* () {
      const port = yield* VpnPorts.VpnHelperRegistration;
      assert.equal(yield* port.reregister, "outside-applications");
      assert.deepStrictEqual(registered, []);
    }).pipe(Effect.provide(registration("enabled", { inApplications: false, registered })));
  });
});

describe("VpnFederatedSignIn", () => {
  it.effect("is unavailable in the layer a test or a platform without the flow uses", () =>
    Effect.gen(function* () {
      const port = yield* VpnPorts.VpnFederatedSignIn;
      const result = yield* port.run({ profileId: "atlas", challenge: null }).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
    }).pipe(Effect.provide(VpnPorts.federatedUnavailableLayer)),
  );
});
