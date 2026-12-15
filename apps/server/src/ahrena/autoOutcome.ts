import type { OrchestrationV2Run, OrchestrationV2TurnItem } from "@t3tools/contracts";
import { resolveAhrenaMcpToolName } from "@t3tools/shared/t3McpToolPresentation";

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
    return action === "answer" || action === "consult" || action === "blocked"
      ? allowCoordination
      : true;
  }
  return allowCoordination && interaction.resolution === "coordination";
}

// The check runs after the turn, so it cannot prevent a tool call; it can only mislabel a turn
// whose request is being handled. A turn whose request was answered directly, or handed to a
// specialist task the runtime accepted (delegate or continue), is not failed for the
// coordinator's own tool use. Consult and blocked decisions keep the stricter rule.
export function autoInteractionPermitsCoordinatorWork(
  interaction: OrchestrationV2Run["autoSpecialistInteraction"],
  requestId: string,
): boolean {
  const decision = interaction?.runtimeDecision;
  if (decision === undefined || decision.requestId !== requestId) return false;
  return (
    decision.action === "answer" || decision.action === "delegate" || decision.action === "continue"
  );
}

export const AUTO_COORDINATION_ACTION_TYPES = [
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
] as const;

// Provider-native tool discovery, the one coordination tool the app's own server does not serve.
const NATIVE_TOOL_SEARCH = new Set(["toolsearch", "tool_search"]);

const isCoordinationTool = (name: string): boolean =>
  NATIVE_TOOL_SEARCH.has(name.toLowerCase()) || resolveAhrenaMcpToolName(name) !== null;

// `tool_call` relays one of the app's tools by name, so the target decides.
function isProxiedCoordinationTool(input: unknown): boolean {
  if (typeof input !== "object" || input === null) return false;
  const fields = input as Record<string, unknown>;
  const target = fields.name ?? fields.toolName ?? fields.tool_name ?? fields.tool;
  return typeof target === "string" && isCoordinationTool(target);
}

// Server-owned items (workspace preparation, notices) carry no native ref; only the
// coordinator's provider stamps one, so only its items can be work it did itself.
export function isAutoSpecialistAction(item: OrchestrationV2TurnItem): boolean {
  if (item.nativeItemRef === null) return false;
  if (item.type !== "dynamic_tool")
    return (
      item.type === "command_execution" ||
      item.type === "file_change" ||
      item.type === "file_search" ||
      item.type === "web_search"
    );
  if (item.toolName == null) return true;
  if (resolveAhrenaMcpToolName(item.toolName) === "tool_call")
    return !isProxiedCoordinationTool(item.input);
  return !isCoordinationTool(item.toolName);
}

export const AUTO_SPECIALIST_WORK_FAILURE_MESSAGE =
  "Auto ran commands, file changes or other tools itself instead of delegating the work to a specialist. The request remains unresolved.";
