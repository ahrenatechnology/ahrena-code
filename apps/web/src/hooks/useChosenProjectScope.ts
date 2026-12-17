import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { useAtomValue } from "@effect/atom-react";

import {
  resolveSidebarProjectScopeKeys,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { useAllEnvironmentProjectSnapshotsReady } from "../state/entities";
import { environmentProjects } from "../state/projects";
import { useUiStateStore } from "../uiStateStore";
import { useClientSettings } from "./useSettings";

/**
 * The sidebar's project filter, resolved against the live groups. A scope whose project is
 * gone reads as all projects once every snapshot has loaded (the stored keys stay, so it
 * returns with its project), and an archived project's scope reads as all projects.
 */
export function useChosenProjectScope(projectGroups: ReadonlyArray<SidebarProjectSnapshot>) {
  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  const scopeGroups = pickableProjectGroups(projectGroups);
  const archivedProjectKeys = new Set(
    projectGroups.filter((project) => project.archived).map((project) => project.projectKey),
  );
  const chosenProjectScopeKeys = resolveSidebarProjectScopeKeys({
    groups: projectGroups,
    keys: persistedProjectScopeKeys,
    settings: projectGroupingSettings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  }).filter((key) => !archivedProjectKeys.has(key));
  const chosenProjectGroups = scopeGroups.filter((project) =>
    chosenProjectScopeKeys.includes(project.projectKey),
  );
  return { scopeGroups, chosenProjectScopeKeys, chosenProjectGroups };
}
