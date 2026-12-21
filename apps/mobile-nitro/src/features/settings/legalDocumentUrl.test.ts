import { describe, expect, it } from "vite-plus/test";

import { isLegalDocumentUrl, LEGAL_DOCUMENT_URLS, LEGAL_URL } from "./legalDocumentUrl.ts";

describe("nitro legal document URLs", () => {
  it("opens the Ahrena legal index", () => {
    expect(LEGAL_URL).toBe("https://ahrenatechnology.github.io/ahrena-code/legal/");
  });

  it("lists only Ahrena-hosted pages for the web view", () => {
    expect(LEGAL_DOCUMENT_URLS).toEqual([
      "https://ahrenatechnology.github.io/ahrena-code/legal/",
      "https://ahrenatechnology.github.io/ahrena-code/privacy-policy/",
    ]);
  });

  it.each([
    "https://ahrenatechnology.github.io/ahrena-code/legal/",
    "https://ahrenatechnology.github.io/ahrena-code/legal",
    "https://ahrenatechnology.github.io/ahrena-code/privacy-policy/",
    "https://ahrenatechnology.github.io/ahrena-code/privacy-policy/#contact",
  ])("accepts the Ahrena legal pages: %s", (url) => {
    expect(isLegalDocumentUrl(url)).toBe(true);
  });

  it.each([
    "https://t3.codes/legal",
    "https://t3.codes/privacy-policy",
    "https://ahrenatechnology.github.io.evil.test/ahrena-code/legal/",
    "https://ahrenatechnology.github.io/other/legal/",
    "not a url",
  ])("rejects a URL outside the allow list: %s", (url) => {
    expect(isLegalDocumentUrl(url)).toBe(false);
  });
});
