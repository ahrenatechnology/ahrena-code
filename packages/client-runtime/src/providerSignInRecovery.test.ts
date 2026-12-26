import { describe, expect, it } from "vite-plus/test";

import { readProviderSignInRecovery } from "./providerSignInRecovery.ts";

const methods = [
  { id: "chatgpt", name: "ChatGPT account", description: null, type: "agent" as const },
  { id: "apiKey", name: "API key", description: null, type: "credentials" as const },
];
const failure = { reason: "deviceCodeDisabled" as const, alternativeMethodId: "apiKey" };

describe("readProviderSignInRecovery", () => {
  it("#812/AC-2 offers the advertised alternative when device-code sign-in is refused", () => {
    expect(readProviderSignInRecovery({ phase: "failed", failure, methods })).toEqual({
      message:
        "ChatGPT refused device-code sign-in for this account. Sign in with API key instead, or turn on device-code sign-in in your ChatGPT security settings.",
      alternative: { methodId: "apiKey", label: "Use API key" },
    });
  });

  it("#812/AC-2 names the cause without an action when the alternative is not advertised", () => {
    expect(
      readProviderSignInRecovery({ phase: "failed", failure, methods: methods.slice(0, 1) }),
    ).toEqual({
      message:
        "ChatGPT refused device-code sign-in for this account. Turn on device-code sign-in in your ChatGPT security settings, then try again.",
      alternative: null,
    });
  });

  it("#812/AC-2 leaves an untyped failure and a live sign-in to the server's message", () => {
    expect(readProviderSignInRecovery({ phase: "failed", methods })).toBeNull();
    expect(readProviderSignInRecovery({ phase: "waiting", failure, methods })).toBeNull();
  });
});
