import type { ClientSettings } from "@t3tools/contracts/settings";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  asksUserAfterCompletedRun,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";

export const PINNED_CHAT_GROUP_ID = "__ahrena_pinned__";
export const RECENT_CHAT_GROUP_ID = "__ahrena_recent__";
export type ChatListSort = "group" | "recent";
export type ChatGroup = ClientSettings["sidebarChatGroups"][number];
export type ChatStatus = "attention" | "working" | "snoozed" | "settled" | "idle" | "problem";
export type ChatStatusFilter = "all" | ChatStatus;
const chatKey = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

export function chatStatus(thread: EnvironmentThreadShell, now: string): ChatStatus {
  // A question in the reply text is the softest request: a snooze or a settle by the user holds it.
  const status = resolveThreadListStatus({ ...thread, latestRunAsksUser: false });
  if (status === "approval" || status === "input" || status === "request") return "attention";
  if (effectiveSnoozed(thread, { now })) return "snoozed";
  if (status === "working" || status === "preparing" || status === "waiting") return "working";
  if (thread.settledOverride === "settled") return "settled";
  if (asksUserAfterCompletedRun(thread)) return "attention";
  if (status === "failed" || status === "limited" || status === "offline") return "problem";
  return "idle";
}

export function moveChatsToGroup(
  groups: readonly ChatGroup[],
  keys: readonly string[],
  target: string | null,
): ChatGroup[] {
  if (target !== null && !groups.some((group) => group.id === target)) return [...groups];
  const moving = new Set(keys);
  return groups.map((group) => ({
    ...group,
    threadKeys: [
      ...group.threadKeys.filter((key) => !moving.has(key)),
      ...(group.id === target ? [...moving] : []),
    ],
    collapsed: group.id === target ? false : group.collapsed,
  }));
}

export function groupChats(
  groups: readonly ChatGroup[],
  threads: readonly EnvironmentThreadShell[],
  filter: ChatStatusFilter,
  now: string,
  ungroupedCollapsed = false,
  pinnedCollapsed = false,
  pinnedGroupIds: readonly string[] = [],
  hidePinned = false,
) {
  const assigned = new Set<string>();
  const pinnedGroups = new Set(pinnedGroupIds);
  const pinned =
    hidePinned && filter !== "all"
      ? []
      : threads.filter((thread) => thread.pinnedAt !== null && thread.pinnedAt !== undefined);
  return [
    ...(pinned.length
      ? [
          {
            id: PINNED_CHAT_GROUP_ID,
            name: "",
            collapsed: pinnedCollapsed,
            threadKeys: pinned.map(chatKey),
          },
        ]
      : []),
    ...groups,
    { id: "", name: "", collapsed: ungroupedCollapsed, threadKeys: [] },
  ]
    .map((group) => {
      const keys = new Set(group.threadKeys);
      const members = threads.filter((thread) => {
        const key = chatKey(thread);
        if (assigned.has(key) || (group.id !== "" && !keys.has(key))) return false;
        assigned.add(key);
        return true;
      });
      return {
        group,
        members,
        threads: members.filter((thread) => filter === "all" || chatStatus(thread, now) === filter),
      };
    })
    .filter((entry) => filter === "all" || entry.threads.length > 0)
    .sort((a, b) => {
      const priority = (id: string) =>
        id === PINNED_CHAT_GROUP_ID ? 0 : id === "" ? 3 : pinnedGroups.has(id) ? 1 : 2;
      return priority(a.group.id) - priority(b.group.id);
    });
}

/** Every chat in one list, last updated first, with pinned chats on top. */
export function recentChats(
  threads: readonly EnvironmentThreadShell[],
  filter: ChatStatusFilter,
  now: string,
  hidePinned = false,
): ReturnType<typeof groupChats> {
  const isPinned = (thread: EnvironmentThreadShell) => thread.pinnedAt != null;
  const byUpdatedAt = threads.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  // With pinned chats in the tab strip they leave the full list, and a status filter lists them
  // among the rest.
  const members = hidePinned
    ? byUpdatedAt.filter((thread) => filter !== "all" || !isPinned(thread))
    : [...byUpdatedAt.filter(isPinned), ...byUpdatedAt.filter((thread) => !isPinned(thread))];
  const shown = members.filter((thread) => filter === "all" || chatStatus(thread, now) === filter);
  if (filter !== "all" && shown.length === 0) return [];
  return [
    {
      group: { id: RECENT_CHAT_GROUP_ID, name: "", collapsed: false, threadKeys: [] },
      members,
      threads: shown,
    },
  ];
}

export function selectStatusTabThreads(
  threads: readonly EnvironmentThreadShell[],
  settledCount: number,
  options: { readonly matchesAgent: ((thread: EnvironmentThreadShell) => boolean) | null },
): { threads: readonly EnvironmentThreadShell[]; settledCount: number } {
  const { matchesAgent } = options;
  const kept = matchesAgent === null ? threads : threads.filter(matchesAgent);
  const isSettled = (thread: EnvironmentThreadShell) => thread.settledOverride === "settled";
  const removedSettled = threads.filter(isSettled).length - kept.filter(isSettled).length;
  return { threads: kept, settledCount: Math.max(0, settledCount - removedSettled) };
}
