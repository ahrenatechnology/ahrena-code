import { assert, describe, it } from "@effect/vitest";
import { type OrchestrationV2LinkOrigin, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";

import { resolveGitHubToolGuard } from "./githubToolGuard.ts";

const link = { sessionId: "link-1", label: "Laptop" } as const;

const identity = {
  canonicalKey: "github.com/acme/app",
  locator: { source: "git-remote", remoteName: "origin", remoteUrl: "git@github.com:acme/app.git" },
  provider: "github",
  owner: "acme",
  name: "app",
} as const;

const reads = (
  input: {
    readonly enabled?: boolean;
    readonly repositoryIdentity?: typeof identity | { readonly canonicalKey: string } | null;
    readonly linkOrigin?: OrchestrationV2LinkOrigin;
  } = {},
) => ({
  settings: Effect.succeed({ githubToolSteeringEnabled: input.enabled ?? true }),
  threadId: ThreadId.make("thread-1"),
  thread: Effect.succeed({
    projectId: ProjectId.make("project-1"),
    ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
  }),
  project: () =>
    Effect.succeedSome({
      repositoryIdentity:
        input.repositoryIdentity === undefined ? identity : input.repositoryIdentity,
    }),
});

describe("resolveGitHubToolGuard", () => {
  it.effect("names the thread's GitHub repository", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* resolveGitHubToolGuard(reads()), {
        repository: { host: "github.com", owner: "acme", name: "app" },
        linkFenced: false,
      });
    }),
  );

  it.effect.each([
    { name: "the setting is off", input: { enabled: false } },
    { name: "the project has no repository", input: { repositoryIdentity: null } },
    {
      name: "the repository is not on GitHub",
      input: { repositoryIdentity: { canonicalKey: "gitlab.com/acme/app" } },
    },
  ])("is absent when $name", ({ input }) =>
    Effect.gen(function* () {
      assert.isUndefined(yield* resolveGitHubToolGuard(reads(input)));
    }),
  );

  it.effect("is absent when a read fails", () =>
    Effect.gen(function* () {
      const guard = yield* resolveGitHubToolGuard({
        ...reads(),
        settings: Effect.fail({ _tag: "SettingsUnreadable" as const }),
      });
      assert.isUndefined(guard);
    }),
  );

  it.effect("logs a failed read by its tag and thread, not the error", () =>
    Effect.gen(function* () {
      const logged: Array<unknown> = [];
      yield* resolveGitHubToolGuard({
        ...reads(),
        settings: Effect.fail({ _tag: "SettingsUnreadable" as const, path: "/home/me/secret" }),
      }).pipe(
        Effect.provide(Logger.layer([Logger.make(({ message }) => void logged.push(message))])),
      );
      assert.deepEqual(logged, [
        [
          "orchestration-v2.github-tool-guard-unresolved",
          { errorTag: "SettingsUnreadable", threadId: "thread-1" },
        ],
      ]);
    }),
  );

  it.effect("marks a thread a restricted link started", () =>
    Effect.gen(function* () {
      const fenced = yield* resolveGitHubToolGuard(reads({ linkOrigin: link }));
      assert.isTrue(fenced?.linkFenced);
      const trusted = yield* resolveGitHubToolGuard(
        reads({ linkOrigin: { ...link, access: "full-access" } }),
      );
      assert.isFalse(trusted?.linkFenced);
    }),
  );
});
