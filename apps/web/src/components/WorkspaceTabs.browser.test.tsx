import "../index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { scopedThreadKey } from "@t3tools/client-runtime/environment";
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
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";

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
  // A chat tab opens the same thread menu as the sidebar thread card.
  await userEvent.click(page.getByRole("tab", { name: /Thread workspace-first/ }), {
    button: "right",
  });
  await expect.element(page.getByRole("menuitem", { name: "Archive thread" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(page.getByRole("menuitem", { name: "Archive thread" }))
    .not.toBeInTheDocument();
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

function stripTabTitles() {
  return [...document.querySelectorAll<HTMLElement>('[data-workspace-tabs] [role="tab"]')].map(
    (tab) => tab.textContent ?? "",
  );
}

it("#239/AC-3 pinned chats lead the strip, activate without a stored tab and unpin from it", async () => {
  const pinned = {
    ...threadWithHistory("pin-p", 2),
    pinned: { at: "2026-01-01T00:00:00.000Z", orderKey: "a0" },
  };
  const other = threadWithHistory("pin-o", 2);
  using _environment = installFakeEnvironment([pinned, other], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    centralWorkspaceTabsEnabled: true,
    confirmThreadUnpin: false,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useWorkspaceTabsStore.setState({ tabs: [], closed: [], activeId: null });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${other.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByRole("tab", { name: /Thread pin-p/ })).toBeVisible();
  expect(stripTabTitles()[0]).toContain("Thread pin-p");
  expect(stripTabTitles()[1]).toContain("Thread pin-o");
  // The sidebar's Pinned section is hidden while the strip shows the pins.
  expect(
    document.querySelector(
      `[data-sidebar-row="${scopedThreadKey({ environmentId: ENVIRONMENT_ID, threadId: pinned.id })}"]`,
    ),
  ).toBeNull();
  await userEvent.click(page.getByRole("tab", { name: /Thread pin-p/ }));
  await expect
    .element(page.getByRole("tab", { name: /Thread pin-p/ }))
    .toHaveAttribute("aria-selected", "true");
  expect(router.state.location.pathname).toContain(pinned.id);
  expect(useWorkspaceTabsStore.getState().tabs.map((entry) => entry.title)).toEqual([
    "Thread pin-o",
  ]);
  // A pinned tab has no close button, only an unpin button.
  await expect
    .element(page.getByRole("button", { name: /Close workspace tab: Thread pin-p/ }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{ArrowRight}");
  await userEvent.click(page.getByRole("button", { name: /Unpin thread: Thread pin-p/ }));
  await vi.waitFor(() =>
    expect(dispatchedCommands().some((command) => command.type.includes("unpin"))).toBe(true),
  );
});

it("#239/AC-4 middle-click and New chat open a new tab", async () => {
  const first = threadWithHistory("new-first", 2);
  const second = threadWithHistory("new-second", 2);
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
  await expect.element(page.getByRole("tab", { name: /Thread new-first/ })).toBeVisible();
  const row = document.querySelector(
    `[data-sidebar-row="${scopedThreadKey({ environmentId: ENVIRONMENT_ID, threadId: second.id })}"]`,
  );
  expect(row).not.toBeNull();
  row?.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
  await expect.element(page.getByRole("tab", { name: /Thread new-second/ })).toBeVisible();
  expect(stripTabTitles()).toHaveLength(2);
  await userEvent.click(page.getByRole("button", { name: "New workspace tab" }));
  await userEvent.click(page.getByRole("menuitem", { name: "New chat", exact: true }));
  await vi.waitFor(() => expect(stripTabTitles()).toHaveLength(3));
});

it("#339/AC-2 a vertical wheel scrolls an overflowing strip sideways and leaves zoom alone", async () => {
  const first = threadWithHistory("wheel-first", 2);
  using _environment = installFakeEnvironment([first], {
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
  await expect.element(page.getByRole("tab", { name: /Thread wheel-first/ })).toBeVisible();
  for (let index = 0; index < 30; index += 1) {
    useWorkspaceTabsStore.getState().open({
      id: `wheel-draft-${index}`,
      target: { kind: "draft", draftId: DraftId.make(`wheel-draft-${index}`) },
      title: `Wheel draft number ${index}`,
    });
  }
  const strip = document.querySelector<HTMLElement>(
    '[role="tablist"][aria-label="Workspace tabs"]',
  );
  if (!strip) throw new Error("workspace tab strip missing");
  await vi.waitFor(() => expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth));
  strip.scrollLeft = 0;
  const wheel = (init: WheelEventInit) => {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
    strip.dispatchEvent(event);
    return event;
  };
  const vertical = wheel({ deltaY: 120 });
  expect(vertical.defaultPrevented).toBe(true);
  expect(strip.scrollLeft).toBeGreaterThan(0);
  const before = strip.scrollLeft;
  expect(wheel({ deltaY: 120, ctrlKey: true }).defaultPrevented).toBe(false);
  expect(wheel({ deltaY: 120, metaKey: true }).defaultPrevented).toBe(false);
  expect(wheel({ deltaX: 120 }).defaultPrevented).toBe(false);
  expect(strip.scrollLeft).toBe(before);
});

it.each([
  { mode: "default 52px topbar", topbar: null },
  { mode: "window-controls-overlay 40px topbar", topbar: "40px" },
])("#339/AC-1 the scrollbar does not clip the tabs with the $mode", async ({ topbar }) => {
  const first = threadWithHistory("clip-first", 2);
  using _environment = installFakeEnvironment([first], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    centralWorkspaceTabsEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useWorkspaceTabsStore.setState({ tabs: [], closed: [], activeId: null });
  const root = document.documentElement;
  if (topbar) {
    root.classList.add("wco");
    root.style.setProperty("--workspace-topbar-height", topbar);
  }
  try {
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await expect.element(page.getByRole("tab", { name: /Thread clip-first/ })).toBeVisible();
    for (let index = 0; index < 30; index += 1) {
      useWorkspaceTabsStore.getState().open({
        id: `clip-draft-${index}`,
        target: { kind: "draft", draftId: DraftId.make(`clip-draft-${index}`) },
        title: `Clip draft number ${index}`,
      });
    }
    const strip = document.querySelector<HTMLElement>(
      '[role="tablist"][aria-label="Workspace tabs"]',
    );
    if (!strip) throw new Error("workspace tab strip missing");
    await vi.waitFor(() => expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth));
    const tab = strip.querySelector<HTMLElement>('[role="tab"]');
    if (!tab) throw new Error("workspace tab missing");

    // Geometry: the first tab's bottom edge sits inside the strip's visible height.
    const stripRect = strip.getBoundingClientRect();
    const tabRect = tab.getBoundingClientRect();
    expect(tabRect.bottom - stripRect.top - strip.clientTop).toBeLessThanOrEqual(
      strip.clientHeight + 0.01,
    );

    // The same guarantee through the custom properties, which holds even where
    // headless Chromium hides the scrollbar (offsetHeight - clientHeight === 0):
    // padding-top + tab + scrollbar fits the strip, which is 1px short of the
    // topbar because of the row's bottom border.
    const style = getComputedStyle(strip);
    // A custom property is unresolved text, so a probe child resolves it to pixels.
    const probe = document.createElement("div");
    probe.style.height = "var(--tab-strip-scrollbar)";
    probe.style.position = "absolute";
    strip.append(probe);
    const scrollbar = probe.getBoundingClientRect().height;
    probe.remove();
    expect(scrollbar).toBeGreaterThanOrEqual(4);
    expect(scrollbar).toBeLessThanOrEqual(10);
    const topbarHeight = Number.parseFloat(style.getPropertyValue("--workspace-topbar-height"));
    expect(Number.parseFloat(style.paddingTop) + tabRect.height + scrollbar).toBeLessThanOrEqual(
      topbarHeight - 1 + 0.01,
    );
  } finally {
    root.classList.remove("wco");
    root.style.removeProperty("--workspace-topbar-height");
  }
});
