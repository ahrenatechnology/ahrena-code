import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

/** Fields on each side of a report's logins, so a long text keeps one whichever end it keeps. */
const REPORT_FIELD = /hourStartedAt|unattributed/;
/** Text to carry between chunks so that a field split across two is still found. */
export const GITHUB_QUOTA_REPORT_CARRY_CHARS = "hourStartedAt".length - 1;

export const holdsGitHubQuotaReport = (text: string): boolean => REPORT_FIELD.test(text);

/**
 * Whether a stored call may be `github_quota`: a provider can name it only in a shell command or a
 * script, so any mention counts. ACP agents can also store the report under another call's name, so
 * the report's own fields count too. A command with no text cannot be told apart from it.
 */
export function mayHoldGitHubLogins(item: OrchestrationV2TurnItem): boolean {
  if (item.type === "command_execution" && item.input.trim() === "") return true;
  const call = JSON.stringify([
    "toolName" in item ? item.toolName : null,
    "input" in item ? item.input : null,
  ]);
  const output = JSON.stringify("output" in item ? item.output : null);
  return call.includes("github_quota") || holdsGitHubQuotaReport(output ?? "");
}

/**
 * A stored `github_quota` result names logins, which only the local app and the thread's own agent
 * may see. Every other read of a stored item goes through this.
 */
export function withoutGitHubQuotaOutput(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (!("output" in item) || !mayHoldGitHubLogins(item)) return item;
  const { output: _output, ...withoutOutput } = item;
  return withoutOutput;
}
