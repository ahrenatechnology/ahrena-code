import "../index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  ATHENA_FRAMEWORK_AGENT,
  DEFAULT_FRAMEWORK_AGENT,
  FRAMEWORK_REVISION,
  CommandId,
  ThreadId,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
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

import { openExplicitHandoffDialog } from "~/state/explicitHandoff";

it("requests handoff preparation only after the builder presses the button", async () => {
  const thread = threadWithHistory("explicit-handoff-ui", 2);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot provides the real router.
  await using _app = await render(<AppRoot router={router} />, { router: false });
  openExplicitHandoffDialog({ environmentId: ENVIRONMENT_ID, threadId: thread.id });
  await expect.element(page.getByRole("dialog")).toBeVisible();
  expect(
    dispatchedCommands().filter((command) => command.type === "thread.metadata.update"),
  ).toHaveLength(0);
  await userEvent.click(page.getByRole("button", { name: "Prepare handoff", exact: true }));
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "thread.metadata.update",
          handoffAction: expect.objectContaining({ type: "prepare" }),
        }),
      ]),
    ),
  );
});

it("lets the builder decline a ready handoff without forking", async () => {
  const history = threadWithHistory("explicit-handoff-decline-ui", 2);
  const thread = {
    ...history,
    explicitHandoff: {
      intentId: CommandId.make("ui-intent"),
      builderSessionId: "builder",
      sourceRunId: history.runs.at(-1)!.id,
      targetThreadId: ThreadId.make("new-chat"),
      reason: "Reduce context",
      summary: "Preserve the API. Finish verification.",
      status: "ready" as const,
      expiresAt: "2099-01-01T00:00:00.000Z",
    },
  };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot provides the real router.
  await using _app = await render(<AppRoot router={router} />, { router: false });
  openExplicitHandoffDialog({ environmentId: ENVIRONMENT_ID, threadId: thread.id });
  await expect.element(page.getByText(thread.explicitHandoff.summary)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Stay in this chat", exact: true }));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(dispatchedCommands().some((command) => command.type === "thread.fork")).toBe(false);
  expect(dispatchedCommands()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: "thread.metadata.update",
        handoffAction: { type: "cancel", intentId: thread.explicitHandoff.intentId },
      }),
    ]),
  );
});

it("commits the reviewed intent and its fixed destination", async () => {
  const history = threadWithHistory("explicit-handoff-commit-ui", 2);
  const thread = {
    ...history,
    explicitHandoff: {
      intentId: CommandId.make("ui-commit-intent"),
      builderSessionId: "builder",
      sourceRunId: history.runs.at(-1)!.id,
      targetThreadId: ThreadId.make("continued-chat"),
      reason: "Reduce context",
      summary: "Preserve the API. Finish verification.",
      status: "ready" as const,
      expiresAt: "2099-01-01T00:00:00.000Z",
    },
  };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  openExplicitHandoffDialog({ environmentId: ENVIRONMENT_ID, threadId: thread.id });
  await expect.element(page.getByText(thread.explicitHandoff.summary)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Continue in a new chat", exact: true }));
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toEqual([
      expect.objectContaining({
        sourceThreadId: thread.id,
        targetThreadId: thread.explicitHandoff.targetThreadId,
        handoffIntentId: thread.explicitHandoff.intentId,
      }),
    ]),
  );
});

it("keeps Athena visible in the main chat while Daedalus executes a delegation", async () => {
  const history = threadWithHistory("stable-coordinator", 2);
  const thread = {
    ...history,
    agentSelection: DEFAULT_FRAMEWORK_AGENT,
    autoState: {
      coordinatorAgent: ATHENA_FRAMEWORK_AGENT,
      activeAgent: {
        id: "ahrena-engineering-frontend:daedalus" as const,
        revision: FRAMEWORK_REVISION,
      } as const,
      sourceMessageId: history.runs[0]!.userMessageId,
      handoffs: 2,
    },
  };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect
    .element(page.getByRole("button", { name: "Open agent shelf" }))
    .toHaveTextContent("Auto· Athena");
  await expect
    .element(page.getByRole("button", { name: "Open agent shelf" }))
    .not.toHaveTextContent("Daedalus");
});
