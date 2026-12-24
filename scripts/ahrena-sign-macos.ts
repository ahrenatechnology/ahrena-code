import { sign, type SignOptions } from "@electron/osx-sign";

import { vpnEngineSigningIdentifier } from "./lib/vpn-engine.ts";
import { vpnHelperSigningIdentifier } from "./lib/vpn-helper.ts";

/**
 * electron-builder's `mac.sign` hook: the stock signer, except for the VPN engine, helper and client.
 * native/vpn-engine/build.sh and native/vpn-helper/build-release.sh sign those first (hardened
 * runtime, no entitlements, fixed identifier) because the helper pins their cdhash; re-signing here
 * would change it, and would give the client the app's entitlements, which the helper refuses.
 */
export default async function signAppKeepingVpnEngine(options: SignOptions): Promise<void> {
  const ignore = options.ignore;
  const isPreSigned = (filePath: string) =>
    /\/Contents\/Resources\/ai-memory\/3\.7\.3\/darwin-(arm64|x64)\/ai-memory$/.test(filePath) ||
    vpnEngineSigningIdentifier(filePath) !== undefined ||
    vpnHelperSigningIdentifier(filePath) !== undefined;
  await sign({
    ...options,
    ignore: (filePath: string) =>
      isPreSigned(filePath) || (typeof ignore === "function" ? ignore(filePath) : false),
  });
}
