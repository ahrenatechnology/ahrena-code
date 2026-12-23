import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { unwrapT3ToolCallProxy } from "@t3tools/provider-acp/server/runtimeModel";
import { resolveAhrenaMcpToolName } from "@t3tools/shared/t3McpToolPresentation";
import * as Predicate from "effect/Predicate";

/**
 * A stored `github_quota` result names logins, which only the local app and the thread's own agent
 * may see. Every other read of a stored item goes through this.
 */
export function withoutGitHubQuotaOutput(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type !== "dynamic_tool") return item;
  // A provider may store a deferred `tool_call`, which names the tool only in its input.
  const { tool } = unwrapT3ToolCallProxy(
    { server: "ahrena-code", tool: "tool_call" },
    Predicate.isObject(item.input) ? item.input : undefined,
  );
  const isQuotaCall = [item.toolName, tool].some(
    (name) => name != null && resolveAhrenaMcpToolName(name) === "github_quota",
  );
  if (!isQuotaCall) return item;
  const { output: _output, ...withoutOutput } = item;
  return withoutOutput;
}
