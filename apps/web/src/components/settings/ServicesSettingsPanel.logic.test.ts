import type { OwnedMemoryStatus } from "@t3tools/contracts";
import type { OwnedMemoryView } from "./OwnedMemorySection";

import { expect, it, vi } from "vite-plus/test";

import { observeMemory, type MemoryControls } from "./ServicesSettingsPanel.logic";

const ready = {
  state: "ready",
  enabled: true,
  restartCount: 4,
  reason: null,
} satisfies OwnedMemoryStatus;

it("#699 disables stale callbacks after environment or access changes and drops late results", async () => {
  const pending = Promise.withResolvers<OwnedMemoryStatus>();
  const restart = vi.fn(() => pending.promise);
  const show = vi.fn<(view: OwnedMemoryView) => void>();
  const stop = observeMemory({ read: async () => ready, actions: { restart } }, show);
  await Promise.resolve();
  const view = show.mock.lastCall?.[0];
  if (!view || !("actions" in view)) throw new Error("Missing actions");
  expect(view.actions.disable).toBeUndefined();
  view.actions.restart?.();
  view.actions.restart?.();
  expect(restart).toHaveBeenCalledOnce();
  stop();
  pending.resolve(ready);
  await pending.promise;
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ state: "restarting" }));
  const dispose = observeMemory({ read: async () => ready, actions: { restart } }, show);
  await Promise.resolve();
  const old = show.mock.lastCall?.[0];
  if (!old || !("actions" in old)) throw new Error("Missing actions");
  dispose();
  old.actions.restart?.();
  expect(restart).toHaveBeenCalledOnce();
});

it("#699 rereads after rejection and never replays an uncertain command", async () => {
  const read = vi.fn(async () => ready);
  const disable = vi
    .fn<() => Promise<"rejected">>()
    .mockResolvedValueOnce("rejected")
    .mockResolvedValueOnce("rejected")
    .mockRejectedValue(new Error("private detail"));
  let view: OwnedMemoryView = { state: "loading" };
  const current = () => view;
  const stop = observeMemory({ read, actions: { disable } }, (next) => {
    view = next;
  });
  async function turnOff() {
    const shown = current();
    if (!("actions" in shown)) throw new Error("Missing controls");
    shown.actions.disable?.();
    await Promise.resolve();
    await Promise.resolve();
  }
  await Promise.resolve();
  await turnOff();
  expect(current()).toMatchObject({ state: "ready", rejected: { action: "disable" } });
  read.mockRejectedValueOnce(new Error("private detail"));
  await turnOff();
  const failed = current();
  expect(failed).toMatchObject({ state: "readFailed", rejected: { action: "disable" } });
  expect(failed).not.toHaveProperty("actions");
  read.mockRejectedValueOnce(new Error("private detail"));
  if ("refresh" in failed) failed.refresh();
  await Promise.resolve();
  const retry = current();
  expect(retry).toMatchObject({ state: "readFailed", rejected: { action: "disable" } });
  if ("refresh" in retry) retry.refresh();
  await Promise.resolve();
  await turnOff();
  const unknown = current();
  expect(unknown.state).toBe("unknown");
  if ("refresh" in unknown) unknown.refresh();
  await Promise.resolve();
  expect(current()).toMatchObject({ state: "ready", restarted: false });
  expect(current()).not.toHaveProperty("rejected");
  expect(read).toHaveBeenCalledTimes(6);
  expect(disable).toHaveBeenCalledTimes(3);
  stop();
});

