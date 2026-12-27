import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadInUseRetryTurn,
  type ThreadInUseRetry,
} from "@t3tools/client-runtime/state/thread-in-use";
import { msg, useMessages } from "gt-react";

import { newMessageId } from "~/lib/utils";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";

/** Sends the failed turn's message again, which starts it once the conversation is free. */
export function useThreadInUseRetry(
  thread: EnvironmentThreadShell | undefined,
  retry: ThreadInUseRetry | null,
): (() => Promise<void>) | null {
  const m = useMessages();
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  if (thread === undefined || retry === null) return null;
  return async () => {
    const result = await startThreadTurn({
      environmentId: thread.environmentId,
      input: threadInUseRetryTurn(thread, retry, newMessageId()),
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: m(msg("Could not resume thread.")) });
    }
  };
}
