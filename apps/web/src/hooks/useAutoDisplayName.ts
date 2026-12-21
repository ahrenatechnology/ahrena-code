import { resolveAutoDisplayName, type EnvironmentId } from "@t3tools/contracts";

import { useEnvironmentSettings } from "./useSettings";

/** The name Auto shows on the surfaces of the environment that owns the chat. */
export function useAutoDisplayName(environmentId: EnvironmentId): string {
  return useEnvironmentSettings(environmentId, resolveAutoDisplayName);
}
