import { describe, expect, it } from "vite-plus/test";

import { extractKiroSubagentUpdate } from "./adapter.ts";

describe("extractKiroSubagentUpdate", () => {
  // The launch is reported after the child started, so it cannot be refused; Ahrena Code registers
  // no Ahrena agent type with this provider, and nothing read here gives the child a role.
  it("#818/AC-8 #818/AC-7 reads no role from a Kiro spawn", () => {
    expect(
      extractKiroSubagentUpdate({
        toolCallId: "call-1",
        status: "completed",
        data: {
          meta: { kiro: { kind: "agent-subtask", agentSubtaskId: "child-1" } },
          rawInput: { name: "general-task-execution", prompt: "Plan it" },
        },
      }),
    ).toEqual({
      nativeTaskId: "call-1",
      childSessionId: "child-1",
      prompt: "Plan it",
      title: "general-task-execution",
      model: null,
      status: "completed",
      result: null,
    });
  });
});
