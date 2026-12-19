// @effect-diagnostics nodeBuiltinImport:off - Reads the tunnel interface the VPN engine created.
import * as NodeOS from "node:os";
import type { DesktopVpnHelperStatus } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as ElectronLoginItems from "../electron/ElectronLoginItems.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";

/** Reads the addresses on the machine's tunnel interfaces, so the app can tell which one is new. */
export class VpnTunnelProbe extends Context.Service<
  VpnTunnelProbe,
  { readonly addresses: Effect.Effect<ReadonlySet<string>> }
>()("@t3tools/desktop/connections/VpnPorts/VpnTunnelProbe") {}

interface InterfaceAddress {
  readonly address: string;
  readonly family: string;
  readonly internal: boolean;
}

export function tunnelAddresses(
  interfaces: Readonly<Record<string, ReadonlyArray<InterfaceAddress> | undefined>>,
): ReadonlySet<string> {
  const found = new Set<string>();
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!name.startsWith("utun")) continue;
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) found.add(entry.address);
    }
  }
  return found;
}

export const tunnelProbeLayer = Layer.succeed(VpnTunnelProbe, {
  addresses: Effect.sync(() => tunnelAddresses(NodeOS.networkInterfaces())),
});

export class VpnFederatedUnavailable extends Schema.TaggedError<VpnFederatedUnavailable>()(
  "VpnFederatedUnavailable",
  {},
) {
  override get message() {
    return "The federated sign-in is not available.";
  }
}

/**
 * The browser sign-in of a federated (SAML) profile. It gets the helper's challenge text (where to
 * sign in) and returns the response the helper answers its dynamic challenge with. It is not built yet:
 * until it is, the port fails, and the module reports `federated_unavailable`.
 */
export class VpnFederatedSignIn extends Context.Service<
  VpnFederatedSignIn,
  {
    readonly run: (input: {
      readonly profileId: string;
      readonly challenge: string | null;
    }) => Effect.Effect<Redacted.Redacted<string>, VpnFederatedUnavailable>;
  }
>()("@t3tools/desktop/connections/VpnPorts/VpnFederatedSignIn") {}

export const federatedUnavailableLayer = Layer.succeed(VpnFederatedSignIn, {
  run: Effect.fn("VpnFederatedSignIn.run")(() => Effect.fail(new VpnFederatedUnavailable())),
});

export const VPN_HELPER_SERVICE_NAME = "technology.ahrena.code.vpn-helper.plist";

/** Whether macOS has approved the privileged helper, and how the person is asked to. */
export class VpnHelperRegistration extends Context.Service<
  VpnHelperRegistration,
  {
    readonly status: Effect.Effect<DesktopVpnHelperStatus>;
    readonly register: Effect.Effect<DesktopVpnHelperStatus>;
    readonly openSettings: Effect.Effect<void>;
  }
>()("@t3tools/desktop/connections/VpnPorts/VpnHelperRegistration") {}

const toHelperStatus = (status: ElectronLoginItems.LoginItemStatus): DesktopVpnHelperStatus => {
  if (status === "enabled") return "approved";
  return status === "requires-approval" ? "approval-pending" : "not-installed";
};

export const helperRegistrationLayer = Layer.effect(
  VpnHelperRegistration,
  Effect.gen(function* () {
    const items = yield* ElectronLoginItems.ElectronLoginItems;
    const shell = yield* ElectronShell.ElectronShell;
    return VpnHelperRegistration.of({
      status: items.daemonStatus(VPN_HELPER_SERVICE_NAME).pipe(Effect.map(toHelperStatus)),
      register: items.registerDaemon(VPN_HELPER_SERVICE_NAME).pipe(Effect.map(toHelperStatus)),
      openSettings: shell.openSystemSettings("login-items").pipe(Effect.asVoid),
    });
  }),
);
