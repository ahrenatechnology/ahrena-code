import {
  ContextWindowDetailError,
  type ContextWindowDetailInput,
  type ContextWindowDetailResult,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import * as ContextWindowDetailCache from "./ContextWindowDetailCache.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

/**
 * Reads the items behind one row of a thread's context window: from its live provider session,
 * else from what its last turn kept. The caller learns `unavailable` (a retry may work),
 * `session_closed` (a new message refreshes it) or `unsupported`; provider text stays in the log.
 */
export class ContextWindowDetailService extends Context.Service<
  ContextWindowDetailService,
  {
    readonly read: (
      input: ContextWindowDetailInput,
    ) => Effect.Effect<ContextWindowDetailResult, ContextWindowDetailError>;
  }
>()("ahrena-code/orchestration-v2/ContextWindowDetailService") {}

const isDetailError = Schema.is(ContextWindowDetailError);

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const cache = yield* ContextWindowDetailCache.ContextWindowDetailCache;

  const unavailable = () => new ContextWindowDetailError({ reason: "unavailable" });
  const unavailableAfter =
    (operation: string, input: ContextWindowDetailInput) => (cause: unknown) =>
      Effect.logWarning("orchestration-v2.context-window-detail-unavailable", {
        operation,
        threadId: input.threadId,
        category: input.category,
        code: Predicate.hasProperty(cause, "_tag") ? cause._tag : "unknown",
      }).pipe(Effect.andThen(Effect.fail(unavailable())));

  const readLive = (
    runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
    providerThread: OrchestrationV2ProviderThread,
    input: ContextWindowDetailInput,
  ) =>
    runtime.readContextWindowDetail === undefined
      ? Effect.fail(new ContextWindowDetailError({ reason: "unsupported" }))
      : runtime.readContextWindowDetail({ providerThread, category: input.category }).pipe(
          Effect.catch((cause) =>
            isDetailError(cause)
              ? Effect.fail(new ContextWindowDetailError({ reason: cause.reason }))
              : unavailableAfter("readContextWindowDetail", input)(cause),
          ),
          Effect.catchDefect(unavailableAfter("readContextWindowDetail", input)),
        );

  // The last turn's read stands in where the live one cannot answer; `unsupported` never falls back.
  const orKept = (
    providerThread: OrchestrationV2ProviderThread,
    input: ContextWindowDetailInput,
    live: Effect.Effect<ContextWindowDetailResult, ContextWindowDetailError>,
    empty: ContextWindowDetailError,
  ) =>
    live.pipe(
      Effect.catchIf(
        (error) => error.reason !== "unsupported",
        (error) =>
          cache.get({ providerThreadId: providerThread.id, category: input.category }).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.fail(error.reason === "unavailable" ? error : empty),
                onSome: Effect.succeed,
              }),
            ),
          ),
      ),
    );

  const read = Effect.fn("ContextWindowDetailService.read")(function* (
    input: ContextWindowDetailInput,
  ) {
    const records = yield* projections
      .getThreadRecords(input.threadId, ["providerThreads"])
      .pipe(
        Effect.catch((cause) =>
          Predicate.isTagged(cause, "ProjectionStoreThreadNotFoundError")
            ? Effect.fail(unavailable())
            : unavailableAfter("getThreadRecords", input)(cause),
        ),
      );
    if (records.thread.deletedAt != null) return yield* unavailable();
    const providerThread = records.providerThreads.find(
      (candidate) => candidate.id === records.thread.activeProviderThreadId,
    );
    if (providerThread === undefined) return yield* unavailable();
    const closed = new ContextWindowDetailError({ reason: "session_closed" });
    const providerSessionId = providerThread.providerSessionId;
    const live =
      providerSessionId == null
        ? Effect.fail(closed)
        : sessions.get(providerSessionId).pipe(
            Effect.catch(unavailableAfter("getProviderSession", input)),
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.fail(closed),
                onSome: (runtime) => readLive(runtime, providerThread, input),
              }),
            ),
          );
    return yield* orKept(providerThread, input, live, closed);
  });

  return ContextWindowDetailService.of({ read });
});

export const layer = Layer.effect(ContextWindowDetailService, make);
