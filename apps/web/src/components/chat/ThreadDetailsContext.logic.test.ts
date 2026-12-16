import { describe, expect, it } from "vite-plus/test";

import {
  categoryColour,
  completedRunCount,
  contextItemCategoryId,
  contextReportKey,
  contextTone,
  contextWindowUsageOf,
  resolveContextActivity,
  resolveContextView,
  type ContextBreakdownEntry,
  type ContextWindowUsage,
} from "./ThreadDetailsContext.logic";

function usage(
  fields: Partial<ContextWindowUsage> & { usedTokens: number },
  breakdown?: readonly ContextBreakdownEntry[],
): ContextWindowUsage {
  const maxTokens = fields.maxTokens ?? null;
  return {
    totalProcessedTokens: null,
    maxTokens,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: null,
    autoCompactThreshold: null,
    cost: null,
    remainingTokens: maxTokens === null ? null : maxTokens - fields.usedTokens,
    usedPercentage: maxTokens === null ? null : (fields.usedTokens / maxTokens) * 100,
    remainingPercentage: null,
    updatedAt: "2026-12-15T12:00:00.000Z",
    ...(breakdown ? { breakdown } : {}),
    ...fields,
  };
}

function reported(view: ReturnType<typeof resolveContextView>) {
  if (view.kind !== "reported") throw new Error("expected a reported view");
  return view;
}

describe("#249/AC-1 context window logic", () => {
  it("puts the 80% and 90% tones on the number", () => {
    expect([null, 0, 79.9, 80, 89.9, 90, 100].map((value) => contextTone(value))).toEqual([
      null,
      null,
      null,
      "warning",
      "warning",
      "error",
      "error",
    ]);
  });

  it("keeps one colour per category, from the wireframe's table", () => {
    expect(
      [
        "Messages",
        "System tools",
        "MCP tools",
        "Custom agents",
        "Memory files",
        "Skills",
        "System prompt",
        "MCP instructions",
        "Kiro responses",
        "Tools",
        "Session files",
        "Memory",
        "Context files",
        "Your prompts",
        "Something new",
      ].map((name) => categoryColour(name)),
    ).toEqual([
      "chart-1",
      "chart-2",
      "chart-3",
      "chart-4",
      "chart-5",
      "chart-6",
      "chart-muted-1",
      "chart-muted-2",
      "chart-1",
      "chart-2",
      "chart-4",
      "chart-5",
      "chart-6",
      "chart-muted-1",
      "chart-muted-1",
    ]);
  });

  it("keeps free space, the buffer and deferred rows out of the used rows and the bar", () => {
    const view = reported(
      resolveContextView(
        usage({ usedTokens: 78_000, maxTokens: 200_000, autoCompactThreshold: 160_000 }, [
          { name: "System prompt", tokens: 3_200 },
          { name: "Messages", tokens: 74_800 },
          { name: "Free space", tokens: 82_000 },
          { name: "Autocompact buffer", tokens: 40_000 },
          { name: "MCP tools", tokens: 14_200, deferred: true },
        ]),
        1,
      ),
    );
    expect(view.rows.map((row) => row.id)).toEqual(["System prompt", "Messages"]);
    expect(view.segments.reduce((sum, segment) => sum + segment.tokens, 0)).toBe(78_000);
    expect(view.free).toEqual({ tokens: 122_000, percent: 61 });
    expect(view.deferred).toEqual([{ id: "MCP tools", tokens: 14_200 }]);
    expect(view.threshold).toEqual({ tokens: 160_000, percent: 80 });
    expect(view.tone).toBeNull();
  });

  it("reports no mark when the threshold is unknown or outside the window", () => {
    const base = { usedTokens: 10, maxTokens: 100 };
    const thresholds = [null, 0, 100, 150].map(
      (autoCompactThreshold) =>
        reported(resolveContextView(usage({ ...base, autoCompactThreshold }), 1)).threshold,
    );
    expect(thresholds).toEqual([null, null, null, null]);
  });

  it("lists exactly what Kiro reports, zero rows kept, with no segment for them and no free row", () => {
    const view = reported(
      resolveContextView(
        usage({ usedTokens: 9_784, usedPercentage: 0.9 }, [
          { name: "Context files", tokens: 0, percentage: 0 },
          { name: "Tools", tokens: 5_481, percentage: 0.5, hasItems: true },
          { name: "Your prompts", tokens: 4_303, percentage: 0.4 },
        ]),
        2,
      ),
    );
    expect(view.rows.map((row) => [row.id, row.percent, row.hasItems])).toEqual([
      ["Context files", 0, false],
      ["Tools", 0.5, true],
      ["Your prompts", 0.4, false],
    ]);
    expect(view.segments.map((segment) => [segment.id, segment.widthPercent])).toEqual([
      ["Tools", 0.5],
      ["Your prompts", 0.4],
    ]);
    expect(view.free).toBeNull();
    expect(view.threshold).toBeNull();
    expect(view.usedPercent).toBe(0.9);
  });

  it("splits a totals-only provider into new input, cached input and output", () => {
    const view = reported(
      resolveContextView(
        usage({
          usedTokens: 118_000,
          maxTokens: 272_000,
          inputTokens: 103_000,
          cachedInputTokens: 63_000,
          outputTokens: 15_000,
          reasoningOutputTokens: 5_900,
        }),
        1,
      ),
    );
    expect(view.rows).toEqual([]);
    expect(view.segments.map((segment) => [segment.id, segment.tokens, segment.colour])).toEqual([
      ["input-new", 40_000, "chart-1"],
      ["input-cached", 63_000, "chart-2"],
      ["output", 15_000, "chart-3"],
    ]);
    expect(view.split).toEqual({
      input: 103_000,
      cached: 63_000,
      output: 15_000,
      reasoning: 5_900,
    });
  });

  it("draws one segment when only used and window are reported", () => {
    const view = reported(resolveContextView(usage({ usedTokens: 50, maxTokens: 100 }), 1));
    expect(view.split).toBeNull();
    expect(view.segments.map((segment) => [segment.tokens, segment.widthPercent])).toEqual([
      [50, 50],
    ]);
  });

  it("tells a thread before its first turn from one whose provider reported nothing", () => {
    expect(resolveContextView(null, 0)).toEqual({ kind: "empty", reason: "awaiting-first-turn" });
    expect(resolveContextView(null, 2)).toEqual({ kind: "empty", reason: "not-reported" });
  });
});

