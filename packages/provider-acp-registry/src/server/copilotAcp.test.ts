import { describe, expect, it } from "vite-plus/test";

import { extractCopilotSubagentUpdate } from "./copilotAcp.ts";

describe("extractCopilotSubagentUpdate", () => {
  // The launch is reported after the child started, so it cannot be refused. This only records that
  // the update carries no role; the instructions and the child thread are tested in provider-core and
  // claudeAcp.
  it("#818/AC-8 #818/AC-7 carries no role in a Copilot spawn's update", () => {
    expect(
      extractCopilotSubagentUpdate({
        toolCallId: "call-1",
        status: "completed",
        data: { rawInput: { agent_type: "athena", prompt: "Plan it" } },
      }),
    ).toEqual({
      nativeTaskId: "call-1",
      childSessionId: expect.any(String),
      prompt: "Plan it",
      title: null,
      model: null,
      status: "completed",
      result: null,
    });
  });
});
