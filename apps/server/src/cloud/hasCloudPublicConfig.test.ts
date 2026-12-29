import { assert, it } from "@effect/vitest";

import { resolveHasCloudPublicConfig } from "./hasCloudPublicConfig.ts";

const NO_FALLBACKS = { relayUrl: "", clerkPublishableKey: "", clerkCliOAuthClientId: "" };

it("enables Connect from the canonical AHRENA_CODE_* variables", () => {
  assert.isTrue(
    resolveHasCloudPublicConfig(
      {
        AHRENA_CODE_RELAY_URL: "https://relay.example.test",
        AHRENA_CODE_CLERK_PUBLISHABLE_KEY: "pk_test_canonical",
        AHRENA_CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_canonical",
      },
      NO_FALLBACKS,
    ),
  );
});

it("falls back to the legacy AHRENA_CODE_* variables when the canonical ones are absent", () => {
  assert.isTrue(
    resolveHasCloudPublicConfig(
      {
        AHRENA_CODE_RELAY_URL: "https://relay.example.test",
        AHRENA_CODE_CLERK_PUBLISHABLE_KEY: "pk_test_legacy",
        AHRENA_CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_legacy",
      },
      NO_FALLBACKS,
    ),
  );
});

it("lets an empty canonical value win over a legacy one", () => {
  const complete = {
    AHRENA_CODE_RELAY_URL: "https://relay.example.test",
    AHRENA_CODE_CLERK_PUBLISHABLE_KEY: "pk_test_canonical",
    AHRENA_CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_canonical",
  };
  assert.isFalse(
    resolveHasCloudPublicConfig(
      { ...complete, AHRENA_CODE_CLERK_PUBLISHABLE_KEY: "", T3CODE_CLERK_PUBLISHABLE_KEY: "pk_x" },
      NO_FALLBACKS,
    ),
  );
  assert.isFalse(
    resolveHasCloudPublicConfig(
      {
        ...complete,
        AHRENA_CODE_CLERK_CLI_OAUTH_CLIENT_ID: "",
        T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "o",
      },
      NO_FALLBACKS,
    ),
  );
  assert.isFalse(
    resolveHasCloudPublicConfig(
      { ...complete, AHRENA_CODE_RELAY_URL: "", T3CODE_RELAY_URL: "https://legacy.example.test" },
      NO_FALLBACKS,
    ),
  );
});

it("prefers the canonical value over a conflicting legacy one", () => {
  assert.isFalse(
    resolveHasCloudPublicConfig(
      {
        AHRENA_CODE_RELAY_URL: "http://insecure.example.test",
        T3CODE_RELAY_URL: "https://relay.example.test",
        AHRENA_CODE_CLERK_PUBLISHABLE_KEY: "pk",
        AHRENA_CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth",
      },
      NO_FALLBACKS,
    ),
  );
});

it("uses build-time fallbacks when no variable is set", () => {
  assert.isTrue(
    resolveHasCloudPublicConfig(
      {},
      {
        relayUrl: "https://relay.example.test",
        clerkPublishableKey: "pk",
        clerkCliOAuthClientId: "oauth",
      },
    ),
  );
});