describe("#249/AC-1 context window state", () => {
  it("identifies a report by its figures, not by the object that carries them", () => {
    const first = usage({ usedTokens: 78_000, maxTokens: 200_000 });
    expect(contextReportKey({ ...first })).toBe(contextReportKey(first));
    expect(contextReportKey({ ...first, updatedAt: "2026-12-15T12:05:00.000Z" })).not.toBe(
      contextReportKey(first),
    );
    expect(contextReportKey({ ...first, usedTokens: 22_000 })).not.toBe(contextReportKey(first));
    expect(contextReportKey(null)).toBe("none");
  });

  it("names the first reason Compact waits: approval, then user input, then a running turn, then anything else", () => {
    const none = {
      working: false,
      approvalPending: false,
      inputPending: false,
      unavailable: false,
    };
    expect([
      resolveContextActivity(none),
      resolveContextActivity({ ...none, working: true }),
      resolveContextActivity({ ...none, approvalPending: true }),
      resolveContextActivity({ ...none, working: true, approvalPending: true }),
      resolveContextActivity({ ...none, inputPending: true }),
      resolveContextActivity({ ...none, working: true, inputPending: true, unavailable: true }),
      resolveContextActivity({ ...none, approvalPending: true, inputPending: true }),
      resolveContextActivity({ ...none, unavailable: true }),
      resolveContextActivity({ ...none, working: true, unavailable: true }),
    ]).toEqual([
      "idle",
      "running",
      "awaiting-approval",
      "awaiting-approval",
      "awaiting-input",
      "awaiting-input",
      "awaiting-approval",
      "unavailable",
      "running",
    ]);
  });

  it("counts the runs that are over, so a first turn in flight is still before the first turn", () => {
    const items = [
      { item: { runId: null } },
      { item: { runId: "run-1" } },
      { item: { runId: "run-1" } },
      { item: { runId: "run-2" } },
    ];
    expect(completedRunCount([], null)).toBe(0);
    expect(completedRunCount(items, "run-2")).toBe(1);
    expect(completedRunCount(items, null)).toBe(2);
    expect(completedRunCount([{ item: { runId: "run-1" } }], "run-1")).toBe(0);
  });
});

describe("#263 the contract breakdown reaches the view", () => {
  const snapshot = {
    ...usage({ usedTokens: 78_000, maxTokens: 200_000 }),
    contextBreakdown: {
      coverage: "full",
      categories: [
        { id: "system_prompt", kind: "used", tokens: 3_200 },
        { id: "mcp_tools", kind: "used", tokens: 9_800, hasItems: true },
        { id: "responses", kind: "used", tokens: 20, percent: 0.1 },
        { id: "free_space", kind: "free", tokens: 82_000 },
        { id: "autocompact_buffer", kind: "buffer", tokens: 40_000 },
        { id: "mcp_tools_deferred", kind: "deferred", tokens: 14_200 },
      ],
    },
  } satisfies Parameters<typeof contextWindowUsageOf>[0];

  it("lists the used rows by the names the view draws, the deferred ones apart, and drops free and buffer", () => {
    expect(contextWindowUsageOf(snapshot)?.breakdown).toEqual([
      { name: "System prompt", tokens: 3_200 },
      { name: "MCP tools", tokens: 9_800, hasItems: true },
      { name: "Kiro responses", tokens: 20, percentage: 0.1 },
      { name: "MCP tools", tokens: 14_200, deferred: true },
    ]);
  });

  it("leaves a snapshot with no breakdown with none", () => {
    expect(contextWindowUsageOf(usage({ usedTokens: 1 }))?.breakdown).toBeUndefined();
    expect(contextWindowUsageOf(null)).toBeNull();
  });

  it("names the contract category a drawn row asks the detail of", () => {
    expect(contextItemCategoryId("Memory files")).toBe("memory_files");
    expect(contextItemCategoryId("MCP tools")).toBe("mcp_tools");
    expect(contextItemCategoryId("Messages")).toBeNull();
  });
});
