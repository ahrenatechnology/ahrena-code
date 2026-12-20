import { describe, expect, it } from "vite-plus/test";

import { isValidStartUrl, sessionNameFromStartUrl } from "./AwsSettingsSection.logic";

describe("isValidStartUrl", () => {
  it.each([
    ["https://acme.awsapps.com/start", true],
    ["https://acme.awsapps.com/start/#/", true],
    ["http://acme.awsapps.com/start", false],
    ["acme.awsapps.com/start", false],
    ["https://", false],
    ["", false],
    ["   ", false],
  ])("%j is %s", (value, expected) => {
    expect(isValidStartUrl(value)).toBe(expected);
  });
});

describe("sessionNameFromStartUrl", () => {
  it("names the session after the first label of the portal host", () => {
    expect(sessionNameFromStartUrl("https://acme.awsapps.com/start")).toBe("acme");
    expect(sessionNameFromStartUrl("https://acme-sandbox.awsapps.com/start/#/")).toBe(
      "acme-sandbox",
    );
  });

  it("is null for an address that is not a valid start URL", () => {
    expect(sessionNameFromStartUrl("not a url")).toBeNull();
    expect(sessionNameFromStartUrl("http://acme.awsapps.com/start")).toBeNull();
  });
});
