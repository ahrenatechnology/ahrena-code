import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { DraftId } from "./composerDraftStore";
import { __setClientSettingsForTests } from "./hooks/useSettings";
import {
  cycleWorkspaceTabs,
  isPinnedTabId,
  pinnedWorkspaceTabs,
  useWorkspaceTabsStore,
  workspaceTabId,
  type WorkspaceTab,
} from "./workspaceTabsStore";
import type { ThreadRouteTarget } from "./threadRoutes";

const env = "env-1" as EnvironmentId;
const server = (name: string): ThreadRouteTarget => ({
  kind: "server",
  threadRef: scopeThreadRef(env, ThreadId.make(name)),
});
const tab = (name: string, surfaceId?: string): WorkspaceTab => {
  const target = server(name);
  const id = workspaceTabId(target, surfaceId);
  return surfaceId === undefined
    ? { id, target, title: name }
    : { id, target, title: name, surfaceId };
};
const draft = (draftId: string): WorkspaceTab => {
  const target: ThreadRouteTarget = { kind: "draft", draftId: DraftId.make(draftId) };
  return { id: workspaceTabId(target), target, title: draftId };
};
const none: ReadonlySet<string> = new Set();
const store = () => useWorkspaceTabsStore.getState();
const ids = () => store().tabs.map((entry) => entry.title);

beforeEach(() => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, centralWorkspaceTabsEnabled: true });
  useWorkspaceTabsStore.setState({
    tabs: [],
    closed: [],
    activeId: null,
    newTabRequest: null,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("openRoute", () => {
  it("#239/AC-1 replaces the active unpinned chat tab in place", () => {
    store().openRoute(tab("a"), none);
    store().openRoute(tab("b"), none);
    store().openRoute(tab("c"), none);
    expect(ids()).toEqual(["c"]);
    expect(store().activeId).toBe(tab("c").id);
    expect(store().closed.map((entry) => entry.title)).toEqual(["b", "a"]);
  });

  it("#239/AC-1 keeps the replaced tab's index among other tabs", () => {
    store().remember(tab("a"));
    store().remember(tab("b"));
    store().remember(tab("c"));
    store().open(tab("b"));
    store().openRoute(tab("d"), none);
    expect(ids()).toEqual(["a", "d", "c"]);
  });

  it("focuses an existing tab without replacing", () => {
    store().remember(tab("a"));
    store().remember(tab("b"));
    store().open(tab("b"));
    store().openRoute(tab("a"), none);
    expect(ids()).toEqual(["a", "b"]);
    expect(store().activeId).toBe(tab("a").id);
  });

  it("#239/AC-2 appends when the active tab is pinned and never stores the pinned id", () => {
    store().remember(tab("a"));
    const pinned = new Set([tab("p").id]);
    store().activate(tab("p").id);
    store().openRoute(tab("b"), pinned);
    expect(ids()).toEqual(["a", "b"]);
    expect(store().activeId).toBe(tab("b").id);
  });

  it("activates a pinned chat without inserting it into tabs", () => {
    store().openRoute(tab("a"), none);
    store().openRoute(tab("p"), new Set([tab("p").id]));
    expect(ids()).toEqual(["a"]);
    expect(store().activeId).toBe(tab("p").id);
  });

  it("#239/AC-3 keeps an unpinned active chat in the strip as a regular tab", () => {
    store().openRoute(tab("other"), none);
    store().openRoute(tab("p"), new Set([tab("p").id]));
    store().openRoute(tab("p"), none);
    expect(ids()).toEqual(["other", "p"]);
    expect(store().activeId).toBe(tab("p").id);
  });

  it("drops a stored copy of a tab that became pinned", () => {
    store().openRoute(tab("a"), none);
    store().openRoute(tab("a"), new Set([tab("a").id]));
    expect(ids()).toEqual([]);
    expect(store().activeId).toBe(tab("a").id);
  });

  it("#239/AC-3 drops every stored copy of a pinned chat, so regular indexes match the strip", () => {
    store().open(tab("a"));
    store().open(tab("b"));
    store().open(tab("c"));
    store().openRoute(tab("c"), new Set([tab("a").id]));
    expect(ids()).toEqual(["b", "c"]);
  });

  it("appends when the active tab holds a surface", () => {
    store().open(tab("a", "files"));
    store().openRoute(tab("b"), none);
    expect(ids()).toEqual(["a", "b"]);
  });

  it("#239/AC-4 appends once for the requested tab, then replaces again", () => {
    store().openRoute(tab("a"), none);
    store().requestNewTab(tab("b").id);
    store().openRoute(tab("b"), none);
    expect(ids()).toEqual(["a", "b"]);
    store().openRoute(tab("c"), none);
    expect(ids()).toEqual(["a", "c"]);
  });

  it("ignores a request made for another tab and clears it", () => {
    store().openRoute(tab("a"), none);
    store().requestNewTab(tab("x").id);
    store().openRoute(tab("b"), none);
    expect(ids()).toEqual(["b"]);
    store().openRoute(tab("x"), none);
    expect(ids()).toEqual(["x"]);
  });

  it("does not record a request for a tab that already exists", () => {
    store().openRoute(tab("a"), none);
    store().requestNewTab(tab("a").id);
    expect(store().newTabRequest).toBeNull();
  });

  it("lets a stale request expire", () => {
    vi.useFakeTimers();
    store().openRoute(tab("a"), none);
    store().requestNewTab(tab("b").id);
    vi.advanceTimersByTime(60_000);
    store().openRoute(tab("b"), none);
    expect(ids()).toEqual(["b"]);
  });

  it("cancelNewTabRequest drops a pending request", () => {
    store().openRoute(tab("a"), none);
    store().requestNewTab(tab("b").id);
    store().cancelNewTabRequest();
    store().openRoute(tab("b"), none);
    expect(ids()).toEqual(["b"]);
  });

  it("replaces a plain draft tab", () => {
    store().openRoute(draft("d1"), none);
    store().openRoute(tab("a"), none);
    expect(ids()).toEqual(["a"]);
  });

  it("keeps promote working for drafts", () => {
    store().openRoute(draft("d1"), none);
    store().promote("draft:d1", server("a"));
    expect(store().tabs.map((entry) => entry.id)).toEqual([tab("a").id]);
    expect(store().activeId).toBe(tab("a").id);
  });

  it("does nothing when the strip is disabled", () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, centralWorkspaceTabsEnabled: false });
    store().openRoute(tab("a"), none);
    expect(ids()).toEqual([]);
  });
});

