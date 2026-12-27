import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { ArgosRoundStore, ArgosRoundStoreError } from "./ArgosRoundStore.ts";
import { inMemoryRoundStore } from "./ArgosRoundStore.testkit.ts";
import * as ArgosRounds from "./ArgosRounds.ts";
import { resetRequested } from "./requests.ts";

const key = { repository: "acme/app", branch: "feat/1" };
const head = (n: number) => ({ ...key, headSha: `h${n}`, source: "workflow" });

const layerRounds = (store: ArgosRoundStore["Service"]) =>
  ArgosRounds.layer.pipe(Layer.provide(Layer.succeed(ArgosRoundStore, store)));

const spend = Effect.gen(function* () {
  const rounds = yield* ArgosRounds.ArgosRounds;
  for (const n of [1, 2, 3]) {
    yield* TestClock.adjust("1 second");
    yield* rounds.publish({ ...head(n), verdict: "request-changes", findings: [] });
  }
  yield* TestClock.adjust("1 second");
  return rounds;
});

it.effect("#704/AC-8 a person's reset is recorded under their name and reopens the budget", () => {
  const store = inMemoryRoundStore();
  return Effect.gen(function* () {
    const rounds = yield* spend;
    yield* resetRequested(rounds, key, "Fernando's Mac");
    const record = yield* store.load(key);
    assert.deepStrictEqual(
      record.resets.map((reset) => reset.resetBy),
      ["Fernando's Mac"],
    );
    yield* TestClock.adjust("1 second");
    assert.deepStrictEqual(yield* rounds.claim(head(4)), { granted: true, round: 1 });
  }).pipe(Effect.provide(layerRounds(store)));
});

it.effect("#704/AC-8 a reset the store refuses says so without the store's text", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    const error = yield* Effect.flip(resetRequested(rounds, key, "Mac"));
    assert.strictEqual(error._tag, "ArgosRoundsRequestError");
    assert.match(error.message, /^Failed to reset the Argos rounds\. \(correlation id \w+\)$/);
  }).pipe(
    Effect.provide(
      layerRounds({
        ...inMemoryRoundStore(),
        saveReset: () =>
          Effect.fail(new ArgosRoundStoreError({ operation: "saveReset", cause: "canary" })),
      }),
    ),
  ),
);
