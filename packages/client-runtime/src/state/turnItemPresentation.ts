import { msg, mFallback, type M } from "gt-i18n";
import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";

import type { ThreadStructureTurnItem } from "./models.ts";

const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";

export function turnItemIsWorkspacePreparation(item: OrchestrationV2TurnItem): boolean {
  return (
    (item.type === "command_execution" && item.input === WORKSPACE_PREPARATION_INPUT) ||
    (item.status === "cancelled" &&
      (item.type === "run_interrupt_request" ||
        item.type === "run_interrupt_result" ||
        (item.type === "error" &&
          item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE)))
  );
}

/** A reply the provider withdrew after a retry replaced it; it has nothing to show. */
export function turnItemIsWithdrawnReply(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "assistant_message" &&
    item.status === "cancelled" &&
    item.text.length === 0 &&
    !item.attachments?.length
  );
}

export function workspacePreparationRetryRunIds(
  runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "status" | "startedAt" | "workspacePreparation">
  >,
  items: ReadonlyArray<ThreadStructureTurnItem>,
): ReadonlySet<OrchestrationV2Run["id"]> {
  const stoppedRuns = new Map<OrchestrationV2Run["id"], "failed" | "interrupted">();
  for (const run of runs) {
    if (run.workspacePreparation === undefined) continue;
    if (
      run.status === "failed" ||
      (run.status === "interrupted" &&
        run.startedAt === null &&
        run.workspacePreparation.type === "worktree")
    ) {
      stoppedRuns.set(run.id, run.status);
    }
  }
  const retryable = new Set<OrchestrationV2Run["id"]>();
  if (stoppedRuns.size === 0) return retryable;
  for (const item of items) {
    if (item.runId === null) continue;
    const runStatus = stoppedRuns.get(item.runId);
    if (
      (runStatus === "failed" &&
        item.type === "error" &&
        item.status === "failed" &&
        item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE) ||
      (runStatus === "interrupted" &&
        item.type === "command_execution" &&
        item.input === WORKSPACE_PREPARATION_INPUT &&
        item.status === "interrupted")
    ) {
      retryable.add(item.runId);
    }
  }
  return retryable;
}

/** Older servers persisted recovery instructions as ordinary server-authored messages. */
export function presentAutoRecoveryItem(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (
    item.type !== "user_message" ||
    item.createdBy !== "agent" ||
    item.creationSource !== "server" ||
    !item.messageId.startsWith("auto-delegation-recovery:")
  )
    return item;
  return {
    ...item,
    type: "notification",
    source: { kind: "system" },
    outcome: "updated",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Match the server-authored notification for legacy stored messages.
    summary: "Auto recovery check",
    detail: item.text,
    ...(item.textOmitted === true ? { detailTruncated: true } : {}),
  };
}

export function autoRecoveryLabel(summary: string, resolve: M = mFallback): string {
  switch (summary) {
    case "Auto recovery check":
      return resolve(msg("Auto recovery check"));
    case "Auto recovery stopped":
      return resolve(msg("Auto recovery stopped"));
    case "Auto recovery: request still unresolved":
      return resolve(msg("Auto recovery: request still unresolved"));
    case "Auto recovery: request returned to specialist":
      return resolve(msg("Auto recovery: request returned to specialist"));
    case "Auto recovery: specialist result received":
      return resolve(msg("Auto recovery: specialist result received"));
    case "Auto recovery: coordination completed":
      return resolve(msg("Auto recovery: coordination completed"));
    default:
      return summary;
  }
}
