import { describe, expect, it } from "vite-plus/test";

import { extractDevinSubagentUpdate } from "./devinAcp.ts";

describe("extractDevinSubagentUpdate", () => {
  // The launch is reported after the child started, so it cannot be refused; Ahrena Code registers
  // no Ahrena agent type with this provider, and nothing read here gives the child a role.
  it("#818/AC-8 #818/AC-7 reads no role from a Devin spawn", () => {
    expect(
      extractDevinSubagentUpdate({
        toolCallId: "call-1",
        status: "pending",
        data: {
          meta: { "cognition.ai/subagent_started": { agentId: "child-1", task: "Plan it" } },
        },
      }),
    ).toEqual({
      nativeTaskId: "child-1",
      childSessionId: "child-1",
      prompt: "Plan it",
      title: null,
      model: null,
      status: "running",
      result: null,
    });
  });
});
