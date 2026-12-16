import { describe, expect, it } from "vite-plus/test";

import { kiroContextBreakdown } from "./contextBreakdown.ts";

const reported = {
  contextFiles: { tokens: 0, percent: 0, items: [] },
  tools: {
    tokens: 5_481,
    percent: 0.5,
    mcp: { tokens: 0, percent: 0 },
    builtin: { tokens: 5_481, percent: 0.5 },
  },
  memory: { tokens: 0, percent: 0 },
  kiroResponses: { tokens: 0, percent: 0 },
  yourPrompts: { tokens: 4_303, percent: 0.4 },
  sessionFiles: { tokens: 0, percent: 0, items: [] },
};

describe("kiroContextBreakdown", () => {
  it("#290/AC-2 maps only the categories Kiro reports, as a partial breakdown with tokens and percent", () => {
    const breakdown = kiroContextBreakdown(reported);
    expect(breakdown).toEqual({
      coverage: "partial",
      categories: [
        { id: "context_files", kind: "used", tokens: 0, percent: 0 },
        { id: "tools", kind: "used", tokens: 5_481, percent: 0.5 },
        { id: "memory", kind: "used", tokens: 0, percent: 0 },
        { id: "responses", kind: "used", tokens: 0, percent: 0 },
        { id: "prompts", kind: "used", tokens: 4_303, percent: 0.4 },
        { id: "session_files", kind: "used", tokens: 0, percent: 0 },
      ],
    });
  });

  it("#290/AC-2 yields no breakdown for malformed input", () => {
    expect(kiroContextBreakdown(null)).toBeUndefined();
  });

  it("#290/AC-2 drops a malformed category and keeps the well-formed ones", () => {
    const breakdown = kiroContextBreakdown({
      tools: "broken",
      memory: { tokens: 7, percent: 0.1 },
    });
    expect(breakdown?.categories.map((category) => category.id)).toEqual(["memory"]);
  });
});
