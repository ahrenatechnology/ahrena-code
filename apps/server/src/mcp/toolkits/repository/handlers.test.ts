import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import type { SourceControlRestReads } from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../project/RepositoryIdentityResolver.ts";
import * as PullRequestReadCache from "../../../pullRequest/PullRequestReadCache.ts";
import * as SourceControlDrivers from "../../../sourceControl/builtInDrivers.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as RepositoryHandlers from "./handlers.ts";
import { RepositoryToolkit } from "./tools.ts";

const THREAD_ID = ThreadId.make("thread-1");

const projectWithoutRepository: OrchestrationProjectShell = {
  id: ProjectId.make("project-1"),
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity: null,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

const invocation: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["pull-requests", "issues"]),
  issuedAt: 1,
};

/** The toolkit from a thread whose project is no repository, over a GitHub that records paths. */
const harness = Effect.fnUntraced(function* () {
  const asked: Array<string> = [];
  const restReads: SourceControlRestReads = {
    credentialScope: () => Effect.succeed(""),
    get: (input) =>
      Effect.sync(() => {
        asked.push(input.path);
        return {
          notModified: false,
          body: JSON.stringify({ full_name: "octo/hello", default_branch: "main", private: false }),
          etag: null,
          nextPage: null,
          truncated: false,
        };
      }),
  };
  const projects = yield* ProjectService.ProjectService;
  const engine = yield* Orchestrator.OrchestratorV2;
  const dependencies = Layer.mergeAll(
    Layer.succeed(
      ProjectService.ProjectService,
      ProjectService.ProjectService.of({
        ...projects,
        getShell: () => Effect.succeedSome(projectWithoutRepository),
      }),
    ),
    Layer.succeed(
      Orchestrator.OrchestratorV2,
      Orchestrator.OrchestratorV2.of({
        ...engine,
        getThreadShell: (id) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
      }),
    ),
    Layer.succeed(
      RepositoryIdentityResolver.RepositoryIdentityResolver,
      RepositoryIdentityResolver.RepositoryIdentityResolver.of({
        resolve: () => Effect.succeed(null),
      }),
    ),
    Layer.succeed(
      SourceControlDrivers.SourceControlDrivers,
      SourceControlDrivers.SourceControlDrivers.of({
        kinds: [],
        get: () => Effect.succeed({ ...fakeSourceControlDriverInstance("github"), restReads }),
        loaded: () => [],
      }),
    ),
    Layer.succeed(
      PullRequestReadCache.PullRequestReadCache,
      PullRequestReadCache.PullRequestReadCache.of({
        get: (_key, lookup) => lookup,
        invalidate: () => Effect.void,
        revalidated: () => Effect.die("a read with no credential is not cached"),
      }),
    ),
  );
  const toolkit = yield* RepositoryToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(RepositoryHandlers.layer).pipe(Layer.provide(dependencies)),
    ),
  );
  const call = <Name extends keyof typeof RepositoryToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((chunk) => chunk.at(-1)!.result),
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.provide(dependencies),
    );
  return { asked, call };
});

it.layer(
  McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-repository-",
    name: "mcp-repository",
    environmentDescriptor: {
      environmentId: EnvironmentId.make("environment-1"),
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
  }),
)("repository toolkit", (it) => {
  it.effect("reads a named repository from a thread that has none", () =>
    Effect.gen(function* () {
      const { asked, call } = yield* harness();
      const result = yield* call("repository_read", { repository: "octo/hello" });
      assert.deepInclude(result, { repository: "octo/hello", defaultBranch: "main" });
      assert.deepStrictEqual(asked, ["repos/octo/hello"]);
    }).pipe(Effect.scoped),
  );

  it.effect("asks for a repository when neither the call nor the thread has one", () =>
    Effect.gen(function* () {
      const { asked, call } = yield* harness();
      const result = yield* call("repository_read", {}).pipe(Effect.flip);
      assert.deepInclude(result, { _tag: "GitHubRepositoryRequiredError" });
      assert.deepStrictEqual(asked, []);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a dot segment as the repository name without asking GitHub", () =>
    Effect.gen(function* () {
      const { asked, call } = yield* harness();
      for (const repository of ["octo/.", "octo/.."]) {
        const result = yield* call("repository_read", { repository }).pipe(Effect.flip);
        assert.deepInclude(result, { _tag: "AiError" });
      }
      assert.deepStrictEqual(asked, []);
    }).pipe(Effect.scoped),
  );

  it.effect("reads a repository whose name starts with a dot", () =>
    Effect.gen(function* () {
      const { asked, call } = yield* harness();
      yield* call("repository_read", { repository: "octo/.github" });
      assert.deepStrictEqual(asked, ["repos/octo/.github"]);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a path outside the allow-list without asking GitHub", () =>
    Effect.gen(function* () {
      const { asked, call } = yield* harness();
      const result = yield* call("github_api_read", {
        path: "/repos/octo/hello/../../../user",
      }).pipe(Effect.flip);
      assert.deepInclude(result, { _tag: "GitHubApiPathRefusedError" });
      assert.deepStrictEqual(asked, []);
    }).pipe(Effect.scoped),
  );
});
