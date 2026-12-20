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

const registration = (status: ElectronLoginItems.LoginItemStatus) =>
  VpnPorts.helperRegistrationLayer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ElectronLoginItems.ElectronLoginItems, {
          daemonStatus: () => Effect.succeed(status),
          registerDaemon: () => Effect.succeed("enabled" as const),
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

  it.effect("registers and reports the status afterwards", () =>
    Effect.gen(function* () {
      const port = yield* VpnPorts.VpnHelperRegistration;
      assert.equal(yield* port.register, "approved");
    }).pipe(Effect.provide(registration("not-registered"))),
  );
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
