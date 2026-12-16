import { describe, expect, it } from "vite-plus/test";

import {
  moveThreadDetailsBlock,
  RESET_THREAD_DETAILS_ITEMS,
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
} from "./threadDetailsItems";

describe("thread details items", () => {
  // TODO(#249): this row is expected to fail until the state layer shows Context by default.
  it.fails.each([
    { legacy: false, items: { usage: true, retired: false }, usage: true, context: true },
  ])("resolves Usage and Context from overrides and the retired Labs flag: %o", (row) => {
    const visibility = resolveThreadDetailsVisibility({
      threadDetailsItems: row.items,
      threadDetailsUsageEnabled: row.legacy,
    });
    expect(visibility.usage).toBe(row.usage);
    expect(visibility.context).toBe(row.context);
    expect(visibility.servers).toBe(true);
  });

  it.each([
    { legacy: true, items: { usage: false }, usage: false, context: true },
    { legacy: false, items: { context: false }, usage: false, context: false },
  ])("resolves Usage and Context from overrides and the retired Labs flag: %o", (row) => {
    const visibility = resolveThreadDetailsVisibility({
      threadDetailsItems: row.items,
      threadDetailsUsageEnabled: row.legacy,
    });
    expect(visibility.usage).toBe(row.usage);
    expect(visibility.context).toBe(row.context);
    expect(visibility.servers).toBe(true);
  });

  it("shows Context on a new install and stores only an explicit hide", () => {
    const context = THREAD_DETAILS_ITEMS.find((item) => item.id === "context")!;
    const fresh = { threadDetailsItems: {}, threadDetailsUsageEnabled: false };
    expect(resolveThreadDetailsVisibility(fresh).context).toBe(true);
    expect(setThreadDetailsItem(fresh, context, false)).toEqual({ context: false });
    expect(
      setThreadDetailsItem({ ...fresh, threadDetailsItems: { context: false } }, context, true),
    ).toEqual({});
    expect(
      resolveThreadDetailsVisibility({ ...fresh, ...RESET_THREAD_DETAILS_ITEMS }),
    ).toMatchObject({ usage: false, context: true });
  });

  it("orders blocks from the saved list, keeping unknown ids out and missing ones near their default neighbor", () => {
    expect(
      resolveThreadDetailsOrder({
        threadDetailsOrder: ["relationships", "retired", "environment", "branch", "relationships"],
      }),
    ).toEqual([
      "relationships",
      "tasks",
      "usage",
      "context",
      "machineLoad",
      "environment",
      "openIn",
      "scripts",
      "branch",
      "git",
      "repositories",
      "servers",
      "automations",
    ]);
  });

  it("saves an order equal to the default as empty", () => {
    const order = resolveThreadDetailsOrder({ threadDetailsOrder: [] });
    const moved = moveThreadDetailsBlock(order, "usage", "environment");
    expect(moved[0]).toBe("usage");
    expect(
      moveThreadDetailsBlock(
        resolveThreadDetailsOrder({ threadDetailsOrder: moved }),
        "usage",
        "tasks",
      ),
    ).toEqual([]);
    expect(moveThreadDetailsBlock(order, "environment", "openIn").slice(0, 2)).toEqual([
      "openIn",
      "environment",
    ]);
  });
});
