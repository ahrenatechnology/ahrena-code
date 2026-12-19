import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it("#239/AC-4 offers Open in new tab only when asked, and it needs no operate scope", () => {
    expect(
      buildThreadActionMenuItems(baseState).some((item) => item.id === "open-in-new-tab"),
    ).toBe(false);
    const items = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      canOpenInNewTab: true,
    });
    expect(items.find((item) => item.id === "open-in-new-tab")?.disabled).toBeFalsy();
    expect(threadActionRequiresOperate("open-in-new-tab")).toBe(false);
  });

  it("offers Move to group right below Move to project and above Delete, only when groups are on", () => {
    const withMove = { ...baseState, canMoveWorkspace: true };
    expect(
      buildThreadActionMenuItems({ ...withMove, chatGroups: null }).some(
        (item) => item.id === "move-chat-group",
      ),
    ).toBe(false);
    const items = buildThreadActionMenuItems({
      ...withMove,
      chatGroups: [{ id: "g1", name: "Work" }],
    });
    const ids = items.map((item) => item.id);
    expect(ids.indexOf("move-chat-group")).toBe(ids.indexOf("move-workspace") + 1);
    expect(ids.indexOf("move-chat-group")).toBeLessThan(ids.indexOf("delete"));
    const group = items.find((item) => item.id === "move-chat-group");
    expect(group?.children?.map((child) => child.id)).toEqual(["chat-group:g1", "chat-group:"]);
    expect(threadActionRequiresOperate("chat-group:g1")).toBe(false);
  });

  it("keeps Move to group in place when Move to project is not shown", () => {
    const items = buildThreadActionMenuItems({ ...baseState, chatGroups: [] });
    const ids = items.map((item) => item.id);
    expect(ids).toContain("move-chat-group");
    expect(ids.indexOf("move-chat-group")).toBeLessThan(ids.indexOf("delete"));
  });

  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "tags",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "tags",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("offers Tags right after Regenerate title, also where rename is unavailable", () => {
    const ids = (state: ThreadActionMenuState) =>
      buildThreadActionMenuItems(state).map((item) => item.id);
    expect(ids(baseState).indexOf("tags")).toBe(ids(baseState).indexOf("regenerate-title") + 1);
    const items = buildThreadActionMenuItems({ ...baseState, canRename: false });
    expect(items.find((item) => item.id === "tags")?.disabled).toBeFalsy();
    expect(threadActionRequiresOperate("tags")).toBe(true);
  });

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("offers Tags between Regenerate title and Organize", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      grouped: false,
      canMoveWorkspace: true,
      confirmsDelete: false,
      canRename: false,
    });
    const ids = items.map((item) => item.id);
    expect(ids.indexOf("tags")).toBe(ids.indexOf("regenerate-title") + 1);
    expect(ids.indexOf("organize")).toBe(ids.indexOf("tags") + 1);
    expect(items.find((item) => item.id === "tags")?.disabled).toBeFalsy();
  });

  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "tags",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });
});
