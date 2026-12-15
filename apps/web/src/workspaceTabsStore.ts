import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { ThreadRouteTarget } from "./threadRoutes";
import { getClientSettings } from "./hooks/useSettings";
import { resolveStorage } from "./lib/storage";

export interface WorkspaceTab {
  id: string;
  target: ThreadRouteTarget;
  title: string;
  surfaceId?: string;
}

export function workspaceTargetKey(target: ThreadRouteTarget): string {
  return target.kind === "server" ? scopedThreadKey(target.threadRef) : `draft:${target.draftId}`;
}

export function workspaceTabId(target: ThreadRouteTarget, surfaceId?: string): string {
  return JSON.stringify([workspaceTargetKey(target), surfaceId ?? null]);
}

const enabled = () => getClientSettings().centralWorkspaceTabsEnabled;

interface WorkspaceTabsState {
  tabs: WorkspaceTab[];
  closed: WorkspaceTab[];
  activeId: string | null;
  open: (tab: WorkspaceTab) => void;
  remember: (tab: WorkspaceTab) => void;
  close: (id: string) => WorkspaceTab | null;
  reopen: () => WorkspaceTab | null;
  move: (id: string, index: number) => void;
  promote: (draftKey: string, target: ThreadRouteTarget) => void;
  newTabRequested: boolean;
  activate: (id: string) => void;
  requestNewTab: () => void;
  openRoute: (tab: WorkspaceTab, pinnedIds: ReadonlySet<string>) => void;
}

type PinnedShell = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "title" | "pinnedAt" | "pinOrderKey"
>;

/** Pinned tabs are derived from server pins, so they are never stored in `tabs`. */
export function pinnedWorkspaceTabs(shells: ReadonlyArray<PinnedShell>): WorkspaceTab[] {
  return shells
    .filter((shell) => shell.pinnedAt != null)
    .toSorted((left, right) => (left.pinOrderKey ?? "").localeCompare(right.pinOrderKey ?? ""))
    .map((shell) => {
      const target: ThreadRouteTarget = {
        kind: "server",
        threadRef: scopeThreadRef(shell.environmentId, shell.id),
      };
      return { id: workspaceTabId(target), target, title: shell.title };
    });
}

/** The tab one step from the active one in `order`, wrapping; pass pinned tabs first. */
export function cycleWorkspaceTabs(
  order: ReadonlyArray<WorkspaceTab>,
  activeId: string | null,
  step: 1 | -1,
): WorkspaceTab | null {
  if (order.length === 0) return null;
  const index = order.findIndex((entry) => entry.id === activeId);
  return order[(index + step + order.length) % order.length] ?? null;
}

function validTab(value: unknown): value is WorkspaceTab {
  if (typeof value !== "object" || value === null) return false;
  const tab = value as Partial<WorkspaceTab>;
  if (typeof tab.id !== "string" || typeof tab.title !== "string") return false;
  if (tab.surfaceId !== undefined && typeof tab.surfaceId !== "string") return false;
  const target = tab.target;
  if (!target || typeof target !== "object") return false;
  if (target.kind === "draft")
    return typeof target.draftId === "string" && tab.id === workspaceTabId(target, tab.surfaceId);
  return (
    target.kind === "server" &&
    typeof target.threadRef?.environmentId === "string" &&
    typeof target.threadRef?.threadId === "string" &&
    tab.id === workspaceTabId(target, tab.surfaceId)
  );
}

