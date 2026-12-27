import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import type { ProviderAuthMethod } from "@t3tools/contracts";

type Method = Pick<ProviderAuthMethod, "id" | "name">;

interface MethodWording {
  readonly label: string;
  readonly signIn: string;
  readonly changeAccount: string;
}

const WORDINGS: ReadonlyMap<string, MethodWording> = new Map([
  [
    "chatgpt",
    {
      label: msg("ChatGPT account"),
      signIn: msg("Sign in with your ChatGPT account"),
      changeAccount: msg("Change account with ChatGPT"),
    },
  ],
  [
    "chatgpt-change-account",
    {
      label: msg("Different ChatGPT account"),
      signIn: msg("Sign in with a different ChatGPT account"),
      changeAccount: msg("Switch to a different ChatGPT account"),
    },
  ],
  [
    "apiKey",
    {
      label: msg("API key"),
      signIn: msg("Sign in with an API key"),
      changeAccount: msg("Change account with an API key"),
    },
  ],
  [
    "claudeai",
    {
      label: msg("Claude subscription"),
      signIn: msg("Sign in with your Claude subscription"),
      changeAccount: msg("Change account with a Claude subscription"),
    },
  ],
  [
    "console",
    {
      label: msg("Anthropic Console"),
      signIn: msg("Sign in with Anthropic Console"),
      changeAccount: msg("Change account with Anthropic Console"),
    },
  ],
  [
    "sso",
    {
      label: msg("Single sign-on"),
      signIn: msg("Sign in with single sign-on"),
      changeAccount: msg("Change account with single sign-on"),
    },
  ],
]);

/** Whether the client words this method itself, so no label has to be built from its name. */
export function hasProviderAuthMethodWording(method: Method): boolean {
  return WORDINGS.has(method.id);
}

/** The method's own name: a select option, a menu item or a button. */
export function readProviderAuthMethodLabel(method: Method, resolve: M = mSource): string {
  const wording = WORDINGS.get(method.id);
  return wording ? resolve(wording.label) : method.name;
}

/** The action that signs in with the method. */
export function readProviderSignInWithLabel(method: Method, resolve: M = mSource): string {
  const wording = WORDINGS.get(method.id);
  return wording ? resolve(wording.signIn) : resolve(msg`Sign in with ${{ method: method.name }}`);
}

/** The action that moves a signed-in provider to another account through the method. */
export function readProviderChangeAccountLabel(method: Method, resolve: M = mSource): string {
  const wording = WORDINGS.get(method.id);
  return wording
    ? resolve(wording.changeAccount)
    : resolve(msg`Change account: ${{ method: method.name }}`);
}
