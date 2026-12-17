import type { ProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import type { Project } from "../types";
import { resolveChosenProjectScope } from "./useChosenProjectScope";

const environmentId = EnvironmentId.make("local");
const settings: ProjectGroupingSettings = {
  sidebarProjectGroupingMode: "separate",
  sidebarProjectGroupingOverrides: {},
};

function makeProject(name: string, overrides: Partial<Project> = {}): Project {
  return {
    environmentId,
    id: ProjectId.make(name),
    title: name,
    workspaceRoot: `/work/${name}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    faviconPath: null,
    projectIcon: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function scopeFor(projects: Project[], persistedKeys: string[]) {
  const projectGroups = buildSidebarProjectSnapshots({
    projects,
    settings,
    primaryEnvironmentId: environmentId,
    resolveEnvironmentLabel: (id) => id,
  });
  return {
    projectGroups,
    scope: resolveChosenProjectScope({
      projectGroups,
      persistedKeys,
      settings,
      canClearMissingScope: true,
    }),
  };
}

describe("resolveChosenProjectScope", () => {
  it("#332/AC-2 returns the group of a persisted scope key", () => {
    const { projectGroups, scope } = scopeFor([makeProject("alpha"), makeProject("beta")], []);
    const beta = projectGroups.find((group) => group.displayName === "beta")!;
    const chosen = resolveChosenProjectScope({
      projectGroups,
      persistedKeys: [beta.projectKey],
      settings,
      canClearMissingScope: true,
    });
    expect(scope.chosenProjectGroups).toEqual([]);
    expect(chosen.chosenProjectScopeKeys).toEqual([beta.projectKey]);
    expect(chosen.chosenProjectGroups.map((group) => group.projectKey)).toEqual([beta.projectKey]);
    expect(chosen.scopeGroups).toHaveLength(2);
  });

  it("#332/AC-2 reads an archived project's key as all projects", () => {
    const archived = makeProject("old", { archivedAt: "2026-07-02T00:00:00.000Z" });
    const { projectGroups } = scopeFor([makeProject("alpha"), archived], []);
    const old = projectGroups.find((group) => group.displayName === "old")!;
    const scope = resolveChosenProjectScope({
      projectGroups,
      persistedKeys: [old.projectKey],
      settings,
      canClearMissingScope: true,
    });
    expect(scope.chosenProjectScopeKeys).toEqual([]);
    expect(scope.chosenProjectGroups).toEqual([]);
    expect(scope.scopeGroups.map((group) => group.displayName)).toEqual(["alpha"]);
  });
});
