import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { allowedApiPath, GitHubApiPathRefusedError } from "../../../githubReads/apiPath.ts";
import * as GitHubReads from "../../../githubReads/GitHubReads.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as RepositoryScope from "../../repositoryScope.ts";
import { GitHubRepositoryRequiredError, RepositoryToolkit } from "./tools.ts";

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectService.ProjectService;
  const reads = yield* GitHubReads.make;
  const githubRepositoryOf = yield* RepositoryScope.makeGithubRepositoryOf;

  /** The calling thread's GitHub host and repository; a client outside any thread has neither. */
  const own = Effect.fnUntraced(function* (capability: "pull-requests" | "issues") {
    const scope = yield* McpInvocationContext.requireMcpCapability(capability);
    const thread =
      scope.thread === undefined
        ? null
        : yield* engine
            .getThreadShell(scope.thread.threadId)
            .pipe(Effect.orElseSucceed(() => null));
    const project =
      thread === null
        ? undefined
        : yield* projects.getShell(thread.projectId).pipe(
            Effect.map(Option.getOrUndefined),
            Effect.orElseSucceed(() => undefined),
          );
    return yield* githubRepositoryOf(project);
  });

  const target = Effect.fnUntraced(function* (
    capability: "pull-requests" | "issues",
    named: string | undefined,
  ) {
    const thread = yield* own(capability);
    const repository = named ?? thread.repository;
    if (repository === null) return yield* new GitHubRepositoryRequiredError();
    return { host: thread.host, repository };
  });

  return {
    repository_read: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        return yield* reads.repository(yield* target("pull-requests", input.repository));
      }),
    ),
    ci_runs: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const repo = yield* target("pull-requests", input.repository);
        const listed = yield* reads.ciRuns(repo, {
          branch: input.branch,
          limit: input.limit ?? 20,
        });
        return { repository: repo.repository, ...listed };
      }),
    ),
    issue_relations: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const repo = yield* target("issues", input.repository);
        return {
          repository: repo.repository,
          ...(yield* reads.issueRelations(repo, input.number)),
        };
      }),
    ),
    github_api_read: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { host } = yield* own("pull-requests");
        const allowed = allowedApiPath(input.path);
        if (allowed === null) return yield* new GitHubApiPathRefusedError();
        return yield* reads.api({ host, ...allowed, query: input.query ?? {} });
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof RepositoryToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(RepositoryToolkit, make);
