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
  "Auto ran commands, file changes or other tools itself instead of handing the work to a specialist. Their effects, for example a message or comment already sent, may already exist. Check them before the request is repeated.";

export const AUTO_COORDINATION_NO_ACTION_INSTRUCTION =
  "You may only report this task's status from what you already have. You must not run commands, change files, or send messages or comments yourself. If the request asks for any action, send it to this task's specialist with ahrena_thread_send; use delegate_task only for new work that no existing specialist task covers.";

export const AUTO_COORDINATION_HELD_NO_ACTION_INSTRUCTION =
  "You may only report this task's status and its blocker from what you already have. You must not run commands, change files, or send messages or comments yourself, and you must not send this request to this task's specialist while its runtime request is pending or refused. Use delegate_task only for new work that no existing specialist task covers.";

export const AUTO_COORDINATION_TOPICS_NO_ACTION_INSTRUCTION =
  "For the topic on the block's first line you may only report this task's status from what you already have; you must not run commands, change files, or send messages or comments yourself. If that topic asks for any action, send it to this task's specialist with ahrena_thread_send; this is the only routing that topic gets, and delegate_task is only for new work that no existing specialist task covers. This limit does not apply to the remaining topics: route each of them as the block says.";

export const AUTO_COORDINATION_HELD_TOPICS_NO_ACTION_INSTRUCTION =
  "For the topic on the block's first line you may only report this task's status and its blocker from what you already have; you must not run commands, change files, or send messages or comments yourself, and you must not send that topic to this task's specialist while its runtime request is pending or refused. Use delegate_task only for new work that no existing specialist task covers. This limit does not apply to the remaining topics: route each of them as the block says.";

export const AUTO_ADMINISTRATIVE_TOPICS_COORDINATION_CONTEXT =
  "The runtime recorded administrative coordination for the topic on the block's first line. There is no selected specialist task and no specialist work was accepted. Answer that topic here as an administrative request only; ask for clarification only if that topic itself needs substantive work. For that topic, you must not run commands, change files, or send messages or comments yourself. This limit does not apply to the remaining topics: route each of them as the block says.";

export const AUTO_ANSWER_REFUSAL =
  "The runtime recorded a direct answer for this request, and under it sends, replies and writes through connectors, and writing more than one file, are refused. If the user asked for this action, hand it to a specialist with delegate_task instead of doing it here.";

// Verbs of a connector tool name that send, reply or change something outside this thread.
const CONNECTOR_WRITE_VERBS = new Set([
  "send",
  "reply",
  "post",
  "create",
  "update",
  "write",
  "delete",
  "remove",
  "edit",
  "comment",
  "forward",
  "merge",
  "publish",
  "upload",
  "push",
  "schedule",
]);

const FILE_WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

function isConnectorWrite(toolName: string): boolean {
  if (!toolName.startsWith("mcp__") || resolveAhrenaMcpToolName(toolName) !== null) return false;
  const tool = toolName.split("__").slice(2).join("__");
  return tool
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((token) => CONNECTOR_WRITE_VERBS.has(token));
}

// One guard per turn recorded as `answer`: a lookup may write one file, never send or write more.
export function makeAutoAnswerGuard(): (toolName: string, toolInput: unknown) => string | null {
  const writtenFiles = new Set<string>();
  return (toolName, toolInput) => {
    if (isConnectorWrite(toolName)) return AUTO_ANSWER_REFUSAL;
    if (!FILE_WRITE_TOOLS.has(toolName)) return null;
    const fields = (typeof toolInput === "object" && toolInput !== null ? toolInput : {}) as Record<
      string,
      unknown
    >;
    writtenFiles.add(String(fields.file_path ?? fields.notebook_path ?? ""));
    return writtenFiles.size > 1 ? AUTO_ANSWER_REFUSAL : null;
  };
}

export function autoAnswerGuardFor(
  interaction: OrchestrationV2Run["autoSpecialistInteraction"],
  requestId: string,
): ReturnType<typeof makeAutoAnswerGuard> | undefined {
  const decision = interaction?.runtimeDecision;
  return decision?.requestId === requestId && decision.action === "answer"
    ? makeAutoAnswerGuard()
    : undefined;
}
