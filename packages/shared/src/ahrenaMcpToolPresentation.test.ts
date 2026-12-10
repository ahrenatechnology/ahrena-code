import { describe, expect, it } from "vite-plus/test";

import {
  AHRENA_MCP_TOOL_NAMES,
  canonicalAhrenaMcpToolName,
  resolveAhrenaMcpSummaryAction,
  resolveAhrenaMcpToolPresentation,
} from "./ahrenaMcpToolPresentation.ts";

describe("resolveAhrenaMcpToolPresentation", () => {
  it("recognizes every Ahrena tool across provider prefixes and completion suffixes", () => {
    expect(canonicalAhrenaMcpToolName("t3_external_tool")).toBe("t3_external_tool");
    for (const tool of AHRENA_MCP_TOOL_NAMES) {
      const legacy = tool.replace(/^ahrena_/, "t3_");
      expect(resolveAhrenaMcpToolPresentation(`mcp__t3-code__${legacy}`)).toEqual(
        resolveAhrenaMcpToolPresentation(tool),
      );
      expect(resolveAhrenaMcpToolPresentation(`mcp__external__${legacy}`)).toBeNull();
      const presentation = resolveAhrenaMcpToolPresentation(tool);
      for (const prefix of [
        "mcp__ahrena-code__",
        "mcp__ahrena_code__",
        "mcp__t3code__",
        "T3-code.",
        "t3code.",
        "ahrena-code-direct.",
        "mcp__ahrena_code_direct__",
        "ahrena_code/",
        "t3code:",
        "mcp_ahrena-code_",
        "Ahrena Code ",
        "ahrena-code · ",
      ]) {
        expect(resolveAhrenaMcpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveAhrenaMcpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });
});

describe("resolveAhrenaMcpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(
      resolveAhrenaMcpSummaryAction("mcp__ahrena-code__ahrena_queue", { action: "list" }),
    ).toBe("queue-list");
    expect(resolveAhrenaMcpSummaryAction("ahrena_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveAhrenaMcpSummaryAction("ahrena_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveAhrenaMcpSummaryAction("ahrena_thread_configure", {})).toBe(
      "thread-configuration",
    );
    expect(resolveAhrenaMcpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveAhrenaMcpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});
