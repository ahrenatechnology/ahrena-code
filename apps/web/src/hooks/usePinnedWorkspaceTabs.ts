import { useQuietThreadShells } from "~/state/entities";
import { pinnedWorkspaceTabs, type WorkspaceTab } from "~/workspaceTabsStore";

/** Pinned chat tabs across environments, derived from shell state only. */
export function usePinnedWorkspaceTabs(enabled: boolean): ReadonlyArray<WorkspaceTab> {
  const shells = useQuietThreadShells();
  return enabled ? pinnedWorkspaceTabs(shells) : [];
}
