import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

export type ThreadTagChange = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tag: string;
  readonly tagged: boolean;
};

export type ThreadTagSaveResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: unknown };

export type SendThreadTagChange = (change: ThreadTagChange) => Promise<ThreadTagSaveResult>;

/** Sends one change. A failure is logged as named fields, never as what the failure said. */
export async function sendThreadTagChange(
  send: SendThreadTagChange,
  change: ThreadTagChange,
): Promise<ThreadTagSaveResult> {
  const result = await send(change);
  if (!result.ok) {
    console.warn("Failed to update thread tags.", {
      operation: "thread-tags-update",
      environmentId: change.environmentId,
      threadId: change.threadId,
      ...safeErrorLogAttributes(result.error),
    });
  }
  return result;
}

/** A save that failed. What the server said stays; an interrupt has nothing to say. */
export function threadTagSaveResult(
  result: AtomCommandResult<unknown, unknown>,
): ThreadTagSaveResult {
  if (result._tag !== "Failure") return { ok: true };
  // A dropped connection interrupts the command; its text is English machinery, not a message.
  return {
    ok: false,
    error: isAtomCommandInterrupted(result) ? undefined : squashAtomCommandFailure(result),
  };
}
