import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type { SourceControlDriverInstance } from "@t3tools/source-control-core/server/driver";
import type { SourceControlUsageReport } from "@t3tools/source-control-core/server/SourceControlUsage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SourceControlDrivers from "../../../sourceControl/builtInDrivers.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as GitHubHandlers from "./handlers.ts";
import { type GitHubQuotaResult, GitHubToolkit } from "./tools.ts";

const NOW = Date.parse("2026-12-23T12:10:00.000Z");
const HOUR = Date.parse("2026-12-23T12:00:00.000Z");
const RESET = Date.parse("2026-12-23T12:40:00.000Z");

const own = ThreadId.make("thread:own");
const other = ThreadId.make("thread:other");

const row = { host: "github.com", source: "gh", login: "work", limit: 5000, resetAt: RESET };
const report: SourceControlUsageReport = {
  hourStartedAt: HOUR,
  balances: [
    { ...row, resource: "core", remaining: 4000 },
    { ...row, resource: "graphql", remaining: 100, paused: "background", pausedUntil: RESET },
    { ...row, resource: "search", remaining: 0, paused: "all", pausedUntil: RESET },
  ],
  threads: [other, own].map((threadId) => ({
    threadId,
    requests: 2,
    points: threadId === other ? 9 : 1,
    tools: [{ tool: "pull_request_read", requests: 2, points: threadId === other ? 9 : 1 }],
    // `github_api_read` paths can name the login.
    paths: ["/repos/acme/web/collaborators/work/permission"],
  })),
  unattributed: { requests: 4, points: 2 },
};

const scope = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:quota"),
  requestNamespace: "quota",
  issuedAt: NOW,
  thread: {
    threadId: own,
    providerSessionId: "session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(capabilities),
});

const withUsage = (usage: SourceControlUsageReport) =>
  // A partial driver: the tool reads only `usage`, so nothing here can reach a host.
  ({
    sourceControl: { kind: "github" },
    usage: { report: Effect.succeed(usage), recordPath: () => Effect.void },
  }) as unknown as SourceControlDriverInstance;

const quotaFor = (
  invocation: McpInvocationContext.McpInvocationScope,
  usage: SourceControlUsageReport | null = report,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const toolkit = yield* GitHubToolkit;
    const results = yield* toolkit.handle("github_quota", {});
    return yield* results.pipe(Stream.runCollect);
  }).pipe(
    Effect.map((results) => results.at(-1)!.result),
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(GitHubHandlers.layer).pipe(
        Layer.provide(
          Layer.succeed(
            SourceControlDrivers.SourceControlDrivers,
            SourceControlDrivers.fromInstances(usage === null ? [] : [withUsage(usage)]),
          ),
        ),
      ),
    ),
    Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
  );

it.effect("shows healthy, low and paused balances, and other threads to orchestrators", () =>
  Effect.gen(function* () {
    expect(yield* quotaFor(scope(["pull-requests", "orchestration"]))).toMatchObject({
      observed: true,
      hourStartedAt: "2026-12-23T12:00:00.000Z",
      balances: [
        { login: "work", resource: "core", remaining: 4000, paused: "no" },
        { resource: "graphql", remaining: 100, paused: "background" },
        { resource: "search", remaining: 0, paused: "all", resetAt: "2026-12-23T12:40:00.000Z" },
      ],
      threads: [{ threadId: other, points: 9 }, { threadId: own }],
      unattributed: { requests: 4, points: 2 },
    });
  }),
);

it.effect("shows only the caller's own spend without the orchestration capability", () =>
  Effect.gen(function* () {
    const result = yield* quotaFor(scope(["pull-requests"]));
    expect(result).toMatchObject({ threads: [{ threadId: own }], otherThreadsHidden: 1 });
    expect(JSON.stringify(result)).not.toContain(other);
  }),
);

const outsideClient = (linked: boolean): McpInvocationContext.McpInvocationScope => ({
  ...scope(["pull-requests", "orchestration"]),
  thread: undefined,
  client: { sessionId: "client", label: "Ahrena Code", access: "full-access", linked },
});

it.effect.each([
  ["the thread's own agent", scope(["pull-requests"]), true],
  ["an outside OAuth client", outsideClient(false), false],
  ["a linked environment", outsideClient(true), false],
  ["a caller of no known kind", { ...scope(["pull-requests"]), thread: undefined }, false],
] as const)(
  "names each credential's source, and its login and read paths only to %s",
  ([, caller, named]) =>
    Effect.gen(function* () {
      const result = (yield* quotaFor(caller)) as typeof GitHubQuotaResult.Type;
      const { balances } = result;
      expect(balances.map((balance) => balance.source)).toEqual(["gh", "gh", "gh"]);
      expect(balances.map((balance) => "login" in balance)).toEqual([named, named, named]);
      expect(JSON.stringify(result).includes("work")).toBe(named);
    }),
);

it.effect("says when nothing has been observed", () =>
  Effect.gen(function* () {
    const result = yield* quotaFor(scope(["pull-requests"]), null);
    expect(result).toMatchObject({ observed: false, balances: [], threads: [] });
  }),
);
