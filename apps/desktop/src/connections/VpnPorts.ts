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

/** How a browser sign-in ends without an answer. Cancel is an interruption, not one of these. */
export const VpnFederatedSignInFailure = Schema.Literals([
  "unavailable",
  "port_busy",
  "timed_out",
  "refused",
]);
export type VpnFederatedSignInFailure = typeof VpnFederatedSignInFailure.Type;

export class VpnFederatedSignInError extends Schema.TaggedError<VpnFederatedSignInError>()(
  "VpnFederatedSignInError",
  { reason: VpnFederatedSignInFailure },
) {
  override get message() {
    return "The federated sign-in did not complete.";
  }
}

/**
 * The browser sign-in of a federated (SAML) profile. It gets the helper's challenge text (where to
 * sign in) and returns the response the helper answers its dynamic challenge with. The challenge
 * holds the identity provider's URL, so it travels redacted; the answer does too.
 */
export class VpnFederatedSignIn extends Context.Service<
  VpnFederatedSignIn,
  {
    readonly run: (input: {
      readonly profileId: string;
      readonly challenge: Redacted.Redacted<string> | null;
    }) => Effect.Effect<Redacted.Redacted<string>, VpnFederatedSignInError>;
  }
>()("@t3tools/desktop/connections/VpnPorts/VpnFederatedSignIn") {}

export const federatedUnavailableLayer = Layer.succeed(VpnFederatedSignIn, {
  run: Effect.fn("VpnFederatedSignIn.run")(() =>
    Effect.fail(new VpnFederatedSignInError({ reason: "unavailable" })),
  ),
});

const VPN_HELPER_SERVICE_NAME = "technology.ahrena.code.vpn-helper.plist";

/**
 * Whether macOS has approved the privileged helper, and how the person is asked to. Only the app
 * installed in /Applications reads or registers it: a test copy elsewhere must never replace the
 * helper the installed app relies on, nor connect through it.
 */
export class VpnHelperRegistration extends Context.Service<
  VpnHelperRegistration,
  {
    readonly status: Effect.Effect<DesktopVpnHelperStatus>;
    readonly register: Effect.Effect<DesktopVpnHelperStatus>;
    /** Unregisters the helper another copy or version registered, then registers this app's own. */
    readonly reregister: Effect.Effect<DesktopVpnHelperStatus>;
    readonly openSettings: Effect.Effect<void>;
  }
>()("@t3tools/desktop/connections/VpnPorts/VpnHelperRegistration") {}

/**
 * What the app does about the running helper: one of another version, or one that names none, is
 * registered again from this app's bundle, but never while its tunnel is up.
 */
export type HelperRenewal = "keep" | "reregister" | "wait";

export const helperRenewal = (input: {
  readonly appVersion: string;
  readonly helperVersion: string | undefined;
  readonly tunnelUp: boolean;
}): HelperRenewal => {
  if (input.helperVersion === input.appVersion) return "keep";
  return input.tunnelUp ? "wait" : "reregister";
};

const toHelperStatus = (status: ElectronLoginItems.LoginItemStatus): DesktopVpnHelperStatus => {
  if (status === "enabled") return "approved";
  return status === "requires-approval" ? "approval-pending" : "not-installed";
};

export const helperRegistrationLayer = Layer.effect(
  VpnHelperRegistration,
  Effect.gen(function* () {
    const items = yield* ElectronLoginItems.ElectronLoginItems;
    const shell = yield* ElectronShell.ElectronShell;
    const installed = (
      read: Effect.Effect<DesktopVpnHelperStatus>,
    ): Effect.Effect<DesktopVpnHelperStatus> =>
      Effect.flatMap(items.runsFromApplications, (inside) =>
        inside ? read : Effect.succeed<DesktopVpnHelperStatus>("outside-applications"),
      );
    return VpnHelperRegistration.of({
      status: installed(
        items.daemonStatus(VPN_HELPER_SERVICE_NAME).pipe(Effect.map(toHelperStatus)),
      ),
      register: installed(
        items.registerDaemon(VPN_HELPER_SERVICE_NAME).pipe(Effect.map(toHelperStatus)),
      ),
      reregister: installed(
        items
          .unregisterDaemon(VPN_HELPER_SERVICE_NAME)
          .pipe(
            Effect.andThen(items.registerDaemon(VPN_HELPER_SERVICE_NAME)),
            Effect.map(toHelperStatus),
          ),
      ),
      openSettings: shell.openSystemSettings("login-items").pipe(Effect.asVoid),
    });
  }),
);
