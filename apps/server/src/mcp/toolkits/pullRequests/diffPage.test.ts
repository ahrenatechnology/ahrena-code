import { describe, expect, it } from "@effect/vitest";

import { DIFF_PAGE_CHARS, diffOfPath, diffPage } from "./diffPage.ts";

const file = (name: string, line = "+x") =>
  `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -0,0 +1 @@\n${line}\n`;

describe("diffOfPath", () => {
  const patch = file("src/a.ts") + file("src/deep/b.ts") + file("srcother/c.ts");

  it("keeps the files of a directory, not of one that only shares its prefix", () => {
    expect(diffOfPath(patch, "src")).toBe(file("src/a.ts") + file("src/deep/b.ts"));
  });

  it("keeps one file, and nothing for a path the diff does not touch", () => {
    expect(diffOfPath(patch, "src/a.ts")).toBe(file("src/a.ts"));
    expect(diffOfPath(patch, "docs")).toBe("");
  });
});

describe("diffPage", () => {
  it("returns a small patch whole", () => {
    expect(diffPage("a\nb\n", 0)).toEqual({ text: "a\nb\n", nextOffset: null });
  });

  it("cuts after a whole line and loses nothing across pages", () => {
    const patch = `${"y".repeat(699)}\n`.repeat(200);
    let offset: number | null = 0;
    let read = "";
    while (offset !== null) {
      const page: { text: string; nextOffset: number | null } = diffPage(patch, offset);
      expect(page.text.length).toBeLessThanOrEqual(DIFF_PAGE_CHARS);
      expect(page.text.endsWith("\n")).toBe(true);
      read += page.text;
      offset = page.nextOffset;
    }
    expect(read).toBe(patch);
  });

  it("splits a line longer than a page rather than looping", () => {
    const patch = "z".repeat(DIFF_PAGE_CHARS + 5);
    expect(diffPage(patch, 0).nextOffset).toBe(DIFF_PAGE_CHARS);
    expect(diffPage(patch, DIFF_PAGE_CHARS)).toEqual({ text: "zzzzz", nextOffset: null });
  });
});
