import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderEffectiveSettings,
  type ProviderSettingRow,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSheetView,
  CLOSED_SHEET,
  configWithAppValue,
  createSheetFlow,
  overlayAppValues,
  readFailureReason,
  rowEditForView,
  sheetReducer,
  type AppValues,
  type ReadOutcome,
  type ReadSource,
  type SheetAction,
  type SheetState,
  type SheetTarget,
  type ViewInput,
} from "./ProviderEffectiveSettings.logic";

const target: SheetTarget = {
  instanceId: ProviderInstanceId.make("claude"),
  driver: ProviderDriverKind.make("claude"),
  providerLabel: "Claude",
};
const compaction: ProviderSettingRow = {
  id: "autoCompaction",
  key: "autoCompactWindow",
  value: "300000",
  source: "appSetting",
  editable: true,
};
const model: ProviderSettingRow = {
  id: "model",
  key: "model",
  value: "opus",
  source: "providerFile",
  sourcePath: "~/.claude/settings.json",
  editable: false,
};
const settings = (over: Partial<ProviderEffectiveSettings> = {}): ProviderEffectiveSettings => ({
  driver: "claude" as ProviderEffectiveSettings["driver"],
  rows: [model, compaction],
  unreadableFiles: [],
  nothingConfigured: false,
  limitedPermissions: false,
  ...over,
});
const app: AppValues = {
  autoCompactWindow: "300000",
  idleCompaction: "default",
  launchArgs: "",
  binaryPath: "",
};
const input = (over: Partial<ViewInput> = {}): ViewInput => ({
  connected: true,
  canEdit: true,
  app,
  formatTime: (at) => `t${at}`,
  ...over,
});
const read = (s: ProviderEffectiveSettings): ReadOutcome => ({ _tag: "Read", settings: s });
const run = (actions: ReadonlyArray<SheetAction>, from: SheetState = CLOSED_SHEET): SheetState =>
  actions.reduce(sheetReducer, from);
const ready = (): SheetState =>
  run([
    { type: "opened", target },
    { type: "readFinished", outcome: read(settings()), at: 1 },
  ]);

describe("edit flow", () => {
  it("#276/AC-1 moves editing, invalid, editing, saving, saved, and offers the saved row", () => {
    const editing = run(
      [{ type: "editStarted", rowId: "autoCompaction", draft: "300000" }],
      ready(),
    );
    expect(editing.edit?.phase).toBe("editing");
    const invalid = run([{ type: "draftChanged", draft: "50000" }], editing);
    expect(invalid.edit?.phase).toBe("invalid");
    expect(run([{ type: "saveStarted" }], invalid).edit?.phase).toBe("invalid");
    const valid = run([{ type: "draftChanged", draft: "350000" }], invalid);
    expect(valid.edit?.phase).toBe("editing");
    const saving = run([{ type: "saveStarted" }], valid);
    expect(saving.edit?.phase).toBe("saving");
    const saved = run([{ type: "saveSucceeded" }], saving);
    expect(saved.edit).toBeUndefined();
    expect(saved.savedRowId).toBe("autoCompaction");
  });

  it("#276/AC-1 keeps the draft when the save fails, and a retry sends it again", () => {
    const failed = run(
      [
        { type: "editStarted", rowId: "autoCompaction", draft: "350000" },
        { type: "saveStarted" },
        { type: "draftChanged", draft: "999999" },
        { type: "saveFailed" },
      ],
      ready(),
    );
    expect(failed.edit).toEqual({ rowId: "autoCompaction", draft: "350000", phase: "failed" });
    expect(run([{ type: "saveStarted" }], failed).edit?.phase).toBe("saving");
  });

  it("an empty draft is valid (the default) and a second edit does not replace the open draft", () => {
    const empty = run([{ type: "editStarted", rowId: "autoCompaction", draft: "" }], ready());
    expect(empty.edit?.phase).toBe("editing");
    const other = run([{ type: "editStarted", rowId: "idleCompaction", draft: "x" }], empty);
    expect(other.edit?.rowId).toBe("autoCompaction");
  });
});

describe("closing and stale values", () => {
  it("#276/AC-2 ignores a read that lands after a close", () => {
    const closed = run([{ type: "closed" }], ready());
    expect(closed.open).toBe(false);
    expect(run([{ type: "readFinished", outcome: read(settings()), at: 2 }], closed)).toEqual(
      closed,
    );
  });

  it("#276/AC-2 keeps the last values marked outdated, with edits off, when a re-read fails or the connection drops", () => {
    const failedRefresh = run(
      [
        { type: "readStarted" },
        { type: "readFinished", outcome: { _tag: "Unreachable", reason: "timeout" }, at: 2 },
      ],
      ready(),
    );
    const view = buildSheetView(failedRefresh, input());
    expect(view).toMatchObject({ status: "ready", connectionLost: true, refreshing: false });
    const dropped = buildSheetView(ready(), input({ connected: false }));
    expect(dropped).toMatchObject({ status: "ready", connectionLost: true });
    const editing = run([{ type: "editStarted", rowId: "autoCompaction", draft: "1" }], ready());
    expect(rowEditForView(editing, input({ connected: false }))).toBeUndefined();
    expect(rowEditForView(editing, input())?.rowId).toBe("autoCompaction");
  });

  it("shows no values when the first read fails", () => {
    const state = run([
      { type: "opened", target },
      { type: "readFinished", outcome: { _tag: "Unreachable", reason: "refused" }, at: 1 },
    ]);
    expect(buildSheetView(state, input())).toEqual({ status: "unreachable", reason: "refused" });
  });
});

