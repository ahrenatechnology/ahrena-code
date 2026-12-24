import type { OrchestrationProjectShell, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";

/** `owner/name` as a tool takes it; `.` and `..` would walk out of the repository's API path. */
export const isGitHubRepositoryName = Schema.isPattern(
  /^[A-Za-z0-9][A-Za-z0-9-]*\/(?:\.*[A-Za-z0-9_-][A-Za-z0-9_.-]*|\.{3,})$/,
);

export class RepositoryWriteRefusedError extends Schema.TaggedError<RepositoryWriteRefusedError>()(
  "RepositoryWriteRefusedError",
  { repository: Schema.String, allowed: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return this.allowed.length === 0
      ? `Writing to ${this.repository} is refused: this thread's project repositories could not be determined, and writes are limited to them.`
      : `Writing to ${this.repository} is refused: writes are limited to this thread's project (${this.allowed.join(", ")}). Read it instead, or ask the user to run the change from a thread in its project.`;
  }
}

const identitiesOf = Effect.fn("repositoryScope.identitiesOf")(function* (
  project: OrchestrationProjectShell,
) {
  const resolver = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const resolve = (path: string) => resolver.resolve(path).pipe(Effect.orElseSucceed(() => null));
  const own = project.repositoryIdentity ?? (yield* resolve(project.workspaceRoot));
  const tracked = yield* Effect.forEach(project.trackedFolders ?? [], (folder) =>
    resolve(folder.path),
  );
  return [own, ...tracked].flatMap((identity) => (identity === null ? [] : [identity]));
});

/**
 * The GitHub repository the project is a checkout of, which the read tools default to, and the
 * GitHub host its `repository` inputs are on.
 */
const githubRepositoryOf = Effect.fnUntraced(function* (
  project: OrchestrationProjectShell | undefined,
) {
  const identity =
    project === undefined
      ? undefined
      : (yield* identitiesOf({ ...project, trackedFolders: [] }))[0];
  if (identity?.provider !== "github") return { host: "github.com", repository: null };
  return {
    host: (
      sourceControlDefinitions.changeRequestHost(identity, identity.provider) ?? "github.com"
    ).toLowerCase(),
    repository: sourceControlDefinitions.repositorySelector(identity),
  };
});

export const makeGithubRepositoryOf = Effect.gen(function* () {
  const context = yield* Effect.context<RepositoryIdentityResolver.RepositoryIdentityResolver>();
  return (project: OrchestrationProjectShell | undefined) =>
    githubRepositoryOf(project).pipe(Effect.provide(context));
});

/** Every `host/owner/name` the project is a checkout of, lowercased; empty when unknown. */
const projectRepositories = Effect.fn("repositoryScope.projectRepositories")(function* (
  projectId: ProjectId,
) {
  const projects = yield* ProjectService.ProjectService;
  const project = yield* projects.getShell(projectId).pipe(
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );
  if (project === undefined) return [];
  const keys = (yield* identitiesOf(project)).flatMap((identity) => {
    const selector = sourceControlDefinitions.repositorySelector(identity);
    const host =
      identity.provider === undefined
        ? null
        : sourceControlDefinitions.changeRequestHost(identity, identity.provider);
    return [
      identity.canonicalKey,
      ...(identity.origin === undefined ? [] : [identity.origin.canonicalKey]),
      ...(selector === null || host === null ? [] : [`${host}/${selector}`]),
      // Where issues are not per repository (Azure DevOps: per project), the scope they are in.
      ...sourceControlDefinitions.issueBindings(identity).map((own) => `${own.host}/${own.scope}`),
    ];
  });
  return [...new Set(keys.map((key) => key.toLowerCase()))];
});

/**
 * The one check every write tool makes before it calls a host: `target` must be a repository of
 * `projectId`, the calling thread's project. Fails closed without a thread or an identity.
 */
export const makeRequireWritableRepository = Effect.gen(function* () {
  const context = yield* Effect.context<
    ProjectService.ProjectService | RepositoryIdentityResolver.RepositoryIdentityResolver
  >();
  return Effect.fn("repositoryScope.requireWritableRepository")(function* (
    projectId: ProjectId | undefined,
    target: { readonly host: string; readonly repository: string },
  ) {
    const allowed =
      projectId === undefined
        ? []
        : yield* projectRepositories(projectId).pipe(Effect.provide(context));
    if (!allowed.includes(`${target.host}/${target.repository}`.toLowerCase())) {
      return yield* new RepositoryWriteRefusedError({ repository: target.repository, allowed });
    }
  });
});
