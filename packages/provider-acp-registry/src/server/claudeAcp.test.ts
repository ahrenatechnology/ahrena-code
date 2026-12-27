import { describe, expect, it } from "vite-plus/test";

import { extractClaudeSubagentUpdate } from "./claudeAcp.ts";

describe("extractClaudeSubagentUpdate", () => {
  // The launch is reported after the child started, so it cannot be refused; Ahrena Code registers
  // no Ahrena agent type with this provider, and nothing read here gives the child a role.
  it("#818/AC-8 #818/AC-7 reads no role from a Claude ACP spawn", () => {
    expect(
      extractClaudeSubagentUpdate({
        toolCallId: "call-1",
        status: "completed",
        data: {
          name: "Agent",
          rawInput: { subagent_type: "athena", prompt: "Plan it" },
        },
      }),
    ).toEqual({
      nativeTaskId: "call-1",
      childSessionId: null,
      prompt: "Plan it",
      title: null,
      model: null,
      status: "completed",
      result: null,
    });
  });
});
