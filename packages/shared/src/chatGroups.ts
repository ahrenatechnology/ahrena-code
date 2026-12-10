import {
  EMPTY_CHAT_GROUP_STATE,
  type ChatGroupSyncState,
  type ChatGroupMutation,
} from "@t3tools/contracts";

type Stamp = { readonly clock: number; readonly actor: string };
const newer = (a: Stamp, b: Stamp) =>
  a.clock > b.clock || (a.clock === b.clock && a.actor > b.actor);
function mergeEntries<T extends Stamp>(
  a: Readonly<Record<string, T>>,
  b: Readonly<Record<string, T>>,
) {
  let result = a;
  for (const [key, value] of Object.entries(b)) {
    const previous = Object.hasOwn(a, key) ? a[key] : undefined;
    if (!previous || newer(value, previous)) {
      if (result === a) result = { ...a };
      Object.defineProperty(result, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return result;
}

// Per-chat registers keep concurrent moves of different chats; tombstones prevent offline resurrection.
export function mergeChatGroupState(
  a: ChatGroupSyncState,
  b: ChatGroupSyncState,
): ChatGroupSyncState {
  const groups = mergeEntries(a.groups, b.groups);
  const chats = mergeEntries(a.chats, b.chats);
  return groups === a.groups && chats === a.chats ? a : { groups, chats };
}
export function mutateChatGroupState(
  state: ChatGroupSyncState,
  mutation: ChatGroupMutation,
  actor: string,
): ChatGroupSyncState {
  const clock =
    [...Object.values(state.groups), ...Object.values(state.chats)].reduce(
      (max, entry) => Math.max(max, entry.clock),
      0,
    ) + 1;
  const stamp = { clock, actor };
  if (mutation.action === "move") {
    if (
      mutation.groupId !== null &&
      (!Object.hasOwn(state.groups, mutation.groupId) || state.groups[mutation.groupId]?.deleted)
    )
      throw new Error("Group not found");
    return {
      ...state,
      chats: {
        ...state.chats,
        ...Object.fromEntries(
          mutation.threadKeys.map((key) => [key, { ...stamp, groupId: mutation.groupId }]),
        ),
      },
    };
  }
  const previous = Object.hasOwn(state.groups, mutation.groupId)
    ? state.groups[mutation.groupId]
    : undefined;
  if (mutation.action !== "create" && (!previous || previous.deleted))
    throw new Error("Group not found");
  if (mutation.action === "create" && previous && !previous.deleted) return state;
  return {
    ...state,
    groups: {
      ...state.groups,
      [mutation.groupId]: {
        ...stamp,
        name: mutation.action === "remove" ? previous!.name : mutation.name,
        order: previous?.order ?? Object.keys(state.groups).length,
        deleted: mutation.action === "remove",
      },
    },
  };
}
export function chatGroupsFromState(state: ChatGroupSyncState) {
  return Object.entries(state.groups)
    .filter(([, group]) => !group.deleted)
    .sort(([a, av], [b, bv]) => av.order - bv.order || a.localeCompare(b))
    .map(([id, group]) => ({
      id,
      name: group.name,
      threadKeys: Object.entries(state.chats)
        .filter(([, chat]) => chat.groupId === id)
        .map(([key]) => key),
    }));
}
type LocalGroup = {
  readonly id: string;
  readonly name: string;
  readonly threadKeys: readonly string[];
  readonly collapsed: boolean;
};
export function updateChatGroupState(
  state: ChatGroupSyncState | null,
  before: readonly LocalGroup[],
  after: readonly LocalGroup[],
  actor: string,
): ChatGroupSyncState {
  let next = state ?? EMPTY_CHAT_GROUP_STATE;
  if (state === null) before = [];
  const prior = new Map(before.map((g) => [g.id, g]));
  for (const group of after) {
    const existing = prior.get(group.id);
    if (!existing)
      next = mutateChatGroupState(
        next,
        { action: "create", groupId: group.id, name: group.name },
        actor,
      );
    else if (existing.name !== group.name)
      next = mutateChatGroupState(
        next,
        { action: "rename", groupId: group.id, name: group.name },
        actor,
      );
  }
  for (const group of before)
    if (!after.some((g) => g.id === group.id))
      next = mutateChatGroupState(next, { action: "remove", groupId: group.id }, actor);
  const oldAssignments = new Map(
    before.flatMap((g) => g.threadKeys.map((key) => [key, g.id] as const)),
  );
  const assignments = new Map(
    after.flatMap((g) => g.threadKeys.map((key) => [key, g.id] as const)),
  );
  const moves = new Map<string | null, string[]>();
  for (const key of new Set([...oldAssignments.keys(), ...assignments.keys()])) {
    const groupId = assignments.get(key) ?? null;
    if (groupId !== (oldAssignments.get(key) ?? null)) {
      const keys = moves.get(groupId) ?? [];
      keys.push(key);
      moves.set(groupId, keys);
    }
  }
  for (const [groupId, threadKeys] of moves)
    next = mutateChatGroupState(next, { action: "move", groupId, threadKeys }, actor);
  return next;
}
