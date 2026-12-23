import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import * as GitHubQuota from "./GitHubQuota.ts";
import { CredentialScope } from "@t3tools/source-control-core/server/SourceControlRateLimit";
import { Spender } from "@t3tools/source-control-core/server/SourceControlUsage";
import { ThreadId } from "@t3tools/contracts";

const RESET = Date.parse("2026-12-13T23:43:19-08:00");
const headers = (remaining: number, resource = "graphql", reset = RESET) => ({
  "x-ratelimit-resource": resource,
  "x-ratelimit-limit": "10000",
  "x-ratelimit-remaining": String(remaining),
  "x-ratelimit-reset": String(reset / 1000),
});

describe("GitHubQuota", () => {
  it.effect("refuses a background request below the reserve, per quota and account", () =>
    Effect.gen(function* () {
      const quota = yield* GitHubQuota.GitHubQuota;
      yield* quota.observe("github.com", headers(999));
      const refused = yield* Effect.flip(quota.admit("github.com", "graphql"));
      assert.strictEqual(refused.retryAt, RESET);
      yield* quota.admit("github.com", "core");
      yield* quota.admit("ghe.example", "graphql");
      yield* quota.admit("github.com", "graphql").pipe(Effect.provideService(CredentialScope, "b"));
      yield* quota.admit("github.com", "graphql", { allowReserve: true });
    }).pipe(Effect.provide(GitHubQuota.layer)),
  );

  it.effect("protects the reserve across overlapping GitHub reset windows", () =>
    Effect.gen(function* () {
      const quota = yield* GitHubQuota.GitHubQuota;
      yield* TestClock.setTime(RESET - 600_000);
      const later = Date.parse("2026-12-13T23:55:33-08:00");
      const healthy = headers(4000, "graphql", later);
      const background = quota.admit("github.com", "graphql");
      const interactive = quota.admit("github.com", "graphql", { allowReserve: true });
      yield* quota.observe("github.com", healthy);
      yield* quota.observe("github.com", headers(400));
      assert.strictEqual((yield* Effect.flip(background)).retryAt, RESET);
      yield* quota.observe("github.com", healthy);
      yield* quota.observe("github.com", headers(1000));
      assert.strictEqual((yield* Effect.flip(background)).retryAt, RESET);
      yield* interactive;
      yield* quota.observe("github.com", headers(0));
      yield* quota.observe("github.com", headers(800, "graphql", later));
      yield* quota.observe("github.com", headers(1000));
      assert.strictEqual((yield* Effect.flip(interactive)).retryAt, RESET);
      assert.strictEqual((yield* Effect.flip(background)).retryAt, later);
      yield* TestClock.setTime(RESET);
      yield* interactive;
      assert.strictEqual((yield* Effect.flip(background)).retryAt, later);
      yield* TestClock.setTime(later);
      yield* background;
    }).pipe(Effect.provide(GitHubQuota.layer)),
  );

  const spentBy =
    (thread: string, tool: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.provideService(Spender, { threadId: ThreadId.make(thread), tool }));

  it.effect("charges each thread and tool in the current hour, and nobody outside a tool", () =>
    Effect.gen(function* () {
      const quota = yield* GitHubQuota.GitHubQuota;
      yield* TestClock.setTime(RESET - 600_000);
      const hour = Math.floor((RESET - 600_000) / 3_600_000) * 3_600_000;
      yield* quota.record(1).pipe(spentBy("a", "pull_request_read"));
      yield* quota.record(2).pipe(spentBy("a", "pull_request_read"));
      yield* quota.record().pipe(spentBy("a", "ci_logs"));
      yield* quota.record(1).pipe(spentBy("b", "list_issues"));
      yield* quota.record(5);
      yield* quota.recordPath("/repos/acme/web/issues?token=x").pipe(spentBy("b", "api_read"));
      yield* quota.recordPath("/repos/acme/web/issues").pipe(spentBy("b", "api_read"));
      yield* quota.recordPath("/repos/acme/web/pulls");

      const report = yield* quota.report;
      assert.strictEqual(report.hourStartedAt, hour);
      assert.deepStrictEqual(report.unattributed, { requests: 1, points: 5 });
      assert.deepStrictEqual(report.threads, [
        {
          threadId: ThreadId.make("a"),
          requests: 3,
          points: 3,
          tools: [
            { tool: "pull_request_read", requests: 2, points: 3 },
            { tool: "ci_logs", requests: 1, points: 0 },
          ],
          paths: [],
        },
        {
          threadId: ThreadId.make("b"),
          requests: 1,
          points: 1,
          tools: [{ tool: "list_issues", requests: 1, points: 1 }],
          paths: ["/repos/acme/web/issues"],
        },
      ]);

      yield* TestClock.setTime(hour + 3_600_000);
      const next = yield* quota.report;
      assert.deepStrictEqual(next.threads, []);
      assert.deepStrictEqual(next.unattributed, { requests: 0, points: 0 });
    }).pipe(Effect.provide(GitHubQuota.layer)),
  );

  it.effect("reports the lowest balance of a live window, per credential, until it resets", () =>
    Effect.gen(function* () {
      const quota = yield* GitHubQuota.GitHubQuota;
      yield* TestClock.setTime(RESET - 600_000);
      const work = { source: "gh", account: "work" } as const;
      yield* quota.observe("GitHub.com", headers(9000), work);
      yield* quota.observe("github.com", headers(8990), work);
      // A delayed answer in the same window cannot give quota back.
      yield* quota.observe("github.com", headers(9500), work);
      yield* quota.observe("github.com", headers(999, "core"), work);
      yield* quota.observe("github.com", headers(0), { source: "app" });
      const rows = (yield* quota.report).balances.map(
        ({ host, source, login, resource, remaining, paused }) =>
          [host, source, login, resource, remaining, paused] as const,
      );
      assert.deepStrictEqual(rows, [
        ["github.com", "app", undefined, "graphql", 0, "all"],
        ["github.com", "gh", "work", "core", 999, "background"],
        ["github.com", "gh", "work", "graphql", 8990, undefined],
      ]);

      yield* TestClock.setTime(RESET);
      assert.deepStrictEqual((yield* quota.report).balances, []);
    }).pipe(Effect.provide(GitHubQuota.layer)),
  );

  it.effect("reports a pause until the last window holding it resets, as admit does", () =>
    Effect.gen(function* () {
      const quota = yield* GitHubQuota.GitHubQuota;
      yield* TestClock.setTime(RESET - 600_000);
      const later = RESET + 1_800_000;
      for (const [resource, remaining] of [
        ["core", 0],
        ["graphql", 500],
      ] as const) {
        yield* quota.observe("github.com", headers(remaining, resource));
        yield* quota.observe("github.com", headers(remaining, resource, later));
        assert.strictEqual(
          (yield* Effect.flip(quota.admit("github.com", resource))).retryAt,
          later,
        );
      }
      assert.deepStrictEqual(
        (yield* quota.report).balances.map(({ resource, paused, pausedUntil }) => [
          resource,
          paused,
          pausedUntil,
        ]),
        [
          ["core", "all", later],
          ["graphql", "background", later],
        ],
      );
    }).pipe(Effect.provide(GitHubQuota.layer)),
  );

  it.effect("pauses on an implausible answer as before, and keeps it out of the report", () =>
    Effect.gen(function* () {
      const quota = yield* GitHubQuota.GitHubQuota;
      yield* TestClock.setTime(RESET - 600_000);
      const answers = [
        headers(0, "Core; drop=1"),
        headers(0, "a".repeat(65)),
        { ...headers(0, "search"), "x-ratelimit-limit": "10000.5" },
        { ...headers(0, "code_search"), "x-ratelimit-remaining": "0.5" },
        headers(0, "graphql", RESET + 30 * 86_400_000),
        headers(0, "core", 9e18),
      ];
      for (const answer of answers) {
        yield* quota.observe("github.com", answer);
        const resource = answer["x-ratelimit-resource"];
        const paused = yield* Effect.flip(quota.admit("github.com", resource));
        assert.strictEqual(paused.resource, resource);
      }
      assert.deepStrictEqual((yield* quota.report).balances, []);
    }).pipe(Effect.provide(GitHubQuota.layer)),
  );

  it.effect("holds a bounded number of rows, dropping spent windows before live ones", () =>
    Effect.gen(function* () {
      const quota = yield* GitHubQuota.GitHubQuota;
      yield* TestClock.setTime(RESET - 600_000);
      yield* quota.observe("kept.example", headers(5000));
      for (let index = 0; index < 99; index++) {
        yield* quota.observe(`short${index}.example`, headers(5000, "core", RESET - 300_000));
      }
      yield* TestClock.setTime(RESET - 300_000);
      yield* quota.observe("late.example", headers(5000));
      const hosts = (yield* quota.report).balances.map((balance) => balance.host);
      assert.deepStrictEqual(hosts, ["kept.example", "late.example"]);

      for (let index = 0; index < 150; index++) {
        yield* quota.observe(`host${index}.example`, headers(5000));
      }
      const full = (yield* quota.report).balances.map((balance) => balance.host);
      assert.strictEqual(full.length, 100);
      assert.include(full, "host149.example");
      assert.notInclude(full, "kept.example");
    }).pipe(Effect.provide(GitHubQuota.layer)),
  );

  it.effect("keeps a row's most pressing windows when a host names many resets", () =>
    Effect.gen(function* () {
      const quota = yield* GitHubQuota.GitHubQuota;
      yield* TestClock.setTime(RESET - 600_000);
      for (let index = 1; index <= 5; index++) {
        yield* quota.observe(
          "github.com",
          headers(1000 * index, "graphql", RESET + index * 60_000),
        );
      }
      assert.strictEqual((yield* quota.report).balances[0]?.remaining, 1000);
      // The healthiest window, past the cap, is not held once the others reset.
      yield* TestClock.setTime(RESET + 4 * 60_000);
      assert.deepStrictEqual((yield* quota.report).balances, []);
    }).pipe(Effect.provide(GitHubQuota.layer)),
  );

  it.effect("cuts a recorded path to a fixed length", () =>
    Effect.gen(function* () {
      const quota = yield* GitHubQuota.GitHubQuota;
      yield* quota.record().pipe(spentBy("a", "api_read"));
      yield* quota.recordPath(`/repos/${"x".repeat(5000)}`).pipe(spentBy("a", "api_read"));
      const [path] = (yield* quota.report).threads[0]!.paths;
      assert.strictEqual(path, `/repos/${"x".repeat(249)}`);
    }).pipe(Effect.provide(GitHubQuota.layer)),
  );
});
