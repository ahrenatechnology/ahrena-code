import { assert, it } from "@effect/vitest";
import {
  ContextWindowDetailError,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ContextWindowDetail from "./ContextWindowDetailService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

const threadId = ThreadId.make("thread:context-detail-service");
const providerThreadId = ProviderThreadId.make("provider-thread:context-detail-service");
const providerSessionId = ProviderSessionId.make("session:context-detail-service");
const canary = "upstream-secret-canary https://provider.example/v1?key=sk-canary";
const items = [
  { label: "CLAUDE.md", tokens: 1200 },
  { label: "docs/AGENTS.md", tokens: 300 },
];

class ProviderFailure extends Schema.TaggedError<ProviderFailure>()("ProviderFailure", {
  text: Schema.String,
}) {}

const encodeError = Schema.encodeUnknownSync(ContextWindowDetailError);

type Runtime = {
  readonly detail?: (
    category: string,
  ) => Effect.Effect<unknown, ContextWindowDetailError | ProviderFailure>;
};

function layerTest(options: {
  readonly thread?: "live" | "deleted" | "no-session" | "unknown";
  readonly session?: "live" | "ended";
  readonly runtime?: Runtime;
}) {
  const calls = { sessionReads: 0, detailReads: [] as Array<string> };
  const thread = options.thread ?? "live";
  const projections = Layer.mock(ProjectionStore.ProjectionStoreV2)({
    getThreadRecords: (id) =>
      thread === "unknown"
        ? Effect.fail(new ProjectionStore.ProjectionStoreThreadNotFoundError({ threadId: id }))
        : Effect.succeed({
            thread: {
              id,
              activeProviderThreadId: providerThreadId,
              deletedAt: thread === "deleted" ? "2026-12-01T00:00:00.000Z" : null,
            },
            providerThreads: [
              {
                id: providerThreadId,
                providerSessionId: thread === "no-session" ? null : providerSessionId,
              },
            ],
          } as never),
  });
  const sessions = Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
    get: () =>
      Effect.sync(() => calls.sessionReads++).pipe(
        Effect.as(
          options.session === "ended"
            ? Option.none()
            : Option.some({
                driver: "claudeAgent",
                ...(options.runtime?.detail === undefined
                  ? {}
                  : {
                      readContextWindowDetail: ({ category }: { category: string }) =>
                        Effect.sync(() => calls.detailReads.push(category)).pipe(
                          Effect.andThen(options.runtime?.detail?.(category) ?? Effect.void),
                        ),
                    }),
              } as never),
        ),
      ),
  });
  return {
    calls,
    layer: ContextWindowDetail.layer.pipe(Layer.provide(Layer.mergeAll(projections, sessions))),
  };
}

const read = Effect.gen(function* () {
  const service = yield* ContextWindowDetail.ContextWindowDetailService;
  return yield* service.read({ threadId, category: "memory_files" });
});

it.effect("reads the items of a category from the live session of the thread", () => {
  const { calls, layer } = layerTest({
    runtime: { detail: () => Effect.succeed({ category: "memory_files", items }) },
  });
  return Effect.gen(function* () {
    const result = yield* read;

    assert.deepEqual(result, { category: "memory_files", items });
    assert.deepEqual(calls.detailReads, ["memory_files"]);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "answers unavailable for an unknown thread and a deleted one without reading a session",
  () =>
    Effect.gen(function* () {
      const answers = yield* Effect.forEach(["unknown", "deleted"] as const, (thread) => {
        const { calls, layer } = layerTest({ thread, runtime: { detail: () => Effect.void } });
        return read.pipe(
          Effect.flip,
          Effect.map((error) => {
            assert.strictEqual(calls.sessionReads, 0);
            return encodeError(error);
          }),
          Effect.provide(layer),
        );
      });

      assert.deepEqual(answers, [
        { _tag: "ContextWindowDetailError", reason: "unavailable" },
        { _tag: "ContextWindowDetailError", reason: "unavailable" },
      ]);
    }),
);

it.effect.each([
  { name: "a provider thread with no session", options: { thread: "no-session" as const } },
  { name: "a session that has ended", options: { session: "ended" as const } },
])("answers unavailable for $name", ({ options }) => {
  const { calls, layer } = layerTest({ ...options, runtime: { detail: () => Effect.void } });
  return Effect.gen(function* () {
    const error = yield* read.pipe(Effect.flip);

    assert.deepEqual(encodeError(error), {
      _tag: "ContextWindowDetailError",
      reason: "unavailable",
    });
    assert.deepEqual(calls.detailReads, []);
  }).pipe(Effect.provide(layer));
});

it.effect("answers unsupported when the provider cannot read the detail", () => {
  const { layer } = layerTest({ runtime: {} });
  return Effect.gen(function* () {
    const error = yield* read.pipe(Effect.flip);

    assert.deepEqual(encodeError(error), {
      _tag: "ContextWindowDetailError",
      reason: "unsupported",
    });
  }).pipe(Effect.provide(layer));
});

it.effect.each([
  {
    name: "a provider failure",
    detail: () => Effect.fail(new ProviderFailure({ text: canary })),
  },
  { name: "a provider defect", detail: () => Effect.die(new Error(canary)) },
])("answers unavailable for $name with no provider text", ({ detail }) => {
  const { layer } = layerTest({ runtime: { detail } });
  return Effect.gen(function* () {
    const error = yield* read.pipe(Effect.flip);

    assert.deepEqual(encodeError(error), {
      _tag: "ContextWindowDetailError",
      reason: "unavailable",
    });
    assert.notInclude(JSON.stringify(error), "canary");
  }).pipe(Effect.provide(layer));
});
