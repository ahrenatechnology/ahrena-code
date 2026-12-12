import { getClientSettings } from "./hooks/useSettings";

export type WorkspaceTabAction = "next" | "previous" | "close" | "reopen";
const listeners = new Set<(action: WorkspaceTabAction) => void>();

export function dispatchWorkspaceTabAction(action: WorkspaceTabAction): boolean {
  if (!getClientSettings().centralWorkspaceTabsEnabled || listeners.size === 0) return false;
  for (const listener of listeners) listener(action);
  return true;
}

export function subscribeWorkspaceTabActions(listener: (action: WorkspaceTabAction) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
