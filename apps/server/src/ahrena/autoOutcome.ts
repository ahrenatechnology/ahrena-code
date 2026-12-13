import { derive } from "@t3tools/provider-core/server/IdAllocator";
import type {
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  ProviderDriverKind,
} from "@t3tools/contracts";

export function autoInteractionAllowsCompletion(
  interaction: OrchestrationV2Run["autoSpecialistInteraction"],
  allowCoordination = true,
): boolean {
  if (interaction === undefined) return false;
  if (interaction.workPending === true)
    return allowCoordination && interaction.resolution === "blocked";
  if (
    interaction.kind === "handoff" ||
    interaction.kind === "followup" ||
    interaction.kind === "result"
  )
    return true;
  if (interaction.runtimeDecision !== undefined) {
    const action = interaction.runtimeDecision.action;
    return action === "consult" || action === "blocked" ? allowCoordination : true;
  }
  return allowCoordination && interaction.resolution === "coordination";
}

export const AUTO_COORDINATION_ACTION_TYPES = [
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
] as const;

const coordinationTools = new Set([
  "orchestrator_capabilities",
  "task_status",
  "delegate_task",
  "task_cancel",
  "ahrena_thread_read",
  "ahrena_thread_list",
  "ahrena_thread_send",
  "t3_thread_read",
  "t3_thread_list",
  "t3_thread_send",
  "tool_search",
  "toolsearch",
]);

export function isAutoSpecialistAction(item: OrchestrationV2TurnItem): boolean {
  if (item.type !== "dynamic_tool")
    return (
      item.type === "command_execution" ||
      item.type === "file_change" ||
      item.type === "file_search" ||
      item.type === "web_search"
    );
  const tool = item.toolName?.split(/[./]/).at(-1)?.split("__").at(-1)?.toLowerCase();
  if (tool === "tool_call" && typeof item.input === "object" && item.input !== null) {
    const input = item.input as Record<string, unknown>;
    const target = input.name ?? input.toolName ?? input.tool_name ?? input.tool;
    return (
      typeof target !== "string" ||
      !coordinationTools.has(
        target.split(/[./]/).at(-1)?.split("__").at(-1)?.toLowerCase() ?? target,
      )
    );
  }
  return tool === undefined || !coordinationTools.has(tool);
}

// Only the server-owned, effect-free preparation is coordination; titles are not evidence.
export function isAutoLocalWorkspacePreparation(
  item: OrchestrationV2TurnItem,
  run: Pick<OrchestrationV2Run, "id" | "threadId" | "rootNodeId" | "providerThreadId"> | undefined,
  driver: ProviderDriverKind | undefined,
): boolean {
  return (
    run !== undefined &&
    driver !== undefined &&
    run.rootNodeId !== null &&
    run.providerThreadId !== null &&
    item.id ===
      derive.turnItemFromProviderItem({
        driver,
        nativeItemId: `workspace-preparation:${run.id}`,
      }) &&
    item.type === "command_execution" &&
    item.workspacePreparation === "local_ready" &&
    item.threadId === run.threadId &&
    item.runId === run.id &&
    item.nodeId === run.rootNodeId &&
    item.providerThreadId === run.providerThreadId &&
    item.providerTurnId === null &&
    item.nativeItemRef === null &&
    item.status === "completed" &&
    item.completedAt !== null &&
    item.exitCode === 0
  );
}
