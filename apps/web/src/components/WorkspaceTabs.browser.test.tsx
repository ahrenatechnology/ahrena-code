import "../index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests, updateClientSettings } from "~/hooks/useSettings";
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

import { useWorkspaceTabsStore, workspaceTabId } from "~/workspaceTabsStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { useComposerDraftStore } from "~/composerDraftStore";

it("switches and closes tabs without deleting drafts or starting tasks, including Labs round trips", async () => {
  const first = threadWithHistory("workspace-first", 2);
  const second = threadWithHistory("workspace-second", 2);
  using _environment = installFakeEnvironment([first, second], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    centralWorkspaceTabsEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useWorkspaceTabsStore.setState({ tabs: [], closed: [], activeId: null });
  const firstRef = { environmentId: ENVIRONMENT_ID, threadId: first.id };
  const secondTarget = {
    kind: "server",
    threadRef: { environmentId: ENVIRONMENT_ID, threadId: second.id },
  } as const;
  useComposerDraftStore.getState().setPrompt(firstRef, "Preserve this unsent draft");
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  // AppRoot owns the real router and sidebar.
  await using app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByRole("tab", { name: /Thread workspace-first/ })).toBeVisible();
  useWorkspaceTabsStore.getState().requestNewTab(workspaceTabId(secondTarget));
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: second.id },
  });
  await expect.element(page.getByRole("tab", { name: /Thread workspace-second/ })).toBeVisible();
  await userEvent.click(page.getByRole("tab", { name: /Thread workspace-first/ }));
  expect(useComposerDraftStore.getState().getComposerDraft(firstRef)?.prompt).toBe(
    "Preserve this unsent draft",
  );
  await userEvent.click(
    page.getByRole("button", { name: "Close workspace tab: Thread workspace-first", exact: true }),
  );
  await expect
    .element(page.getByRole("tab", { name: /Thread workspace-first/ }))
    .not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Workspace tab actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Reopen closed tab" }));
  await expect.element(page.getByRole("tab", { name: /Thread workspace-first/ })).toBeVisible();
  await updateClientSettings({ centralWorkspaceTabsEnabled: false });
  await expect
    .element(page.getByRole("tablist", { name: "Workspace tabs" }))
    .not.toBeInTheDocument();
  expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);
  await updateClientSettings({ centralWorkspaceTabsEnabled: true });
  await expect.element(page.getByRole("tab", { name: /Thread workspace-first/ })).toBeVisible();
  expect(useComposerDraftStore.getState().getComposerDraft(firstRef)?.prompt).toBe(
    "Preserve this unsent draft",
  );
  expect(
    dispatchedCommands().filter(
      (command) => command.type === "thread.delete" || command.type === "message.dispatch",
    ),
  ).toHaveLength(0);
  expect(app.container.querySelectorAll("[data-chat-column]")).toHaveLength(1);
  await userEvent.click(page.getByRole("button", { name: "New workspace tab" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Files", exact: true }));
  await expect.element(page.getByRole("tab", { name: /^Files/ })).toBeVisible();
  // Central navigation must retain the original panel tabs and their context/close controls.
  await expect.element(page.getByRole("button", { name: "Files", exact: true })).toBeVisible();
  const surfaceSearch = router.state.location.search.workspaceSurface;
  expect(surfaceSearch).toBeTruthy();
  await userEvent.click(page.getByRole("tab", { name: /Thread workspace-first/ }));
  expect(router.state.location.search.workspaceSurface).toBeUndefined();
  await userEvent.click(page.getByRole("tab", { name: /^Files/ }));
  expect(router.state.location.search.workspaceSurface).toBe(surfaceSearch);
  await userEvent.click(page.getByRole("tab", { name: /Thread workspace-second/ }));
  expect(router.state.location.search.workspaceSurface).toBeUndefined();
  await userEvent.click(page.getByRole("tab", { name: /^Files/ }));
  expect(router.state.location.pathname).toContain(first.id);
  expect(router.state.location.search.workspaceSurface).toBe(surfaceSearch);
  await userEvent.click(page.getByRole("button", { name: "Workspace tab actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Move tab left" }));
  expect(useWorkspaceTabsStore.getState().tabs[1]?.surfaceId).toBe(surfaceSearch);
  const savedTabs = useWorkspaceTabsStore.getState().tabs;
  useWorkspaceTabsStore.setState({ tabs: savedTabs });
  await useWorkspaceTabsStore.persist.rehydrate();
  expect(useWorkspaceTabsStore.getState().tabs).toEqual(savedTabs);
  await updateClientSettings({ centralWorkspaceTabsEnabled: false });
  const ownerPanel = Object.values(useRightPanelStore.getState().byThreadKey).find((panel) =>
    panel?.surfaces.some((surface) => surface.id === surfaceSearch),
  );
  expect(ownerPanel).toBeDefined();
  expect(ownerPanel?.maximized ?? false).toBe(false);
  expect(useWorkspaceTabsStore.getState().tabs).toEqual(savedTabs);
});

it("#239/AC-1 opening another chat replaces the active plain chat tab", async () => {
  const first = threadWithHistory("replace-first", 2);
  const second = threadWithHistory("replace-second", 2);
  using _environment = installFakeEnvironment([first, second], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    centralWorkspaceTabsEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useWorkspaceTabsStore.setState({ tabs: [], closed: [], activeId: null });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByRole("tab", { name: /Thread replace-first/ })).toBeVisible();
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: second.id },
  });
  await expect.element(page.getByRole("tab", { name: /Thread replace-second/ })).toBeVisible();
  await expect
    .element(page.getByRole("tab", { name: /Thread replace-first/ }))
    .not.toBeInTheDocument();
  expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(1);
  await router.history.back();
  await expect.element(page.getByRole("tab", { name: /Thread replace-first/ })).toBeVisible();
  expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(1);
});
