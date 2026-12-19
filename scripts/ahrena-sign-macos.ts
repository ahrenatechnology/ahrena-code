import { sign, type SignOptions } from "@electron/osx-sign";

import { vpnEngineSigningIdentifier } from "./lib/vpn-engine.ts";

/**
 * electron-builder's `mac.sign` hook: the stock signer, except for the VPN engine binaries.
 * native/vpn-engine/build.sh signs those first (hardened runtime, no entitlements, fixed identifier)
 * because the VPN helper pins their cdhash; re-signing here would change it.
 */
export default async function signAppKeepingVpnEngine(options: SignOptions): Promise<void> {
  const ignore = options.ignore;
  const isEngineBinary = (filePath: string) => vpnEngineSigningIdentifier(filePath) !== undefined;
  await sign({
    ...options,
    ignore: (filePath: string) =>
      isEngineBinary(filePath) || (typeof ignore === "function" ? ignore(filePath) : false),
  });
}
