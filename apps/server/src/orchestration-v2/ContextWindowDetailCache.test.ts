import { assert, it } from "@effect/vitest";
import { ProviderThreadId, type ContextWindowDetailResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ContextWindowDetailCache from "./ContextWindowDetailCache.ts";

const providerThreadId = ProviderThreadId.make("provider-thread:detail-cache");
const memory: ContextWindowDetailResult = {
  category: "memory_files",
  items: [{ label: "CLAUDE.md", tokens: 1200 }],
};
const skills: ContextWindowDetailResult = {
  category: "skills",
  items: [{ label: "review", tokens: 80 }],
};

const withCache = <A>(
  body: (cache: ContextWindowDetailCache.ContextWindowDetailCache["Service"]) => Effect.Effect<A>,
) =>
  Effect.gen(function* () {
    return yield* body(yield* ContextWindowDetailCache.ContextWindowDetailCache);
  }).pipe(Effect.provide(ContextWindowDetailCache.layer));

it.effect("#329/AC-1: answers a category from what was kept for the provider thread", () =>
  withCache((cache) =>
    Effect.gen(function* () {
      yield* cache.keep({ providerThreadId, details: [memory, skills] });

      assert.deepEqual(
        yield* cache.get({ providerThreadId, category: "memory_files" }),
        Option.some(memory),
      );
      assert.deepEqual(
        yield* cache.get({ providerThreadId, category: "skills" }),
        Option.some(skills),
      );
      assert.isTrue(Option.isNone(yield* cache.get({ providerThreadId, category: "mcp_tools" })));
    }),
  ),
);

it.effect("#329/AC-1: a newer turn replaces everything kept for the provider thread", () =>
  withCache((cache) =>
    Effect.gen(function* () {
      yield* cache.keep({ providerThreadId, details: [memory, skills] });
      const newer = { ...memory, items: [{ label: "CLAUDE.md", tokens: 900 }] };
      yield* cache.keep({ providerThreadId, details: [newer] });

      assert.deepEqual(
        yield* cache.get({ providerThreadId, category: "memory_files" }),
        Option.some(newer),
      );
      assert.isTrue(Option.isNone(yield* cache.get({ providerThreadId, category: "skills" })));
    }),
  ),
);

it.effect("#329/AC-1: keeps one provider thread apart from another", () =>
  withCache((cache) =>
    Effect.gen(function* () {
      yield* cache.keep({ providerThreadId, details: [memory] });

      const other = ProviderThreadId.make("provider-thread:another");
      assert.isTrue(
        Option.isNone(yield* cache.get({ providerThreadId: other, category: "memory_files" })),
      );
    }),
  ),
);

it.effect("#329/AC-4: holds a bounded number of provider threads, dropping the oldest", () =>
  withCache((cache) =>
    Effect.gen(function* () {
      const limit = ContextWindowDetailCache.MAX_CACHED_THREADS;
      const id = (index: number) => ProviderThreadId.make(`provider-thread:bounded-${index}`);
      for (let index = 0; index <= limit; index++) {
        yield* cache.keep({ providerThreadId: id(index), details: [memory] });
      }

      assert.isTrue(
        Option.isNone(yield* cache.get({ providerThreadId: id(0), category: "memory_files" })),
      );
      assert.isTrue(
        Option.isSome(yield* cache.get({ providerThreadId: id(limit), category: "memory_files" })),
      );
    }),
  ),
);