describe("pinnedWorkspaceTabs", () => {
  const shell = (name: string, pinOrderKey: string | null, pinnedAt: string | null) => ({
    environmentId: env,
    id: ThreadId.make(name),
    title: name,
    pinnedAt,
    pinOrderKey,
  });
  it("#239/AC-3 lists only pinned threads ordered by pinOrderKey", () => {
    const result = pinnedWorkspaceTabs([
      shell("b", "b", "2026-01-01"),
      shell("x", null, null),
      shell("a", "a", "2026-01-01"),
    ]);
    expect(result.map((entry) => entry.title)).toEqual(["a", "b"]);
    expect(result[0]?.id).toBe(tab("a").id);
  });
});

describe("cycleWorkspaceTabs", () => {
  it("cycles pinned tabs first, then regular tabs, wrapping", () => {
    const order = [tab("p"), tab("a"), tab("b")];
    expect(cycleWorkspaceTabs(order, tab("p").id, 1)?.title).toBe("a");
    expect(cycleWorkspaceTabs(order, tab("b").id, 1)?.title).toBe("p");
    expect(cycleWorkspaceTabs(order, tab("p").id, -1)?.title).toBe("b");
    expect(cycleWorkspaceTabs([], null, 1)).toBeNull();
  });
});

describe("isPinnedTabId", () => {
  it("accepts a chat tab id and rejects drafts, surfaces and garbage", () => {
    expect(isPinnedTabId(tab("a").id)).toBe(true);
    expect(isPinnedTabId(tab("a", "files").id)).toBe(false);
    expect(isPinnedTabId(draft("d1").id)).toBe(false);
    expect(isPinnedTabId("not json")).toBe(false);
  });
});
