import { mSource } from "gt-i18n";
import type { M } from "gt-i18n";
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
        "ChatGPT refused device-code sign-in for this account. Sign in with an API key instead, or turn on device-code sign-in in your ChatGPT security settings.",
      alternative: { methodId: "apiKey", label: "Use API key" },
    });
  });

  it("#812/AC-2 words the API key method itself, by id, instead of the server's name", () => {
    const resolve = ((encoded: string) =>
      mSource(encoded)?.replace("API key", "chave de API")) as M;

    const recovery = readProviderSignInRecovery(
      {
        phase: "failed",
        failure,
        methods: [{ ...methods[1]!, name: "server wording" }],
      },
      resolve,
    );

    expect(recovery?.alternative).toEqual({ methodId: "apiKey", label: "Use chave de API" });
    expect(recovery?.message).not.toContain("server wording");
  });

  it.each([
    ["chatgpt", "ChatGPT account", "Sign in with your ChatGPT account"],
    ["claudeai", "Claude subscription", "Sign in with your Claude subscription"],
  ])(
    "#827 offers the known %s alternative without interpolating its label into a sentence",
    (id, label, signIn) => {
      const recovery = readProviderSignInRecovery({
        phase: "failed",
        failure: { ...failure, alternativeMethodId: id },
        methods: [{ id, name: "server wording", description: null, type: "agent" }],
      });

      expect(recovery?.message).toBe(
        "ChatGPT refused device-code sign-in for this account. Use the other sign-in option offered here, or turn on device-code sign-in in your ChatGPT security settings.",
      );
      expect(recovery?.message).not.toContain(label);
      expect(recovery?.alternative).toEqual({ methodId: id, label: signIn });
    },
  );

  it("#812/AC-2 falls back to the server's name for a method it does not know", () => {
    expect(
      readProviderSignInRecovery({
        phase: "failed",
        failure: { ...failure, alternativeMethodId: "companySso" },
        methods: [{ id: "companySso", name: "Company SSO", description: null, type: "agent" }],
      }),
    ).toEqual({
      message:
        "ChatGPT refused device-code sign-in for this account. Sign in with Company SSO instead, or turn on device-code sign-in in your ChatGPT security settings.",
      alternative: { methodId: "companySso", label: "Use Company SSO" },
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
