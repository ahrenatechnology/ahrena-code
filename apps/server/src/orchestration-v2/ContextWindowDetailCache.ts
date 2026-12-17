import type {
  ContextItemCategoryId,
  ContextWindowDetailResult,
  ProviderThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

/**
 * What a turn's end read of the context window left for each provider thread, outside the session
 * runtime: a released session takes its own state with it, this stays until the process ends.
 * One entry is a few dozen item rows, so the bound is on threads, oldest dropped first.
 */
export const MAX_CACHED_THREADS = 64;

export class ContextWindowDetailCache extends Context.Service<
  ContextWindowDetailCache,
  {
    readonly keep: (input: {
      readonly providerThreadId: ProviderThreadId;
      readonly details: ReadonlyArray<ContextWindowDetailResult>;
    }) => Effect.Effect<void>;
    readonly get: (input: {
      readonly providerThreadId: ProviderThreadId;
      readonly category: ContextItemCategoryId;
    }) => Effect.Effect<Option.Option<ContextWindowDetailResult>>;
  }
>()("ahrena-code/orchestration-v2/ContextWindowDetailCache") {}

const make = Effect.sync(() => {
  // Insertion order is age: a thread kept again moves to the newest end.
  const byThread = new Map<ProviderThreadId, ReadonlyArray<ContextWindowDetailResult>>();
  return ContextWindowDetailCache.of({
    keep: Effect.fn("ContextWindowDetailCache.keep")(({ providerThreadId, details }) =>
      Effect.sync(() => {
        byThread.delete(providerThreadId);
        byThread.set(providerThreadId, details);
        for (const oldest of byThread.keys()) {
          if (byThread.size <= MAX_CACHED_THREADS) break;
          byThread.delete(oldest);
        }
      }),
    ),
    get: Effect.fn("ContextWindowDetailCache.get")(({ providerThreadId, category }) =>
      Effect.sync(() =>
        Option.fromNullishOr(
          byThread.get(providerThreadId)?.find((detail) => detail.category === category),
        ),
      ),
    ),
  });
});

export const layer = Layer.effect(ContextWindowDetailCache, make);
