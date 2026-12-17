import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts";

/**
 * A report replaces the stored one whole, so a breakdown never rides on newer totals. A report
 * stamped before the stored one is a late arrival: it must not erase the later summary's breakdown.
 */
export function mergeProviderTurnTokenUsage(
  current: OrchestrationV2ProviderTurnTokenUsage | undefined,
  next: OrchestrationV2ProviderTurnTokenUsage | undefined,
): OrchestrationV2ProviderTurnTokenUsage | undefined {
  if (next === undefined) return current;
  if (current === undefined) return next;
  return Date.parse(next.updatedAt) < Date.parse(current.updatedAt) ? current : next;
}
