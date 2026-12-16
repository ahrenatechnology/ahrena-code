import { WS_METHODS } from "@t3tools/contracts";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

/** One read per call, never cached: the sheet's Refresh and every open must see the file as it is now. */
export const providerEffectiveSettingsRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:provider-settings:effective",
  tag: WS_METHODS.serverGetProviderEffectiveSettings,
});
