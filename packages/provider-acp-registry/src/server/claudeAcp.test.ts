import { ATHENA_FRAMEWORK_AGENT, NodeId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { t3AcpPromptWithInstructions } from "@t3tools/provider-core/server/orchestrationInstructions";
import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import { appThread } from "@t3tools/provider-testing/adapterHarness";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { extractClaudeSubagentUpdate } from "./claudeAcp.ts";

describe("Claude ACP native spawns", () => {
  // Claude Code under ACP loads the user's plugins, Ahrena agents among them, and reports a launch
  // after the child started, so no guard refuses it. What holds is the two things asserted here.
  it("#818/AC-8 #818/AC-7 steers a role thread to delegate_task and records a spawn without a role", () => {
    const prompt = t3AcpPromptWithInstructions({
      prompt: "Plan it",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        hasAhrenaRole: true,
      },
    });
    expect(prompt).toContain("never start a subagent with a native tool: use `delegate_task`");
    expect(prompt).not.toContain("use your native tool");

    const spawned = extractClaudeSubagentUpdate({
      toolCallId: "call-1",
      status: "completed",
      data: { name: "Agent", rawInput: { subagent_type: "athena", prompt: "Plan it" } },
    });
    expect(spawned).toMatchObject({ prompt: "Plan it" });

    const now = DateTime.makeUnsafe(0);
    const modelSelection = { instanceId: ProviderInstanceId.make("claude-acp"), model: "default" };
    const child = makeSubagentChildThread({
      parentThread: {
        ...appThread({ threadId: ThreadId.make("parent"), modelSelection, now }),
        agentSelection: ATHENA_FRAMEWORK_AGENT,
      },
      childThreadId: ThreadId.make("child"),
      parentNodeId: NodeId.make("node"),
      activeProviderThreadId: null,
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      title: "Child",
      now,
      createdBy: "agent",
      creationSource: "provider",
    });
    expect(child.agentSelection).toBeUndefined();
  });
});
