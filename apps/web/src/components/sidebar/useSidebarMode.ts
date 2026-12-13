import { useEffect } from "react";
import { useMatches } from "@tanstack/react-router";
import type { SidebarMode } from "@t3tools/contracts";

import {
  getClientSettings,
  persistClientSettingsPatch,
  useClientSettings,
  useClientSettingsHydrated,
} from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import type { PlannerSectionId } from "../planner/plannerSections";
import { activePlannerSection, modeForRoute, otherMode } from "./sidebarMode.logic";

export function useSidebarMode(): {
  readonly mode: SidebarMode;
  readonly selectMode: (next: SidebarMode) => void;
  readonly activeSection: PlannerSectionId | null;
} {
  const mode = useClientSettings((settings) => settings.sidebarMode);
  const hydrated = useClientSettingsHydrated();
  const route = useMatches({
    select: (matches) => {
      const pathname = matches.at(-1)?.pathname ?? "";
      const hasThreadTarget = resolveThreadRouteTarget(matches.at(-1)?.params ?? {}) !== null;
      return { pathname, routeMode: modeForRoute({ pathname, hasThreadTarget }) };
    },
    structuralSharing: true,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the persisted mode in step with the router when a Planner or thread route opens, including deep links and back navigation
  useEffect(() => {
    if (!hydrated || route.routeMode === null) return;
    if (getClientSettings().sidebarMode === route.routeMode) return;
    void persistClientSettingsPatch({ sidebarMode: route.routeMode });
  }, [hydrated, route]);

  const selectMode = useStableCallback((next: SidebarMode) => {
    void persistClientSettingsPatch({ sidebarMode: next });
  });

  return { mode, selectMode, activeSection: activePlannerSection(route.pathname) };
}

/** Flips the persisted mode; the keyboard shortcut calls it from outside the sidebar. */
export function toggleSidebarMode(): void {
  void persistClientSettingsPatch({ sidebarMode: otherMode(getClientSettings().sidebarMode) });
}
