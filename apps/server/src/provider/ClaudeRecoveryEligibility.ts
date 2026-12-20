// oxlint-disable effecttsgo/node-builtin-import -- Pure synchronous identity digest; no I/O or credential access.
import * as NodeCrypto from "node:crypto";
import type { ModelSelection } from "@t3tools/contracts";
import type { ProviderRecoveryEligibility } from "@t3tools/provider-core/server/driver";

const CLAUDE_RECOVERY_EVIDENCE_TTL_MS = 5_000;

/** Uses only control-plane metadata. Missing controls never imply disabled billing. */
export function claudeRecoveryEligibility(input: {
  readonly selection: ModelSelection;
  readonly account:
    | {
        readonly email?: string | undefined;
        readonly organization?: string | undefined;
        readonly subscriptionType?: string | undefined;
        readonly tokenSource?: string | undefined;
        readonly apiKeySource?: string | undefined;
        readonly apiProvider?: string | undefined;
      }
    | undefined;
  readonly usage: unknown;
  readonly settings: unknown;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly checkedAtMs: number;
}): ProviderRecoveryEligibility {
  const reject = (reason: string): ProviderRecoveryEligibility => ({
    status: "unconfirmed",
    reason,
  });
  const object = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const settings = object(input.settings);
  if (!settings) return reject("claude_effective_settings_unavailable");
  if (settings.apiKeyHelper != null && settings.apiKeyHelper !== "")
    return reject("claude_api_route_configured");
  const settingsEnv = settings.env === undefined ? {} : object(settings.env);
  if (!settingsEnv) return reject("claude_effective_settings_unavailable");
  const routeKeys = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_CUSTOM_HEADERS",
  ];
  const routeFlags = [
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
  ];
  const configured = (value: unknown) => value !== undefined && value !== "";
  if (
    [input.environment, settingsEnv].some(
      (source) =>
        routeKeys.some((key) => configured(source[key])) ||
        routeFlags.some((key) => configured(source[key]) && source[key] !== "0"),
    )
  )
    return reject("claude_api_route_configured");
  const account = input.account;
  if (
    account?.apiProvider !== "firstParty" ||
    account.apiKeySource !== "none" ||
    !account.tokenSource?.trim() ||
    account.tokenSource === "none"
  )
    return reject("claude_first_party_subscription_unverified");
  const plan = account.subscriptionType?.toLowerCase();
  const usage = object(input.usage);
  if (!plan || !["pro", "max", "ultra"].includes(plan) || usage?.subscription_type !== plan)
    return reject("claude_personal_subscription_unverified");
  if (
    usage.rate_limits_available !== true ||
    object(object(usage.rate_limits)?.extra_usage)?.is_enabled !== false
  )
    return reject("claude_usage_credits_not_disabled");
  if (
    !account.email?.trim() ||
    !account.organization?.trim() ||
    !Number.isFinite(input.checkedAtMs)
  )
    return reject("claude_account_identity_unavailable");
  const accountId = `claude:${NodeCrypto.createHash("sha256")
    .update(JSON.stringify([account.email.trim().toLowerCase(), account.organization.trim()]))
    .digest("hex")}`;
  return {
    status: "confirmed",
    source: "provider_controls",
    instanceId: input.selection.instanceId,
    model: input.selection.model,
    accountId,
    quotaBucket: accountId,
    expiresAtMs: input.checkedAtMs + CLAUDE_RECOVERY_EVIDENCE_TTL_MS,
    billingMode: "subscription_only",
  };
}
