import type { OwnedMemoryMode, OwnedMemoryStatus } from "@t3tools/contracts";
import type { OwnedMemoryView } from "./OwnedMemorySection";

type Action = "restart" | "enable" | "disable";
type Change = Action | "mode";
export interface MemoryControls {
  setMode?: (mode: OwnedMemoryMode) => Promise<OwnedMemoryStatus | "rejected">;
  read: () => Promise<OwnedMemoryStatus | "denied" | "unsupported">;
  actions: Partial<Record<Action, () => Promise<OwnedMemoryStatus | "rejected">>>;
}

export function observeMemory(
  controls: MemoryControls,
  show: (view: OwnedMemoryView) => void,
): () => void {
  let revision = 0;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const current = (id: number) => !disposed && revision === id;

  function renderStatus(
    id: number,
    status: OwnedMemoryStatus,
    restarting = false,
    rejected?: Change,
  ) {
    const changing = status.state === "starting" || status.state === "restarting";
    const setMode = status.mode ? controls.setMode : undefined;
    const actions: Partial<Record<Action, () => void>> = {};
    const allowed: Action[] =
      status.state === "disabled" || !status.enabled ? ["enable"] : ["restart", "disable"];
    for (const action of allowed) {
      const perform =
        setMode && action !== "restart"
          ? () => setMode(action === "enable" ? "protected" : "disabled")
          : controls.actions[action];
      if (!perform) continue;
      actions[action] = () => {
        if (!changing && current(id))
          void mutate(action, perform, status.restartCount, actions, id);
      };
    }
    const mode = status.mode ?? (status.enabled ? "protected" : "disabled");
    show({
      mode,
      ...(setMode &&
        !changing && {
          saveMode(next: OwnedMemoryMode, confirmed = false) {
            if (!current(id) || next === mode) return;
            if (next === "shared" && !confirmed) return "confirm" as const;
            void mutate("mode", () => setMode(next), status.restartCount, {}, id);
          },
        }),
      state: status.state,
      enabled: status.enabled,
      restartCount: status.restartCount,
      reason: status.reason,
      actions,
      refresh: () => (changing ? refresh(id, restarting, rejected) : refresh(id)),
      ...(rejected ? { rejected: { action: rejected } } : {}),
      restarted: restarting && status.state === "ready",
    });
    if (changing) {
      timer = setTimeout(() => {
        if (current(id)) void read(restarting, rejected);
      }, 1000);
    }
  }

  function refresh(id: number, restarting = false, rejected?: Change) {
    if (!current(id)) return;
    clearTimeout(timer);
    show({ state: "loading" });
    void read(restarting, rejected);
  }

  async function read(restarting = false, rejected?: Change) {
    const id = ++revision;
    let result;
    try {
      result = await controls.read();
    } catch {
      if (current(id))
        show({
          state: "readFailed",
          ...(rejected ? { rejected: { action: rejected } } : {}),
          refresh: () => refresh(id, restarting, rejected),
        });
      return;
    }
    if (!current(id)) return;
    if (result === "denied") show({ state: "denied" });
    else if (result === "unsupported") show({ state: "unsupported", refresh: () => refresh(id) });
    else renderStatus(id, result, restarting, rejected);
  }

  async function mutate(
    action: Change,
    perform: NonNullable<MemoryControls["actions"][Action]>,
    restartCount: number,
    actions: Partial<Record<Action, () => void>>,
    previous: number,
  ) {
    const id = ++revision;
    const states = {
      mode: "restarting",
      restart: "restarting",
      enable: "enabling",
      disable: "disabling",
    } as const;
    show({ state: states[action], restartCount, actions, refresh: () => refresh(previous) });
    let result;
    try {
      result = await perform();
    } catch {
      if (current(id)) show({ state: "unknown", refresh: () => refresh(id) });
      return;
    }
    if (!current(id)) return;
    if (result === "rejected") await read(false, action);
    else renderStatus(id, result, action === "restart");
  }

  void read();
  return () => {
    disposed = true;
    clearTimeout(timer);
  };
}
