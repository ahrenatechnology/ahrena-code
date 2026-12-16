import { createMemoryHistory } from "@tanstack/react-router";
import {
  ContextWindowDetailResult,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
  ThreadTokenUsageSnapshot,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the test.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  answerRpc,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const DETAIL_METHOD = "threads.contextWindowDetail";
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const KIRO = ProviderInstanceId.make("kiro");
const CODEX = ProviderInstanceId.make("codex");
const KIRO_PROVIDER = { ...CODEX_PROVIDER, instanceId: KIRO, driver: "kiro" };
const REPORTED_AT = DateTime.makeUnsafe("2026-12-15T12:00:00.000Z");
const CANARY = "provider-error-text-that-must-not-reach-the-screen";

const decodeUsage = Schema.decodeUnknownSync(ThreadTokenUsageSnapshot);
const decodeDetail = Schema.decodeUnknownSync(ContextWindowDetailResult);

const CLAUDE_USAGE = {
  usedTokens: 78_000,
  maxTokens: 200_000,
  autoCompactThreshold: 160_000,
  contextBreakdown: {
    coverage: "full",
    categories: [
      { id: "system_prompt", kind: "used", tokens: 3_200 },
      { id: "system_tools", kind: "used", tokens: 11_400 },
      { id: "mcp_tools", kind: "used", tokens: 9_800, hasItems: true },
      { id: "custom_agents", kind: "used", tokens: 1_600, hasItems: true },
      { id: "memory_files", kind: "used", tokens: 4_700, hasItems: true },
      { id: "skills", kind: "used", tokens: 2_300, hasItems: true },
      { id: "messages", kind: "used", tokens: 45_000 },
      { id: "free_space", kind: "free", tokens: 82_000 },
      { id: "autocompact_buffer", kind: "buffer", tokens: 40_000 },
    ],
  },
};
const KIRO_USAGE = {
  usedTokens: 9_784,
  contextBreakdown: {
    coverage: "partial",
    categories: [
      { id: "tools", kind: "used", tokens: 5_481, percent: 0.5 },
      { id: "prompts", kind: "used", tokens: 4_303, percent: 0.4 },
    ],
  },
};
const CODEX_USAGE = {
  usedTokens: 118_000,
  maxTokens: 272_000,
  inputTokens: 103_000,
  cachedInputTokens: 63_000,
  outputTokens: 15_000,
};
const MEMORY_FILES = {
  category: "memory_files",
  items: [
    { label: "CLAUDE.md", tokens: 2_400 },
    { label: ".claude/rules/web.md", tokens: 931 },
  ],
};

function threadOf(name: string, instanceId: ProviderInstanceId, usage: unknown | null) {
  const thread = threadWithHistory(name, 1, { instanceId, model: "any-model" });
  if (usage === null) return thread;
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make(`provider-thread-${name}`),
    driver: ProviderDriverKind.make(instanceId),
    providerInstanceId: instanceId,
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: {
      driver: ProviderDriverKind.make(instanceId),
      nativeId: name,
      strength: "strong",
    },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: decodeUsage(usage),
    nativeMetadata: null,
    goal: null,
    createdAt: REPORTED_AT,
    updatedAt: REPORTED_AT,
  };
  return { ...thread, providerThreads: [providerThread] };
}

async function openThreadDetails(thread: ReturnType<typeof threadOf>) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const threadRef = { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make(thread.id) };
  for (const presentation of ["inline", "popover"] as const) {
    useRightPanelStore.getState().setThreadPanelOpen(threadRef, presentation, true);
  }
  await expect.element(page.getByRole("heading", { name: "Context window" })).toBeVisible();
  return app;
}

