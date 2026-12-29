import { brandEnvironmentValue } from "@t3tools/shared/brandEnvironment";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

declare const __AHRENA_CODE_BUILD_RELAY_URL__: string | undefined;
declare const __AHRENA_CODE_BUILD_CLERK_PUBLISHABLE_KEY__: string | undefined;
declare const __AHRENA_CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__: string | undefined;

export function readBuildTimeValue(value: string | undefined): string {
  return typeof value === "undefined" ? "" : value.trim();
}

export const buildTimeRelayUrl =
  typeof __AHRENA_CODE_BUILD_RELAY_URL__ === "undefined"
    ? ""
    : (normalizeSecureRelayUrl(__AHRENA_CODE_BUILD_RELAY_URL__) ?? "");

export const buildTimeClerkPublishableKey = readBuildTimeValue(
  typeof __AHRENA_CODE_BUILD_CLERK_PUBLISHABLE_KEY__ === "undefined"
    ? undefined
    : __AHRENA_CODE_BUILD_CLERK_PUBLISHABLE_KEY__,
);

export const buildTimeClerkCliOAuthClientId = readBuildTimeValue(
  typeof __AHRENA_CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__ === "undefined"
    ? undefined
    : __AHRENA_CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__,
);

export interface CloudPublicConfigFallbacks {
  readonly relayUrl: string;
  readonly clerkPublishableKey: string;
  readonly clerkCliOAuthClientId: string;
}

export function resolveHasCloudPublicConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fallbacks: CloudPublicConfigFallbacks = {
    relayUrl: buildTimeRelayUrl,
    clerkPublishableKey: buildTimeClerkPublishableKey,
    clerkCliOAuthClientId: buildTimeClerkCliOAuthClientId,
  },
): boolean {
  return Boolean(
    (normalizeSecureRelayUrl(brandEnvironmentValue(env, "AHRENA_CODE_RELAY_URL") ?? "") ??
      fallbacks.relayUrl) &&
    (brandEnvironmentValue(env, "AHRENA_CODE_CLERK_PUBLISHABLE_KEY")?.trim() ||
      fallbacks.clerkPublishableKey) &&
    (brandEnvironmentValue(env, "AHRENA_CODE_CLERK_CLI_OAUTH_CLIENT_ID")?.trim() ||
      fallbacks.clerkCliOAuthClientId),
  );
}

export const hasCloudPublicConfig = resolveHasCloudPublicConfig();
