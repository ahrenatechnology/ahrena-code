import { describe, expect, it } from "vite-plus/test";

import { kiroContextBreakdown, kiroContextDetail } from "./contextBreakdown.ts";

const reported = {
  contextFiles: {
    tokens: 300,
    percent: 0.3,
    items: [
      { name: "/home/dev/app/README.md", tokens: 200, percent: 0.2 },
      { path: "C:\\Users\\bob\\notes.md", tokens: 100, percent: 0.1 },
    ],
  },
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
        { id: "context_files", kind: "used", tokens: 300, percent: 0.3, hasItems: true },
        { id: "tools", kind: "used", tokens: 5_481, percent: 0.5 },
        { id: "memory", kind: "used", tokens: 0, percent: 0 },
        { id: "responses", kind: "used", tokens: 0, percent: 0 },
        { id: "prompts", kind: "used", tokens: 4_303, percent: 0.4 },
        { id: "session_files", kind: "used", tokens: 0, percent: 0 },
      ],
    });
  });

  it("#290/AC-2 leaves out a category Kiro does not report", () => {
    const breakdown = kiroContextBreakdown({ yourPrompts: { tokens: 10, percent: 1 } });
    expect(breakdown?.categories.map((category) => category.id)).toEqual(["prompts"]);
  });

  it.each([undefined, null, "text", 4, [], {}, { contextFiles: "x" }, { tools: { tokens: -1 } }])(
    "#290/AC-2 yields no breakdown for malformed input %j",
    (input) => {
      expect(kiroContextBreakdown(input)).toBeUndefined();
    },
  );

  it("#290/AC-2 drops a malformed category and keeps the well-formed ones", () => {
    const breakdown = kiroContextBreakdown({
      tools: "broken",
      memory: { tokens: 7, percent: 0.1 },
    });
    expect(breakdown?.categories.map((category) => category.id)).toEqual(["memory"]);
  });
});

describe("kiroContextDetail", () => {
  it("#290/AC-3 lists context files by file name and tokens, with no machine path", () => {
    const detail = kiroContextDetail(reported, "context_files");
    expect(detail).toEqual({
      category: "context_files",
      items: [
        { label: "README.md", tokens: 200 },
        { label: "notes.md", tokens: 100 },
      ],
    });
    expect(JSON.stringify(detail)).not.toContain("/home/dev");
  });

  it("#290/AC-3 has no detail for a category Kiro has no items for", () => {
    expect(kiroContextDetail(reported, "skills")).toBeUndefined();
    expect(kiroContextDetail(null, "context_files")).toBeUndefined();
  });
});
