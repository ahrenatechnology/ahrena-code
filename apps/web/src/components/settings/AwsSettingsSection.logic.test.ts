import { describe, expect, it } from "vite-plus/test";

import { isValidStartUrl } from "./AwsSettingsSection.logic";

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
