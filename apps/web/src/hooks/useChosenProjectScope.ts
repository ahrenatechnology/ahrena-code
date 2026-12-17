import { useAtomValue } from "@effect/atom-react";
import {
  pickableProjectGroups,
  selectProjectGroupingSettings,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";

import {
  resolveSidebarProjectScopeKeys,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { useAllEnvironmentProjectSnapshotsReady } from "../state/entities";
import { environmentProjects } from "../state/projects";
import { useUiStateStore } from "../uiStateStore";
import { useClientSettings } from "./useSettings";

export interface ChosenProjectScope {
  /** The open (not archived) project groups, pinned first. */
  readonly scopeGroups: SidebarProjectSnapshot[];
  readonly chosenProjectScopeKeys: string[];
  readonly chosenProjectGroups: SidebarProjectSnapshot[];
}

export function resolveChosenProjectScope(input: {
  readonly projectGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly persistedKeys: ReadonlyArray<string>;
  readonly settings: ProjectGroupingSettings;
  readonly canClearMissingScope: boolean;
}): ChosenProjectScope {
  const scopeGroups = pickableProjectGroups(input.projectGroups);
  const archivedProjectKeys = new Set(
    input.projectGroups.filter((project) => project.archived).map((project) => project.projectKey),
  );
  const chosenProjectScopeKeys = resolveSidebarProjectScopeKeys({
    groups: input.projectGroups,
    keys: input.persistedKeys,
    settings: input.settings,
    canClearMissingScope: input.canClearMissingScope,
  }).filter((key) => !archivedProjectKeys.has(key));
  const chosenProjectGroups = scopeGroups.filter((project) =>
    chosenProjectScopeKeys.includes(project.projectKey),
  );
  return { scopeGroups, chosenProjectScopeKeys, chosenProjectGroups };
}

/**
 * The sidebar's project filter, resolved against the live groups. A scope whose project is
 * gone reads as all projects once every snapshot has loaded (the stored keys stay, so it
 * returns with its project), and an archived project's scope reads as all projects.
 */
export function useChosenProjectScope(
  projectGroups: ReadonlyArray<SidebarProjectSnapshot>,
): ChosenProjectScope {
  const persistedKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const settings = useClientSettings(selectProjectGroupingSettings);
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  return resolveChosenProjectScope({
    projectGroups,
    persistedKeys,
    settings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  });
}
