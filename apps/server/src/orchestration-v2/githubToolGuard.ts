import {
  linkOriginIsFenced,
  type OrchestrationV2LinkOrigin,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import type { ProviderAdapterGitHubToolGuard } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

interface RepositoryIdentityRead {
  readonly canonicalKey: string;
  readonly provider?: string | undefined;
  readonly owner?: string | undefined;
  readonly name?: string | undefined;
}

interface TaggedFailure {
  readonly _tag: string;
}

interface GitHubToolGuardReads<E1, E2, E3> {
  readonly threadId: ThreadId;
  readonly settings: Effect.Effect<{ readonly githubToolSteeringEnabled: boolean }, E1>;
  readonly thread: Effect.Effect<
    { readonly projectId: ProjectId; readonly linkOrigin?: OrchestrationV2LinkOrigin | undefined },
    E2
  >;
  readonly project: (
    projectId: ProjectId,
  ) => Effect.Effect<
    Option.Option<{ readonly repositoryIdentity?: RepositoryIdentityRead | null | undefined }>,
    E3
  >;
}

/**
 * What a provider needs to point an agent at Ahrena's GitHub tools, absent when the setting is off
 * or the thread's project is not one GitHub repository. A failed read steers nothing.
 */
export const resolveGitHubToolGuard = Effect.fn("GitHubToolGuard.resolve")(
  function* <E1 extends TaggedFailure, E2 extends TaggedFailure, E3 extends TaggedFailure>(
    reads: GitHubToolGuardReads<E1, E2, E3>,
  ) {
    if (!(yield* reads.settings).githubToolSteeringEnabled) return undefined;
    const thread = yield* reads.thread;
    const project = yield* reads.project(thread.projectId);
    const identity = Option.getOrUndefined(project)?.repositoryIdentity;
    const host = identity?.canonicalKey.split("/")[0];
    if (identity?.provider !== "github" || !identity.owner || !identity.name || !host) {
      return undefined;
    }
    return {
      repository: { host, owner: identity.owner, name: identity.name },
      linkFenced: thread.linkOrigin !== undefined && linkOriginIsFenced(thread.linkOrigin),
    } satisfies ProviderAdapterGitHubToolGuard;
  },
  (effect, reads) =>
    Effect.catch(effect, (error) =>
      Effect.logWarning("orchestration-v2.github-tool-guard-unresolved", {
        errorTag: error._tag,
        threadId: reads.threadId,
      }).pipe(Effect.as(undefined)),
    ),
);
