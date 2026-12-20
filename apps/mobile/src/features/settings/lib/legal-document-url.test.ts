import { describe, expect, it } from "vite-plus/test";

import { isLegalDocumentUrl, LEGAL_URL } from "./legal-document-url";

describe("isLegalDocumentUrl", () => {
  it.each([
    "https://ahrenatechnology.github.io/ahrena-code/legal/",
    "https://ahrenatechnology.github.io/ahrena-code/privacy-policy/#contact",
  ])("accepts the Ahrena legal pages: %s", (url) => {
    expect(isLegalDocumentUrl(url)).toBe(true);
  });
  it.each([
    "https://example.com/legal",
    "https://t3.codes/legal",
    "https://t3.codes/privacy-policy",
    "https://ahrenatechnology.github.io.evil.test/ahrena-code/legal/",
    "https://ahrenatechnology.github.io/other/legal/",
  ])("rejects a URL outside the legal-document allowlist: %s", (url) => {
    expect(isLegalDocumentUrl(url)).toBe(false);
  });

  it("opens the Ahrena legal index, not t3.codes", () => {
    expect(LEGAL_URL).toBe("https://ahrenatechnology.github.io/ahrena-code/legal/");
  });
});
