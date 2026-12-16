import {
  ContextWindowDetailError,
  type ContextWindowDetailInput,
  type ContextWindowDetailResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

/**
 * Reads the items behind one row of a thread's context window from its live provider session.
 * Whatever goes wrong, the caller learns only `unavailable` or `unsupported`: a thread that does
 * not exist, one that is deleted and one with no session answer alike, and provider text stays
 * in the server log.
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

  const unavailable = () => new ContextWindowDetailError({ reason: "unavailable" });
  const unavailableAfter =
    (operation: string, input: ContextWindowDetailInput) => (cause: unknown) =>
      Effect.logWarning("orchestration-v2.context-window-detail-unavailable", {
        operation,
        threadId: input.threadId,
        category: input.category,
        code: Predicate.hasProperty(cause, "_tag") ? cause._tag : "unknown",
      }).pipe(Effect.andThen(Effect.fail(unavailable())));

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
    const providerSessionId = providerThread?.providerSessionId;
    if (providerThread === undefined || providerSessionId == null) return yield* unavailable();
    const runtime = yield* sessions
      .get(providerSessionId)
      .pipe(Effect.catch(unavailableAfter("getProviderSession", input)));
    if (Option.isNone(runtime)) return yield* unavailable();
    if (runtime.value.readContextWindowDetail === undefined) {
      return yield* new ContextWindowDetailError({ reason: "unsupported" });
    }
    return yield* runtime.value
      .readContextWindowDetail({ providerThread, category: input.category })
      .pipe(
        Effect.catch((cause) =>
          isDetailError(cause)
            ? Effect.fail(new ContextWindowDetailError({ reason: cause.reason }))
            : unavailableAfter("readContextWindowDetail", input)(cause),
        ),
        Effect.catchDefect(unavailableAfter("readContextWindowDetail", input)),
      );
  });

  return ContextWindowDetailService.of({ read });
});

export const layer = Layer.effect(ContextWindowDetailService, make);
