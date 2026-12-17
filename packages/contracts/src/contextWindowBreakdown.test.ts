import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  ContextWindowDetailError,
  ContextWindowDetailInput,
  ContextWindowDetailResult,
  WsContextWindowDetailRpc,
} from "./contextWindowBreakdown.ts";
import { OrchestrationV2ProviderTurnTokenUsage } from "./orchestrationV2.ts";
import { ThreadTokenUsageSnapshot } from "./providerRuntime.ts";

const decodeSnapshot = Schema.decodeUnknownSync(ThreadTokenUsageSnapshot);
const decodeTurnUsage = Schema.decodeUnknownSync(OrchestrationV2ProviderTurnTokenUsage);
const decodeSnapshotExit = Schema.decodeUnknownExit(ThreadTokenUsageSnapshot);
const decodeDetail = Schema.decodeUnknownSync(ContextWindowDetailResult);

const CLAUDE_BREAKDOWN = {
  coverage: "full",
  categories: [
    { id: "system_prompt", kind: "used", tokens: 3_200 },
    { id: "system_tools", kind: "used", tokens: 11_400 },
    { id: "mcp_tools", kind: "used", tokens: 9_800, hasItems: true },
    { id: "memory_files", kind: "used", tokens: 4_700, hasItems: true },
    { id: "messages", kind: "used", tokens: 43_900 },
    { id: "free_space", kind: "free", tokens: 82_000 },
    { id: "autocompact_buffer", kind: "buffer", tokens: 40_000 },
    { id: "mcp_tools_deferred", kind: "deferred", tokens: 14_200 },
  ],
};

const KIRO_BREAKDOWN = {
  coverage: "partial",
  categories: [
    { id: "context_files", kind: "used", tokens: 0, percent: 0 },
    { id: "tools", kind: "used", tokens: 5_481, percent: 0.5 },
    { id: "prompts", kind: "used", tokens: 4_304, percent: 0.4 },
  ],
};

describe("context window breakdown contract", () => {
  it("decodes a snapshot without a breakdown exactly as before", () => {
    const stored = { usedTokens: 118_000, maxTokens: 272_000, inputTokens: 103_000 };
    expect(decodeSnapshot(stored)).toEqual(stored);
    expect(decodeSnapshot({ usedTokens: 10 })).not.toHaveProperty("contextBreakdown");
    expect(
      decodeTurnUsage({ usedTokens: 5, updatedAt: "2026-12-15T12:00:00.000Z" }),
    ).not.toHaveProperty("contextBreakdown");
  });

  it("decodes a full Claude breakdown and a partial Kiro one, on both reports the client reads", () => {
    const claude = decodeSnapshot({ usedTokens: 78_000, contextBreakdown: CLAUDE_BREAKDOWN });
    expect(claude.contextBreakdown?.coverage).toBe("full");
    expect(claude.contextBreakdown?.categories.map((category) => category.id)).toEqual(
      CLAUDE_BREAKDOWN.categories.map((category) => category.id),
    );
    const kiro = decodeTurnUsage({
      usedTokens: 9_785,
      updatedAt: "2026-12-15T12:00:00.000Z",
      contextBreakdown: KIRO_BREAKDOWN,
    });
    expect(kiro.contextBreakdown?.coverage).toBe("partial");
    expect(kiro.contextBreakdown?.categories[1]).toEqual({
      id: "tools",
      kind: "used",
      tokens: 5_481,
      percent: 0.5,
    });
  });

  it("drops a row it does not know and still decodes the snapshot", () => {
    const decodeRows = (categories: ReadonlyArray<unknown>, coverage: unknown = "full") =>
      decodeSnapshotExit({ usedTokens: 1, contextBreakdown: { coverage, categories } });
    const known = { id: "messages", kind: "used", tokens: 1 };
    const rows = (exit: ReturnType<typeof decodeRows>) =>
      Exit.isSuccess(exit) ? exit.value.contextBreakdown?.categories : undefined;

    expect(rows(decodeRows([known]))).toEqual([known]);
    expect(rows(decodeRows([{ id: "invented", kind: "used", tokens: 1 }, known]))).toEqual([known]);
    expect(rows(decodeRows([known, { id: "messages", kind: "reserve", tokens: 1 }]))).toEqual([
      known,
    ]);
    expect(rows(decodeRows([{ id: "messages", kind: "used", tokens: -1 }, known]))).toEqual([
      known,
    ]);
  });

  it("falls back to partial coverage for a value it does not know", () => {
    const exit = decodeSnapshotExit({
      usedTokens: 1,
      contextBreakdown: { coverage: "estimated", categories: [] },
    });
    expect(Exit.isSuccess(exit) && exit.value.contextBreakdown?.coverage).toBe("partial");
  });

  it("refuses more rows than a provider can report", () => {
    const row = { id: "messages", kind: "used", tokens: 1 };
    const exit = decodeSnapshotExit({
      usedTokens: 1,
      contextBreakdown: { coverage: "full", categories: Array.from({ length: 33 }, () => row) },
    });
    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("types the detail request by thread and category, and answers with item groups", () => {
    const decodeInput = Schema.decodeUnknownExit(ContextWindowDetailInput);
    expect(Exit.isSuccess(decodeInput({ threadId: "thread-1", category: "memory_files" }))).toBe(
      true,
    );
    expect(Exit.isFailure(decodeInput({ threadId: "thread-1", category: "free_space" }))).toBe(
      true,
    );
    const result = decodeDetail({
      category: "mcp_tools",
      items: [
        {
          label: "github",
          tokens: 3_100,
          children: [{ label: "create_issue", tokens: 410 }],
          omittedCount: 12,
          omittedTokens: 2_400,
        },
        { label: "CLAUDE.md", tokens: 2_400 },
      ],
    });
    expect(result.items[0]?.omittedCount).toBe(12);
    expect(result.items[1]).toEqual({ label: "CLAUDE.md", tokens: 2_400 });
  });

  it("#329/AC-2: tells a closed session apart from a failed read, so a client knows whether a retry can succeed", () => {
    const decodeError = Schema.decodeUnknownExit(ContextWindowDetailError);
    for (const reason of ["unavailable", "unsupported", "session_closed"]) {
      expect(Exit.isSuccess(decodeError({ _tag: "ContextWindowDetailError", reason }))).toBe(true);
    }
    expect(Exit.isFailure(decodeError({ _tag: "ContextWindowDetailError", reason: "other" }))).toBe(
      true,
    );
  });

  it("declares the detail request as a method of its own, outside the shared group", () => {
    expect(WsContextWindowDetailRpc._tag).toBe("threads.contextWindowDetail");
  });
});
