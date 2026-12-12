import { describe, expect, it } from "vite-plus/test";
import { ProviderInstanceId } from "@t3tools/contracts";
import { claudeRecoveryEligibility } from "./ClaudeRecoveryEligibility.ts";

const valid = {
  selection: { instanceId: ProviderInstanceId.make("claude-test"), model: "claude-sonnet-4-6" },
  account: {
    email: "synthetic@example.invalid",
    organization: "synthetic-org",
    subscriptionType: "max",
    tokenSource: "oauth",
    apiKeySource: "none",
    apiProvider: "firstParty",
  },
  usage: {
    subscription_type: "max",
    rate_limits_available: true,
    rate_limits: { extra_usage: { is_enabled: false } },
  },
  settings: {},
  environment: {},
  checkedAtMs: 1000,
};
describe("Claude recovery eligibility", () => {
  it("binds explicit included usage to account and a short non-renewed deadline", () => {
    const evidence = claudeRecoveryEligibility(valid);
    expect(evidence).toMatchObject({
      status: "confirmed",
      source: "provider_controls",
      expiresAtMs: 6000,
      billingMode: "subscription_only",
    });
    expect(JSON.stringify(evidence)).not.toContain("synthetic@example.invalid");
    const duplicate = claudeRecoveryEligibility({
      ...valid,
      selection: { ...valid.selection, instanceId: ProviderInstanceId.make("second-profile") },
    });
    if (evidence.status === "confirmed" && duplicate.status === "confirmed")
      expect(duplicate.quotaBucket).toBe(evidence.quotaBucket);
    else throw new Error("expected confirmed evidence");
  });
  it.each([
    { settings: undefined },
    { settings: { apiKeyHelper: "helper" } },
    { settings: { env: { ANTHROPIC_BASE_URL: "https://proxy.invalid" } } },
    { environment: { ANTHROPIC_API_KEY: "synthetic" } },
    { environment: { ANTHROPIC_API_KEY: "0" } },
    {
      environment: { ANTHROPIC_BASE_URL: "https://proxy.invalid" },
      settings: { env: { ANTHROPIC_BASE_URL: "" } },
    },
    { account: { ...valid.account, organization: undefined } },
    { account: { ...valid.account, apiProvider: "bedrock" } },
    { account: { ...valid.account, subscriptionType: "team" } },
    { usage: { ...valid.usage, subscription_type: "pro" } },
    { usage: { ...valid.usage, rate_limits_available: false } },
    { usage: { ...valid.usage, rate_limits: { extra_usage: { is_enabled: true } } } },
    { usage: { ...valid.usage, rate_limits: {} } },
  ])("rejects incomplete or incompatible controls %j", (patch) => {
    expect(claudeRecoveryEligibility({ ...valid, ...patch }).status).toBe("unconfirmed");
  });
});
