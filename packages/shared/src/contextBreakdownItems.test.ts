import { describe, expect, it } from "vite-plus/test";

import {
  capContextItems,
  capContextLeaves,
  contextItemLabel,
  contextTokens,
} from "./contextBreakdownItems.ts";

describe("contextBreakdownItems", () => {
  it("#290/AC-3 keeps only the last path segment of a label, whatever the separator", () => {
    expect(contextItemLabel("/Users/alice/app/CLAUDE.md")).toBe("CLAUDE.md");
    expect(contextItemLabel("C:\\Users\\bob\\notes.md")).toBe("notes.md");
    expect(contextItemLabel("  deploy  ")).toBe("deploy");
    expect(contextItemLabel("a".repeat(900))).toHaveLength(512);
    expect(contextItemLabel("   ")).toBeUndefined();
    expect(contextItemLabel(4)).toBeUndefined();
  });

  it("#290/AC-3 accepts only non-negative finite token counts", () => {
    expect(contextTokens(12.4)).toBe(12);
    expect(contextTokens(-1)).toBeUndefined();
    expect(contextTokens(Number.NaN)).toBeUndefined();
    expect(contextTokens("5")).toBeUndefined();
  });

  it("#290/AC-3 counts unusable and overflowing entries as omitted instead of listing them", () => {
    const entries = [
      { label: "", tokens: 7 },
      ...Array.from({ length: 501 }, (_, index) => ({ label: `t${index}`, tokens: index + 1 })),
    ];
    const { leaves, omittedCount, omittedTokens } = capContextLeaves(entries);
    expect(leaves).toHaveLength(500);
    expect(omittedCount).toBe(2);
    expect(omittedTokens).toBe(7 + 1);
  });

  it("#290/AC-3 lists at most 500 items, the largest first", () => {
    const items = Array.from({ length: 502 }, (_, index) => ({
      label: `i${index}`,
      tokens: index,
    }));
    const capped = capContextItems(items);
    expect(capped).toHaveLength(500);
    expect(capped[0]?.tokens).toBe(501);
  });
});
