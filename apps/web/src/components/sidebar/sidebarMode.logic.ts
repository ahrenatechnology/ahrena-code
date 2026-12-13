import type { SidebarMode } from "@t3tools/contracts";

import { resolvePlannerSection, type PlannerSectionId } from "../planner/plannerSections";

const PLANNER_PATH_PREFIX = "/planner/";

export function modeForRoute(input: {
  readonly pathname: string;
  readonly hasThreadTarget: boolean;
}): SidebarMode | null {
  if (input.pathname.startsWith(PLANNER_PATH_PREFIX)) return "planner";
  return input.hasThreadTarget ? "builder" : null;
}

export function activePlannerSection(pathname: string): PlannerSectionId | null {
  if (!pathname.startsWith(PLANNER_PATH_PREFIX)) return null;
  return resolvePlannerSection(pathname.slice(PLANNER_PATH_PREFIX.length).split("/")[0] ?? "").id;
}

export function otherMode(mode: SidebarMode): SidebarMode {
  return mode === "builder" ? "planner" : "builder";
}
