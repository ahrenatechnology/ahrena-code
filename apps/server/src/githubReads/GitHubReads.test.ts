import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import type { SourceControlRestReads } from "@t3tools/source-control-core/server/driver";
import * as SourceControlUsage from "@t3tools/source-control-core/server/SourceControlUsage";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as TestClock from "effect/testing/TestClock";

import * as PullRequestReadCache from "../pullRequest/PullRequestReadCache.ts";
import * as SourceControlDrivers from "../sourceControl/builtInDrivers.ts";
import * as GitHubReads from "./GitHubReads.ts";

const TARGET = { host: "github.com", repository: "octo/hello" };

const repositoryBody = (name: string) =>
  JSON.stringify({ full_name: name, default_branch: "main", private: true });

interface Asked {
  readonly path: string;
  readonly ifNoneMatch: string | undefined;
}

/** Reads over a fake GitHub that answers each request from `respond`, with a real cache. */
const harness = Effect.fnUntraced(function* (options: {
  readonly credential?: () => string;
  readonly respond: (asked: Asked) => { readonly body: string; readonly etag?: string } | null;
  readonly gate?: Effect.Effect<void>;
}) {
  const asked: Array<Asked> = [];
  const spenders: Array<SourceControlUsage.UsageSpender | undefined> = [];
  const paths: Array<string> = [];
  const usage: SourceControlUsage.SourceControlUsage = {
    report: Effect.die("unused"),
    recordPath: (path) => Effect.sync(() => void paths.push(path)),
  };
  const restReads: SourceControlRestReads = {
    credentialScope: () => Effect.sync(() => options.credential?.() ?? "credential-a"),
    get: (input) =>
      Effect.gen(function* () {
        const request = { path: input.path, ifNoneMatch: input.ifNoneMatch };
        asked.push(request);
        spenders.push(yield* SourceControlUsage.Spender);
        yield* options.gate ?? Effect.void;
        const answer = options.respond(request);
        return {
          notModified: answer === null,
          body: answer?.body ?? "",
          etag: answer?.etag ?? null,
          nextPage: null,
          truncated: false,
        };
      }),
  };
  const drivers = SourceControlDrivers.SourceControlDrivers.of({
    kinds: [],
    get: () => Effect.succeed({ ...fakeSourceControlDriverInstance("github"), restReads, usage }),
    loaded: () => [],
  });
  const reads = yield* GitHubReads.make.pipe(
    Effect.provideService(SourceControlDrivers.SourceControlDrivers, drivers),
    Effect.provideServiceEffect(
      PullRequestReadCache.PullRequestReadCache,
      PullRequestReadCache.make.pipe(Effect.provide(KeyValueStore.layerMemory)),
    ),
  );
  return { reads, asked, spenders, paths };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("GitHubReads", (it) => {
  it.effect("shares one request between identical concurrent reads", () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      const { reads, asked } = yield* harness({
        respond: () => ({ body: repositoryBody("octo/hello") }),
        gate: Deferred.await(release),
      });
      const callers = yield* Effect.forEach(Array.from({ length: 8 }), () =>
        reads.repository(TARGET).pipe(Effect.forkChild({ startImmediately: true })),
      );
      yield* TestClock.adjust("1 millis");
      yield* Deferred.succeed(release, undefined);
      const answers = yield* Effect.forEach(callers, Fiber.join);
      assert.strictEqual(asked.length, 1);
      assert.deepStrictEqual(new Set(answers.map((answer) => answer.repository)).size, 1);
    }),
  );

  it.effect("answers from the cache, then revalidates with the ETag and keeps a 304", () =>
    Effect.gen(function* () {
      const { reads, asked } = yield* harness({
        respond: ({ ifNoneMatch }) =>
          ifNoneMatch === '"v1"' ? null : { body: repositoryBody("octo/hello"), etag: '"v1"' },
      });
      yield* reads.repository(TARGET);
      yield* TestClock.adjust("9 minutes");
      yield* reads.repository(TARGET);
      assert.strictEqual(asked.length, 1);
      yield* TestClock.adjust("2 minutes");
      const refreshed = yield* reads.repository(TARGET);
      assert.strictEqual(refreshed.repository, "octo/hello");
      assert.strictEqual(asked[1]?.ifNoneMatch, '"v1"');
      yield* reads.repository(TARGET);
      assert.strictEqual(asked.length, 2);
    }),
  );

  it.effect("never serves one credential's answer to another", () =>
    Effect.gen(function* () {
      let credential = "credential-a";
      const { reads, asked } = yield* harness({
        credential: () => credential,
        respond: () => ({ body: repositoryBody(`octo/${credential}`), etag: '"v1"' }),
      });
      yield* reads.repository(TARGET);
      credential = "credential-b";
      const other = yield* reads.repository(TARGET);
      assert.strictEqual(other.repository, "octo/credential-b");
      assert.deepStrictEqual(
        asked.map((request) => request.ifNoneMatch),
        [undefined, undefined],
      );
    }),
  );

  it.effect("keeps nothing for a reader with no credential", () =>
    Effect.gen(function* () {
      const { reads, asked } = yield* harness({
        credential: () => "",
        respond: () => ({ body: repositoryBody("octo/hello") }),
      });
      yield* reads.repository(TARGET);
      yield* reads.repository(TARGET);
      assert.strictEqual(asked.length, 2);
    }),
  );

  it.effect("asks again, without the ETag, after a write to the repository", () =>
    Effect.gen(function* () {
      const { reads, asked } = yield* harness({
        respond: () => ({ body: repositoryBody("octo/hello"), etag: '"v1"' }),
      });
      yield* reads.repository(TARGET);
      yield* reads.forget({ host: "github.com", repository: "Octo/Hello" });
      yield* reads.repository(TARGET);
      assert.deepStrictEqual(
        asked.map((request) => request.ifNoneMatch),
        [undefined, undefined],
      );
    }),
  );

  it.effect("caches CI runs for 30 seconds while one is in progress, else five minutes", () =>
    Effect.gen(function* () {
      let status = "in_progress";
      const { reads, asked } = yield* harness({
        respond: () => ({
          body: JSON.stringify({
            workflow_runs: [
              { name: "ci", status, conclusion: null, head_sha: "abc", html_url: "https://x/1" },
            ],
          }),
        }),
      });
      const runs = () => reads.ciRuns(TARGET, { branch: "main", limit: 5 });
      yield* runs();
      yield* TestClock.adjust("31 seconds");
      status = "completed";
      yield* runs();
      yield* TestClock.adjust("4 minutes");
      yield* runs();
      assert.strictEqual(asked.length, 2);
    }),
  );

  it.effect("charges a read to the calling thread and records the API path without its query", () =>
    Effect.gen(function* () {
      const { reads, spenders, paths } = yield* harness({ respond: () => ({ body: "{}" }) });
      const spender = { threadId: ThreadId.make("thread-a"), tool: "github_api_read" };
      yield* reads
        .api({ ...TARGET, path: "repos/octo/hello/labels", query: { per_page: "5" } })
        .pipe(Effect.provideService(SourceControlUsage.Spender, spender));
      assert.deepStrictEqual(spenders, [spender]);
      assert.deepStrictEqual(paths, ["/repos/octo/hello/labels"]);
    }),
  );

  it.effect("keeps API reads that differ only in case apart", () =>
    Effect.gen(function* () {
      const { reads, asked } = yield* harness({ respond: ({ path }) => ({ body: path }) });
      const read = (path: string) => reads.api({ ...TARGET, path, query: {} });
      const upper = yield* read("repos/octo/hello/contents/README.md");
      const lower = yield* read("repos/octo/hello/contents/readme.md");
      assert.notStrictEqual(upper.body, lower.body);
      assert.strictEqual(asked.length, 2);
    }),
  );
});