describe("#249/AC-1 Thread Details context window, from the contract to the screen", () => {
  it("a Claude snapshot with a full breakdown lists its categories and loads items only on expand, with an error and a retry", async () => {
    const thread = threadOf("claude", CLAUDE, CLAUDE_USAGE);
    using _environment = installFakeEnvironment([thread], {
      acceptCommands: true,
      providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
    });
    const detail = vi
      .fn<(input: { threadId: string; category: string }) => unknown>()
      .mockReturnValueOnce(Effect.die(new Error(CANARY)))
      .mockReturnValue(Effect.succeed(decodeDetail(MEMORY_FILES)));
    using _detail = answerRpc(DETAIL_METHOD, detail as never);
    await using _app = await openThreadDetails(thread);

    await expect.element(page.getByText("78k / 200k")).toBeVisible();
    await page.getByRole("button", { name: /78k \/ 200k/ }).click();
    for (const label of [
      "System prompt",
      "System tools",
      "MCP tools",
      "Memory files",
      "Messages",
    ]) {
      await expect.element(page.getByText(label, { exact: true })).toBeVisible();
    }
    await expect.element(page.getByText("Free", { exact: true })).toBeVisible();
    expect(detail, "no detail until a category is expanded").not.toHaveBeenCalled();

    await page.getByRole("button", { name: /Memory files/ }).click();
    await expect.element(page.getByText("Could not load the items.")).toBeVisible();
    expect(document.body.textContent).not.toContain(CANARY);
    expect(detail).toHaveBeenCalledTimes(1);
    expect(detail).toHaveBeenCalledWith({ threadId: thread.id, category: "memory_files" });

    await page.getByRole("button", { name: "Try again" }).click();
    await expect.element(page.getByText("CLAUDE.md", { exact: true })).toBeVisible();
    await expect.element(page.getByText(".claude/rules/web.md")).toBeVisible();
    expect(detail).toHaveBeenCalledTimes(2);
  });

  it("a Kiro snapshot with a partial breakdown lists only the categories Kiro reports", async () => {
    const thread = threadOf("kiro", KIRO, KIRO_USAGE);
    using _environment = installFakeEnvironment([thread], {
      acceptCommands: true,
      providers: [KIRO_PROVIDER, CODEX_PROVIDER],
    });
    await using _app = await openThreadDetails(thread);

    await page.getByRole("button", { name: /0[.,]9\s?%|9[.,]8k/ }).click();
    await expect.element(page.getByText("Tools", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Your prompts", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Memory files")).not.toBeInTheDocument();
    await expect.element(page.getByText("Free", { exact: true })).not.toBeInTheDocument();
  });

  it("a Codex snapshot with totals only shows the split and no category list", async () => {
    const thread = threadOf("codex", CODEX, CODEX_USAGE);
    using _environment = installFakeEnvironment([thread], {
      acceptCommands: true,
      providers: [CODEX_PROVIDER],
    });
    await using _app = await openThreadDetails(thread);

    await page.getByRole("button", { name: /118k \/ 272k/ }).click();
    await expect.element(page.getByText("Input", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Output", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("This provider does not break the context down into categories."))
      .toBeVisible();
  });

  it("a thread whose provider reported nothing shows the empty state", async () => {
    const thread = threadOf("silent", CODEX, null);
    using _environment = installFakeEnvironment([thread], {
      acceptCommands: true,
      providers: [CODEX_PROVIDER],
    });
    await using _app = await openThreadDetails(thread);

    await expect
      .element(page.getByText("This provider did not report context usage in this conversation."))
      .toBeVisible();
  });
});

describe("#249/AC-2 page-level accessibility of the assembled Thread Details panel", () => {
  it("has a heading per block, names every control, and walks focus in reading order through the context block", async () => {
    const thread = threadOf("a11y", CLAUDE, CLAUDE_USAGE);
    using _environment = installFakeEnvironment([thread], {
      acceptCommands: true,
      providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
    });
    using _detail = answerRpc(DETAIL_METHOD, (() =>
      Effect.succeed(decodeDetail(MEMORY_FILES))) as never);
    await using _app = await openThreadDetails(thread);
    await page.getByRole("button", { name: /78k \/ 200k/ }).click();
    await page.getByRole("button", { name: /Memory files/ }).click();
    await expect.element(page.getByText("CLAUDE.md", { exact: true })).toBeVisible();

    const block = page
      .getByRole("heading", { name: "Context window" })
      .element()
      .closest("section");
    expect(block, "the block is a labelled section").not.toBeNull();
    expect(block?.getAttribute("aria-labelledby")).toBe("thread-details-context-heading");

    const controls = [
      ...block!.querySelectorAll<HTMLElement>("button, [role='button'], a[href], input, select"),
    ];
    expect(controls.length).toBeGreaterThan(2);
    for (const control of controls) {
      await expect.element(page.elementLocator(control)).toHaveAccessibleName(/\S/);
    }
    const bar = block!.querySelector("[role='img']");
    expect(bar?.getAttribute("aria-label"), "the bar has a text alternative").toMatch(
      /78k of 200k/,
    );

    const reached: HTMLElement[] = [];
    (controls[0] as HTMLElement).focus();
    for (let step = 0; step < controls.length; step += 1) {
      reached.push(document.activeElement as HTMLElement);
      await userEvent.tab();
    }
    const inBlock = reached.filter((element) => block!.contains(element));
    expect(inBlock.map((element) => element.textContent?.trim().slice(0, 12))).toEqual(
      controls
        .filter((control) => inBlock.includes(control))
        .map((element) => element.textContent?.trim().slice(0, 12)),
    );
  });
});
