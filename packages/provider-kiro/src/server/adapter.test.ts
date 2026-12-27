import { describe, expect, it } from "vite-plus/test";

import { extractKiroSubagentUpdate } from "./adapter.ts";

describe("extractKiroSubagentUpdate", () => {
  // The launch is reported after the child started, so it cannot be refused. This only records that
  // the update carries no role; the instructions and the child thread are tested in provider-core and
  // claudeAcp.
  it("#818/AC-8 #818/AC-7 carries no role in a Kiro spawn's update", () => {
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
