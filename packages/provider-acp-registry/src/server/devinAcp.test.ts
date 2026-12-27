import { describe, expect, it } from "vite-plus/test";

import { extractDevinSubagentUpdate } from "./devinAcp.ts";

describe("extractDevinSubagentUpdate", () => {
  // The launch is reported after the child started, so it cannot be refused. This only records that
  // the update carries no role; the instructions and the child thread are tested in provider-core and
  // claudeAcp.
  it("#818/AC-8 #818/AC-7 carries no role in a Devin spawn's update", () => {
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