describe("limited permissions", () => {
  it("makes every row read-only when the session lacks a scope, even if the server said editable", () => {
    const view = buildSheetView(ready(), input({ canEdit: false }));
    expect(view.status === "ready" && view.settings.limitedPermissions).toBe(true);
    const server = buildSheetView(
      run([
        { type: "opened", target },
        { type: "readFinished", outcome: read(settings({ limitedPermissions: true })), at: 1 },
      ]),
      input(),
    );
    expect(server.status === "ready" && server.settings.limitedPermissions).toBe(true);
  });
});

describe("read failures", () => {
  it("maps to the closed reason set from the error's tag and code, never its text", () => {
    expect(readFailureReason({ _tag: "EnvironmentAuthorizationError", message: "token abc" })).toBe(
      "refused",
    );
    expect(readFailureReason({ name: "TimeoutError", message: "host 10.0.0.1" })).toBe("timeout");
    expect(readFailureReason({ code: "ECONNREFUSED" })).toBe("refused");
    expect(readFailureReason(new Error("secret /home/x/.claude"))).toBe("failed");
    expect(readFailureReason("boom")).toBe("failed");
    expect(readFailureReason(null)).toBe("failed");
  });
});

describe("one source of truth for app-owned values", () => {
  it("shows the stored value and source over a stale read, and keeps provider-owned rows", () => {
    const stale = settings({
      rows: [model, { ...compaction, value: "200000", source: "providerFile", editable: true }],
    });
    const next = overlayAppValues(stale, { ...app, autoCompactWindow: "350000" });
    expect(next.rows[0]).toEqual(model);
    expect(next.rows[1]).toMatchObject({
      id: "autoCompaction",
      value: "350000",
      source: "appSetting",
      key: "autoCompactWindow",
    });
    expect(overlayAppValues(stale, { ...app, autoCompactWindow: "" }).rows[1]).toEqual(
      stale.rows[1],
    );
  });

  it("writes the same config key the editor's Execution section writes, and omits it when emptied", () => {
    expect(
      configWithAppValue({ binaryPath: "/x", launchArgs: "--a" }, "autoCompaction", " 350000 "),
    ).toEqual({ binaryPath: "/x", launchArgs: "--a", autoCompactWindow: "350000" });
    expect(
      configWithAppValue({ autoCompactWindow: "350000" }, "autoCompaction", ""),
    ).toBeUndefined();
    expect(
      configWithAppValue({ idleCompaction: "onReturn" }, "idleCompaction", "default"),
    ).toBeUndefined();
  });
});

describe("answers that outlive what asked for them", () => {
  /** Drives the real flow with the real reducer; each read stays pending until the test settles it. */
  function harness() {
    let state = CLOSED_SHEET;
    const dispatch = (action: SheetAction) => {
      state = sheetReducer(state, action);
    };
    const pending: Array<(outcome: ReadOutcome) => void> = [];
    const source: ReadSource = {
      read: () =>
        new Promise<ReadOutcome>((resolve) => {
          pending.push(resolve);
        }),
      now: () => 1,
    };
    return { flow: createSheetFlow(dispatch), source, pending, dispatch, state: () => state };
  }

  it("a read started by an open lands after a refresh, a close and a reopen", async () => {
    const h = harness();
    h.flow.open(target, h.source);
    h.flow.refresh(target.instanceId, h.source);
    h.flow.close();
    h.flow.open(target, h.source);
    expect(h.pending).toHaveLength(3);
    h.pending[2]?.(read(settings()));
    await Promise.resolve();
    expect(h.state().read).toMatchObject({ kind: "ready", stale: false });
    h.pending[0]?.({ _tag: "Unreachable", reason: "failed" });
    await Promise.resolve();
    expect(h.state().read).toMatchObject({ kind: "ready", stale: false });
  });

  it("opens without a read when the environment is not connected", async () => {
    const h = harness();
    h.flow.openDisconnected(target, () => 7);
    await Promise.resolve();
    expect(h.pending).toHaveLength(0);
    expect(h.state().read).toEqual({ kind: "unreachable", reason: "failed" });
  });

  it("a rejected save fails the save and leaves the edit open", async () => {
    const h = harness();
    h.flow.open(target, h.source);
    h.pending[0]?.(read(settings()));
    await Promise.resolve();
    h.dispatch({ type: "editStarted", rowId: "autoCompaction", draft: "350000" });
    h.flow.save(target.instanceId, () => Promise.reject(new Error("x")), h.source);
    await Promise.resolve();
    await Promise.resolve();
    expect(h.state().edit?.phase).toBe("failed");
  });

  it("refresh during saving still settles the save", async () => {
    const h = harness();
    h.flow.open(target, h.source);
    h.pending[0]?.(read(settings()));
    await Promise.resolve();
    h.dispatch({ type: "editStarted", rowId: "autoCompaction", draft: "350000" });
    h.flow.save(target.instanceId, () => Promise.resolve(true), h.source);
    h.flow.refresh(target.instanceId, h.source);
    await Promise.resolve();
    expect(h.state().savedRowId).toBe("autoCompaction");
  });
});
