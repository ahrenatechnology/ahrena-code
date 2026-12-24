import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  type OrchestrationProjectShell,
  type RepositoryIdentity,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as RepositoryScope from "./repositoryScope.ts";

const PROJECT_ID = ProjectId.make("project-1");

const identity = (owner: string, name: string): RepositoryIdentity => ({
  canonicalKey: `github.com/${owner}/${name}`.toLowerCase(),
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: `git@github.com:${owner}/${name}.git`,
  },
  provider: SourceControlProviderKind.make("github"),
  owner,
  name,
});

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity: identity("Octo", "Hello"),
  trackedFolders: [{ name: "docs", path: "/workspace/docs" }],
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

/** The check over one project; `found` is null when the project cannot be read. */
const check = (
  projectId: ProjectId | undefined,
  target: { readonly host: string; readonly repository: string },
  found: OrchestrationProjectShell | null = project,
) =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const requireWritable = yield* RepositoryScope.makeRequireWritableRepository.pipe(
      Effect.provideService(
        ProjectService.ProjectService,
        ProjectService.ProjectService.of({
          ...projects,
          getShell: () => Effect.succeed(Option.fromNullOr(found)),
        }),
      ),
      Effect.provideService(
        RepositoryIdentityResolver.RepositoryIdentityResolver,
        RepositoryIdentityResolver.RepositoryIdentityResolver.of({
          resolve: (path) =>
            Effect.succeed(path === "/workspace/docs" ? identity("octo", "docs") : null),
        }),
      ),
    );
    return yield* requireWritable(projectId, target).pipe(
      Effect.as("allowed" as const),
      Effect.catchTags({
        RepositoryWriteRefusedError: (error) => Effect.succeed(error.allowed),
      }),
    );
  });

it.layer(
  McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-scope-",
    name: "mcp-repository-scope",
    environmentDescriptor: {
      environmentId: EnvironmentId.make("environment-1"),
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
  }),
)("repository write scope", (it) => {
  it.effect("allows the project's repository and a tracked folder's, whatever the case", () =>
    Effect.gen(function* () {
      for (const repository of ["octo/hello", "OCTO/HELLO", "Octo/Docs"]) {
        assert.strictEqual(
          yield* check(PROJECT_ID, { host: "GitHub.com", repository }),
          "allowed",
          repository,
        );
      }
    }),
  );

  it.effect("refuses another repository, and the same name on another host", () =>
    Effect.gen(function* () {
      const allowed = ["github.com/octo/hello", "github.com/octo/docs"];
      assert.deepStrictEqual(
        yield* check(PROJECT_ID, { host: "github.com", repository: "octo/other" }),
        allowed,
      );
      assert.deepStrictEqual(
        yield* check(PROJECT_ID, { host: "github.acme.test", repository: "octo/hello" }),
        allowed,
      );
    }),
  );

  it.effect("allows the project's own issue scope on every git host that tracks issues", () =>
    Effect.gen(function* () {
      for (const [provider, host, path] of [
        ["github", "github.com", "Octo/Hello"],
        ["gitlab", "gitlab.com", "Group/Sub/Hello"],
        ["forgejo", "codeberg.org", "Octo/Hello"],
        ["gitcafe", "gitcafe.com", "Octo/Hello"],
        ["tanstack-source", "tanstack.com", "Octo/Hello"],
        ["azure-devops", "dev.azure.com", "Org/My%20Project/_git/Web"],
      ] as const) {
        const own: RepositoryIdentity = {
          canonicalKey: `${host}/${path}`.toLowerCase(),
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: `https://${host}/${path}`,
          },
          provider: SourceControlProviderKind.make(provider),
          displayName: path,
          name: path.split("/").at(-1)!,
        };
        const bindings = sourceControlDefinitions.issueBindings(own);
        assert.strictEqual(bindings.length, 1, provider);
        assert.strictEqual(
          yield* check(
            PROJECT_ID,
            { host: bindings[0]!.host, repository: bindings[0]!.scope },
            { ...project, repositoryIdentity: own, trackedFolders: [] },
          ),
          "allowed",
          provider,
        );
      }
    }),
  );

  it.effect("refuses when the project's repositories cannot be determined", () =>
    Effect.gen(function* () {
      const target = { host: "github.com", repository: "octo/hello" };
      assert.deepStrictEqual(yield* check(undefined, target), []);
      assert.deepStrictEqual(yield* check(PROJECT_ID, target, null), []);
      const { trackedFolders: _, ...bare } = project;
      assert.deepStrictEqual(
        yield* check(PROJECT_ID, target, { ...bare, repositoryIdentity: null }),
        [],
      );
    }),
  );
});
