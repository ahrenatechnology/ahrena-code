import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  dismissThreadErrorBannerForSession,
  getThreadErrorBannerKey,
  getThreadErrorBannerMessage,
  isThreadErrorBannerDismissedForSession,
  shouldShowThreadErrorBanner,
  ThreadErrorBanner,
} from "./ThreadErrorBanner";

describe("getThreadErrorBannerMessage", () => {
  it("extracts a readable nested message without trimming its whitespace", () => {
    const message =
      "  This model is not supported with a ChatGPT account.\nChoose another model.  ";
    const error = ` \n${JSON.stringify({ error: { message, code: "unsupported_model" } })}\t `;

    expect(getThreadErrorBannerMessage(error)).toBe(message);
  });
});

describe("ThreadErrorBanner", () => {
  it("reappears when a later run fails with the same error on the same thread", () => {
    const error = "Turn failed";
    const dismissedKey = getThreadErrorBannerKey("env:thread-c", error, "run-a");
    dismissThreadErrorBannerForSession(dismissedKey);
    const laterRunKey = getThreadErrorBannerKey("env:thread-c", error, "run-b");

    expect(isThreadErrorBannerDismissedForSession(dismissedKey)).toBe(true);
    expect(isThreadErrorBannerDismissedForSession(laterRunKey)).toBe(false);
    expect(
      shouldShowThreadErrorBanner(
        "env:thread-c",
        error,
        isThreadErrorBannerDismissedForSession(laterRunKey),
      ),
    ).toBe(true);
  });
});

describe("ThreadErrorBanner on a thread in use", () => {
  const error = "This conversation is open in another Codex client";
  const holder = { pid: null, processName: null, since: null };
  const render = (clientKind: "ahrena_code" | "chatgpt_app" | "codex_app" | "codex_cli" | null) =>
    renderToStaticMarkup(
      <ThreadErrorBanner
        error={error}
        threadInUse={{
          holder: clientKind === null ? null : { ...holder, clientKind },
          since: "10:15",
          onRetry: async () => {},
        }}
      />,
    );

  it.each([
    ["ahrena_code", "earlier Ahrena Code session", "Resume here"],
    ["chatgpt_app", "Quit the ChatGPT app", "Try again"],
    ["codex_app", "Quit the Codex app", "Try again"],
    ["codex_cli", "Close the Codex CLI", "Try again"],
    [null, "another Codex client", "Try again"],
  ] as const)(
    "#814/AC-1 #814/AC-3 replaces the provider's error for %s",
    (clientKind, text, action) => {
      const html = render(clientKind);
      expect(html).toContain(text);
      expect(html).toContain("since about 10:15");
      expect(html).toMatch(new RegExp(`<button[^>]*>${action}</button>`));
      expect(html).not.toContain(error);
    },
  );
});
