import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import type { ProviderAuthState } from "@t3tools/contracts";

import {
  hasProviderAuthMethodWording,
  readProviderSignInWithLabel,
} from "./providerAuthMethodLabel.ts";

export interface ProviderSignInRecovery {
  readonly message: string;
  readonly alternative: { readonly methodId: string; readonly label: string } | null;
}

/**
 * What to show for a failed sign-in whose reason the client words itself. `null` leaves the
 * server's message in place.
 */
export function readProviderSignInRecovery(
  auth: Pick<ProviderAuthState, "phase" | "failure" | "methods"> | null | undefined,
  resolve: M = mSource,
): ProviderSignInRecovery | null {
  if (auth?.phase !== "failed" || auth.failure?.reason !== "deviceCodeDisabled") return null;
  const { alternativeMethodId } = auth.failure;
  const method = auth.methods?.find((candidate) => candidate.id === alternativeMethodId);
  if (!method) {
    return {
      message: resolve(
        msg(
          "ChatGPT refused device-code sign-in for this account. Turn on device-code sign-in in your ChatGPT security settings, then try again.",
        ),
      ),
      alternative: null,
    };
  }
  if (method.id === "apiKey") {
    return {
      message: resolve(
        msg(
          "ChatGPT refused device-code sign-in for this account. Sign in with an API key instead, or turn on device-code sign-in in your ChatGPT security settings.",
        ),
      ),
      alternative: { methodId: method.id, label: resolve(msg("Use API key")) },
    };
  }
  if (hasProviderAuthMethodWording(method)) {
    return {
      message: resolve(
        msg(
          "ChatGPT refused device-code sign-in for this account. Use the other sign-in option offered here, or turn on device-code sign-in in your ChatGPT security settings.",
        ),
      ),
      alternative: { methodId: method.id, label: readProviderSignInWithLabel(method, resolve) },
    };
  }
  return {
    message: resolve(
      msg`ChatGPT refused device-code sign-in for this account. Sign in with ${{ method: method.name }} instead, or turn on device-code sign-in in your ChatGPT security settings.`,
    ),
    alternative: { methodId: method.id, label: resolve(msg`Use ${{ method: method.name }}`) },
  };
}
