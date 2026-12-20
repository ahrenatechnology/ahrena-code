import { describe, expect, it } from "vite-plus/test";

import { PRIVACY_POLICY_URL } from "./legalLinks";

describe("PRIVACY_POLICY_URL", () => {
  it("points to the Ahrena-hosted privacy page", () => {
    const url = new URL(PRIVACY_POLICY_URL);
    expect(url.origin).toBe("https://ahrenatechnology.github.io");
    expect(url.pathname).toBe("/ahrena-code/privacy-policy/");
  });

  it("does not point to t3.codes", () => {
    expect(new URL(PRIVACY_POLICY_URL).hostname).not.toMatch(/(^|\.)t3\.codes$/);
  });
});
