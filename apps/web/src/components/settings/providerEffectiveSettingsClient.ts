import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";

import type { ReadOutcome } from "./ProviderEffectiveSettings.logic";
import type { SaveRequest } from "./useProviderEffectiveSettings";

/**
 * The read seam the contract layer fills with `WS_METHODS.serverGetProviderEffectiveSettings`,
 * mapping its failure through `readFailureReason`. Until then every read reports the environment as not reached.
 */
export function providerEffectiveSettingsReader(
  _environmentId: EnvironmentId,
): (instanceId: ProviderInstanceId) => Promise<ReadOutcome> {
  return () => Promise.resolve({ _tag: "Unreachable", reason: "failed" });
}

/**
 * The save seam the contract layer fills with the provider-instance upsert: it resolves `true` only
 * when the app setting was stored, and logs a failure as named fields, never the provider's text.
 * Until then every save fails closed, so the row shows the failure the wireframe draws.
 */
export function providerEffectiveSettingsWriter(
  _environmentId: EnvironmentId,
): (request: SaveRequest) => Promise<boolean> {
  return () => Promise.resolve(false);
}
