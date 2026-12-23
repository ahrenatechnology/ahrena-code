import { MessageId, type OrchestrationV2ProviderFailure, type ThreadId } from "@t3tools/contracts";

/**
 * A delegated child is born once more, silently, when its workspace preparation or its first turn
 * fails in a way another attempt can fix. Never more: the preparation item and the relaunch
 * message record the attempt, so a restart cannot grant a third.
 */

/** How the preparation item records the attempt that was retried. */
export const PREPARATION_RETRY_OUTPUT_PREFIX = "First attempt failed: ";

export const birthRelaunchMessageId = (childThreadId: ThreadId): MessageId =>
  MessageId.make(`message:delegation-birth-retry:${childThreadId}`);

export const bothAttemptsFailed = (first: string, second: string): string =>
  `Both launch attempts failed.\nAttempt 1: ${first}\nAttempt 2: ${second}`;

/** False for the failures a second turn would only repeat. */
export function isRetryableTurnFailure(failure: OrchestrationV2ProviderFailure): boolean {
  return (
    failure.retryable !== false &&
    failure.class !== "usage_limit" &&
    failure.class !== "permission_error" &&
    failure.class !== "validation_error"
  );
}
