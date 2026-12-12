import { scopedThreadKey } from "@t3tools/client-runtime/environment";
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
          activeId: tabs.some((tab) => tab.id === data.activeId) ? data.activeId! : null,
        };
      },
    },
  ),
);
