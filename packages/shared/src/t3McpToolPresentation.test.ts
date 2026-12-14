import { describe, expect, it } from "vite-plus/test";

import {
  AHRENA_MCP_TOOL_NAMES,
  canonicalAhrenaMcpToolName,
  resolveAhrenaMcpToolName,
  resolveT3McpSummaryAction,
  resolveT3McpToolPresentation,
} from "./t3McpToolPresentation.ts";

describe("resolveT3McpToolPresentation", () => {
  it("recognizes every Ahrena tool across provider prefixes and completion suffixes", () => {
    expect(canonicalAhrenaMcpToolName("t3_external_tool")).toBe("t3_external_tool");
    for (const tool of AHRENA_MCP_TOOL_NAMES) {
      const legacy = tool.replace(/^ahrena_/, "t3_");
      expect(resolveT3McpToolPresentation(`mcp__t3-code__${legacy}`)).toEqual(
        resolveT3McpToolPresentation(tool),
      );
      expect(resolveT3McpToolPresentation(`mcp__external__${legacy}`)).toBeNull();
      const presentation = resolveT3McpToolPresentation(tool);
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
        expect(resolveT3McpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveT3McpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });
});

describe("resolveT3McpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(resolveT3McpSummaryAction("mcp__ahrena-code__ahrena_queue", { action: "list" })).toBe(
      "queue-list",
    );
    expect(resolveT3McpSummaryAction("ahrena_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveT3McpSummaryAction("ahrena_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveT3McpSummaryAction("ahrena_thread_configure", {})).toBe("thread-configuration");
    expect(resolveT3McpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveT3McpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});

describe("resolveAhrenaMcpToolName", () => {
  it("names only tools the app's own server serves", () => {
    expect(resolveAhrenaMcpToolName("mcp__ahrena-code__send_to_user")).toBe("send_to_user");
    expect(resolveAhrenaMcpToolName("ahrena_feedback")).toBe("ahrena_feedback");
    expect(resolveAhrenaMcpToolName("mcp__linear__send_to_user")).toBeNull();
    expect(resolveAhrenaMcpToolName("mcp__ahrena-code__not_a_tool")).toBeNull();
  });
});
