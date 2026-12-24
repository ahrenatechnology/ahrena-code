import type { OwnedMemoryStatus } from "@t3tools/contracts";
import type { OwnedMemoryView } from "./OwnedMemorySection";

type Action = "restart" | "enable" | "disable";
export interface MemoryControls {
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
    rejected?: Action,
  ) {
    const changing = status.state === "starting" || status.state === "restarting";
    const actions: Partial<Record<Action, () => void>> = {};
    const allowed: Action[] =
      status.state === "disabled" || !status.enabled ? ["enable"] : ["restart", "disable"];
    for (const action of allowed) {
      const perform = controls.actions[action];
      if (!perform) continue;
      actions[action] = () => {
        if (!changing && current(id))
          void mutate(action, perform, status.restartCount, actions, id);
      };
    }
    show({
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

  function refresh(id: number, restarting = false, rejected?: Action) {
    if (!current(id)) return;
    clearTimeout(timer);
    show({ state: "loading" });
    void read(restarting, rejected);
  }

  async function read(restarting = false, rejected?: Action) {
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
    action: Action,
    perform: NonNullable<MemoryControls["actions"][Action]>,
    restartCount: number,
    actions: Partial<Record<Action, () => void>>,
    previous: number,
  ) {
    const id = ++revision;
    const states = { restart: "restarting", enable: "enabling", disable: "disabling" } as const;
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
