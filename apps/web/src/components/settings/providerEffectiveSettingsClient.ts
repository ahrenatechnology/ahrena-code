import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";

import type { ReadOutcome } from "./ProviderEffectiveSettings.logic";

/**
 * The seam the contract layer fills with `WS_METHODS.serverGetProviderEffectiveSettings`, mapping
 * its failure through `readFailureReason`. Until then every read reports the environment as not reached.
 */
export function providerEffectiveSettingsReader(
  _environmentId: EnvironmentId,
): (instanceId: ProviderInstanceId) => Promise<ReadOutcome> {
  return () => Promise.resolve({ _tag: "Unreachable", reason: "failed" });
}
