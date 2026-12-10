import { describe, expect, it } from "vite-plus/test";
import { EMPTY_CHAT_GROUP_STATE } from "@t3tools/contracts";
import {
  chatGroupsFromState,
  mergeChatGroupState,
  mutateChatGroupState,
  updateChatGroupState,
} from "./chatGroups.ts";

describe("chat group synchronization", () => {
  it("preserves legacy ids, names, memberships and concurrent changes across environments", () => {
    const legacy = [
      {
        id: "platform",
        name: "Platform",
        collapsed: true,
        threadKeys: ["local:same", "remote:same"],
      },
    ];
    const seed = updateChatGroupState(null, [], legacy, "migration");
    expect(chatGroupsFromState(seed)).toEqual([
      { id: "platform", name: "Platform", threadKeys: legacy[0]!.threadKeys },
    ]);
    expect(updateChatGroupState(seed, legacy, legacy, "reopen")).toBe(seed);
    const local = mutateChatGroupState(
      seed,
      { action: "move", groupId: null, threadKeys: ["local:same"] },
      "local",
    );
    const remote = mutateChatGroupState(
      seed,
      { action: "rename", groupId: "platform", name: "Platform work" },
      "remote",
    );
    const merged = mergeChatGroupState(local, remote);
    expect(chatGroupsFromState(merged)).toEqual([
      { id: "platform", name: "Platform work", threadKeys: ["remote:same"] },
    ]);
    expect(mergeChatGroupState(merged, local)).toBe(merged);
    expect(mergeChatGroupState(merged, remote)).toBe(merged);
    expect(mergeChatGroupState(remote, local)).toEqual(merged);
    const removed = mutateChatGroupState(
      merged,
      { action: "remove", groupId: "platform" },
      "local",
    );
    expect(chatGroupsFromState(mergeChatGroupState(removed, seed))).toEqual([]);
    expect(removed.chats["remote:same"]).toEqual(merged.chats["remote:same"]);
  });
  it("converges when two offline clients move the same chat differently", () => {
    const first = mutateChatGroupState(
      EMPTY_CHAT_GROUP_STATE,
      { action: "create", groupId: "a", name: "A" },
      "seed",
    );
    const seed = mutateChatGroupState(first, { action: "create", groupId: "b", name: "B" }, "seed");
    const a = mutateChatGroupState(
      seed,
      { action: "move", groupId: "a", threadKeys: ["remote:chat"] },
      "a",
    );
    const b = mutateChatGroupState(
      seed,
      { action: "move", groupId: "b", threadKeys: ["remote:chat"] },
      "b",
    );
    expect(mergeChatGroupState(a, b)).toEqual(mergeChatGroupState(b, a));
    expect(mergeChatGroupState(a, b).chats["remote:chat"]?.groupId).toBe("b");
  });
});
