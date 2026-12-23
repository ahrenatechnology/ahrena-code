import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

/**
 * Whether a stored call may be `github_quota`: a provider can name it only in a shell command or a
 * script, so any mention counts. ACP agents can also store the report under another call's name, so
 * the report's own fields count too: one on each side of the logins, as a long text keeps one end.
 */
export function mentionsGitHubQuota(item: OrchestrationV2TurnItem): boolean {
  const call = JSON.stringify([
    "toolName" in item ? item.toolName : null,
    "input" in item ? item.input : null,
  ]);
  const output = JSON.stringify("output" in item ? item.output : null);
  return call.includes("github_quota") || /hourStartedAt|unattributed/.test(output);
}

/**
 * A stored `github_quota` result names logins, which only the local app and the thread's own agent
 * may see. Every other read of a stored item goes through this.
 */
export function withoutGitHubQuotaOutput(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (!("output" in item) || !mentionsGitHubQuota(item)) return item;
  const { output: _output, ...withoutOutput } = item;
  return withoutOutput;
}