it("#699 waits for readiness after an accepted restart and cancels transition reads on access loss", async () => {
  vi.useFakeTimers();
  try {
    const starting = { ...ready, state: "starting" } as const;
    const read = vi.fn<() => Promise<OwnedMemoryStatus>>().mockResolvedValue(ready);
    const restart = vi.fn(async () => starting);
    const show = vi.fn<(view: OwnedMemoryView) => void>();
    const stop = observeMemory({ read, actions: { restart } }, show);
    await Promise.resolve();
    const view = show.mock.lastCall?.[0];
    if (!view || !("actions" in view)) throw new Error("Missing controls");
    view.actions.restart?.();
    await Promise.resolve();
    expect(show.mock.lastCall?.[0]).toMatchObject({ state: "starting", restarted: false });
    read.mockRejectedValueOnce(new Error("private detail"));
    await vi.advanceTimersToNextTimerAsync();
    const failure = show.mock.lastCall?.[0];
    if (failure?.state !== "readFailed") throw new Error("Missing read failure");
    failure.refresh();
    await Promise.resolve();
    expect(show.mock.lastCall?.[0]).toMatchObject({
      state: "ready",
      restarted: true,
      restartCount: 4,
    });
    const resolved = show.mock.lastCall?.[0];
    if (resolved && "refresh" in resolved) resolved.refresh();
    await Promise.resolve();
    expect(show.mock.lastCall?.[0]).toMatchObject({ state: "ready", restarted: false });
    stop();
    read.mockResolvedValueOnce(starting);
    const detach = observeMemory({ read, actions: {} }, show);
    await Promise.resolve();
    detach();
    expect(vi.getTimerCount()).toBe(0);
    expect(restart).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("#699 allows only activation when a failed stop leaves memory disabled", async () => {
  const read = async (): Promise<OwnedMemoryStatus> => ({
    ...ready,
    enabled: false,
    state: "unavailable",
    reason: "start_failed",
  });
  const show = vi.fn<(view: OwnedMemoryView) => void>();
  for (const enable of [true, false]) {
    const stop = observeMemory(
      { read, actions: { restart: read, disable: read, ...(enable && { enable: read }) } },
      show,
    );
    await Promise.resolve();
    const view = show.mock.lastCall?.[0];
    if (!view || !("actions" in view)) throw new Error("Missing status");
    expect(Object.keys(view.actions)).toEqual(enable ? ["enable"] : []);
    expect(view).toMatchObject({ state: "unavailable", enabled: false, reason: "start_failed" });
    stop();
  }
});

it("#699 requires explicit confirmation, never promotes legacy servers and ignores stale choices", async () => {
  const setMode = vi.fn(async () => ({ ...ready, mode: "shared" as const }));
  const show = vi.fn<(view: OwnedMemoryView) => void>();
  const current = () => {
    const view = show.mock.lastCall?.[0];
    if (!view || !("actions" in view)) throw new Error("Missing status");
    return view;
  };
  for (const enabled of [true, false]) {
    const stop = observeMemory(
      { read: async () => ({ ...ready, enabled }), actions: {}, setMode },
      show,
    );
    await Promise.resolve();
    expect(current().mode).toBe(enabled ? "protected" : "disabled");
    expect(current().saveMode).toBeUndefined();
    stop();
  }
  const controls: MemoryControls = {
    read: async () => ({ ...ready, mode: "protected" }),
    actions: {},
    setMode,
  };
  const stop = observeMemory(controls, show);
  await Promise.resolve();
  const save = current().saveMode;
  expect(save?.("shared")).toBe("confirm");
  expect(setMode).not.toHaveBeenCalled();
  stop();
  save?.("shared", true);
  expect(setMode).not.toHaveBeenCalled();
  const dispose = observeMemory(controls, show);
  await Promise.resolve();
  const apply = current().saveMode;
  apply?.("protected");
  expect(setMode).not.toHaveBeenCalled();
  apply?.("shared", true);
  apply?.("shared", true);
  expect(setMode).toHaveBeenCalledExactlyOnceWith("shared");
  expect(current().state).toBe("restarting");
  await Promise.resolve();
  expect(current().mode).toBe("shared");
  dispose();
});

it("#699 turns off and reactivates in protected mode without sending a mode to legacy servers", async () => {
  for (const modern of [false, true]) {
    const disabled = {
      ...ready,
      enabled: false,
      state: "disabled" as const,
      ...(modern && { mode: "disabled" as const }),
    };
    const enable = vi.fn(async () => ready);
    const disable = vi.fn(async () => disabled);
    const setMode = vi.fn(async (mode: "protected" | "shared" | "disabled") =>
      mode === "disabled" ? disabled : { ...ready, mode },
    );
    const show = vi.fn<(view: OwnedMemoryView) => void>();
    const stop = observeMemory(
      {
        read: async () => ({ ...ready, ...(modern && { mode: "shared" as const }) }),
        actions: { enable, disable },
        setMode,
      },
      show,
    );
    await Promise.resolve();
    for (const action of ["disable", "enable"] as const) {
      const view = show.mock.lastCall?.[0];
      if (!view || !("actions" in view)) throw new Error("Missing controls");
      view.actions[action]?.();
      await Promise.resolve();
    }
    expect(setMode.mock.calls).toEqual(modern ? [["disabled"], ["protected"]] : []);
    expect(enable).toHaveBeenCalledTimes(modern ? 0 : 1);
    expect(disable).toHaveBeenCalledTimes(modern ? 0 : 1);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "protected" }));
    stop();
  }
});
