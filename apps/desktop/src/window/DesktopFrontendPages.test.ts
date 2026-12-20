import { describe, expect, it } from "vite-plus/test";

import * as Pages from "./DesktopFrontendPages.ts";

const OWNED_PREFIXES = [
  "https://github.com/ahrenatechnology/ahrena-code/",
  "https://ahrenatechnology.github.io/ahrena-code/",
];

describe("custom frontend picker links", () => {
  it("opens the Ahrena custom frontends guide and the Ahrena license", () => {
    expect(Pages.GUIDE).toBe(
      "https://github.com/ahrenatechnology/ahrena-code/blob/main/docs/user/custom-frontends.md",
    );
    expect(Pages.LICENSE).toBe("https://github.com/ahrenatechnology/ahrena-code/blob/main/LICENSE");
  });

  it("renders only Ahrena-owned destinations and never presents T3's terms as governing", () => {
    const html = Pages.pickerHtml("");
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1] ?? "");
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(OWNED_PREFIXES.some((prefix) => href.startsWith(prefix))).toBe(true);
    }
    expect(html).not.toContain("t3.codes");
    expect(html).not.toContain("T3 Tools");
  });
});
