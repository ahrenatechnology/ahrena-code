import { mSource } from "gt-i18n";
import type { M } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  readProviderAuthMethodLabel,
  readProviderChangeAccountLabel,
  readProviderSignInWithLabel,
} from "./providerAuthMethodLabel.ts";

const translate = ((encoded: string) => `translated:${mSource(encoded)}`) as M;

describe("provider sign-in method labels", () => {
  it.each([
    ["chatgpt", "ChatGPT account", "Sign in with your ChatGPT account"],
    [
      "chatgpt-change-account",
      "Different ChatGPT account",
      "Sign in with a different ChatGPT account",
    ],
    ["apiKey", "API key", "Sign in with an API key"],
    ["claudeai", "Claude subscription", "Sign in with your Claude subscription"],
    ["console", "Anthropic Console", "Sign in with Anthropic Console"],
    ["sso", "Single sign-on", "Sign in with single sign-on"],
  ])("#827/AC-1 words the %s method by id", (id, label, signInWith) => {
    const method = { id, name: "server wording" };

    expect(readProviderAuthMethodLabel(method, translate)).toBe(`translated:${label}`);
    expect(readProviderSignInWithLabel(method, translate)).toBe(`translated:${signInWith}`);
  });

  it.each([
    ["chatgpt", "Change account with ChatGPT"],
    ["chatgpt-change-account", "Switch to a different ChatGPT account"],
    ["apiKey", "Change account with an API key"],
    ["claudeai", "Change account with a Claude subscription"],
    ["console", "Change account with Anthropic Console"],
    ["sso", "Change account with single sign-on"],
  ])("#827/AC-1 words the change of account for the %s method as one phrase", (id, label) => {
    expect(readProviderChangeAccountLabel({ id, name: "server wording" }, translate)).toBe(
      `translated:${label}`,
    );
  });

  it.each(["chatgpt-profile:client-1", "constructor"])(
    "#827/AC-1 falls back to the server's name for the unknown method %s",
    (id) => {
      const method = { id, name: "Company SSO" };

      expect(readProviderAuthMethodLabel(method)).toBe("Company SSO");
      expect(readProviderSignInWithLabel(method)).toBe("Sign in with Company SSO");
      expect(readProviderChangeAccountLabel(method)).toBe("Change account: Company SSO");
    },
  );
});
