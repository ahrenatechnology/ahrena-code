import { describe, expect, it } from "vite-plus/test";

import { extractCopilotSubagentUpdate } from "./copilotAcp.ts";

describe("extractCopilotSubagentUpdate", () => {
  // The launch is reported after the child started, so it cannot be refused; Ahrena Code registers
  // no Ahrena agent type with this provider, and nothing read here gives the child a role.
  it("#818/AC-8 #818/AC-7 reads no role from a Copilot spawn", () => {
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