export const useWorkspaceTabsStore = create<WorkspaceTabsState>()(
  persist(
    (set, get) => ({
      tabs: [],
      closed: [],
      activeId: null,
      newTabRequested: false,
      activate: (id) => {
        if (!enabled()) return;
        if (get().activeId !== id) set({ activeId: id });
      },
      requestNewTab: () => {
        if (enabled()) set({ newTabRequested: true });
      },
      openRoute: (tab, pinnedIds) => {
        if (!enabled()) return;
        const state = get();
        if (state.newTabRequested) set({ newTabRequested: false });
        if (pinnedIds.has(tab.id)) {
          if (state.tabs.some((entry) => entry.id === tab.id))
            set({ tabs: state.tabs.filter((entry) => entry.id !== tab.id) });
          state.activate(tab.id);
          return;
        }
        const index = state.tabs.findIndex((entry) => entry.id === state.activeId);
        const active = state.tabs[index];
        const replaceable =
          !state.newTabRequested &&
          active !== undefined &&
          active.surfaceId === undefined &&
          !pinnedIds.has(active.id) &&
          !state.tabs.some((entry) => entry.id === tab.id);
        if (!replaceable) {
          state.open(tab);
          return;
        }
        set({
          tabs: state.tabs.map((entry, at) => (at === index ? tab : entry)),
          activeId: tab.id,
          closed: [active, ...state.closed.filter((entry) => entry.id !== active.id)].slice(0, 20),
        });
      },
      remember: (tab) => {
        if (!enabled()) return;
        set((state) => {
          const existing = state.tabs.find((entry) => entry.id === tab.id);
          if (existing?.title === tab.title) return state;
          return {
            tabs: existing
              ? state.tabs.map((entry) => (entry.id === tab.id ? tab : entry))
              : [...state.tabs, tab],
          };
        });
      },
      open: (tab) => {
        if (!enabled()) return;
        get().remember(tab);
        if (get().activeId !== tab.id) set({ activeId: tab.id });
      },
      close: (id) => {
        if (!enabled()) return null;
        const state = get();
        const index = state.tabs.findIndex((tab) => tab.id === id);
        const tab = state.tabs[index];
        if (!tab) return null;
        const tabs = state.tabs.filter((entry) => entry.id !== id);
        const activeId =
          state.activeId === id ? (tabs[Math.max(0, index - 1)]?.id ?? null) : state.activeId;
        set({
          tabs,
          activeId,
          closed: [tab, ...state.closed.filter((entry) => entry.id !== id)].slice(0, 20),
        });
        return tabs.find((entry) => entry.id === activeId) ?? null;
      },
      reopen: () => {
        if (!enabled()) return null;
        const [tab, ...closed] = get().closed;
        if (!tab) return null;
        set({ closed });
        get().open(tab);
        return tab;
      },
      move: (id, index) => {
        if (!enabled()) return;
        set((state) => {
          const from = state.tabs.findIndex((tab) => tab.id === id);
          if (from < 0) return state;
          const tabs = [...state.tabs];
          tabs.splice(Math.max(0, Math.min(index, tabs.length - 1)), 0, ...tabs.splice(from, 1));
          return { tabs };
        });
      },
      promote: (draftKey, target) => {
        if (!enabled()) return;
        set((state) => {
          const tabs = state.tabs.map((tab) =>
            workspaceTargetKey(tab.target) === draftKey
              ? { ...tab, id: workspaceTabId(target, tab.surfaceId), target }
              : tab,
          );
          const activeId =
            tabs[state.tabs.findIndex((tab) => tab.id === state.activeId)]?.id ?? state.activeId;
          return {
            tabs: tabs.filter(
              (tab, index) => tabs.findIndex((entry) => entry.id === tab.id) === index,
            ),
            activeId,
          };
        });
      },
    }),
    {
      name: "ahrena:workspace-tabs:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: ({ tabs, closed, activeId }) => ({ tabs, closed, activeId }),
      merge: (saved, current) => {
        if (!saved || typeof saved !== "object") return current;
        const data = saved as Partial<WorkspaceTabsState>;
        const tabs = Array.isArray(data.tabs)
          ? data.tabs
              .filter(validTab)
              .filter((tab, index, all) => all.findIndex((entry) => entry.id === tab.id) === index)
          : [];
        return {
          ...current,
          tabs,
          closed: Array.isArray(data.closed) ? data.closed.filter(validTab).slice(0, 20) : [],
          activeId: typeof data.activeId === "string" ? data.activeId : null,
        };
      },
    },
  ),
);
