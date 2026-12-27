import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ArgosRoundStore } from "../argosRounds/ArgosRoundStore.ts";
import { inMemoryRoundStore } from "../argosRounds/ArgosRoundStore.testkit.ts";
import * as ArgosRounds from "../argosRounds/ArgosRounds.ts";
import * as StepServices from "./stepServices.ts";

const key = { repository: "acme/app", branch: "feat/1" };

it.effect("#704/AC-8 a workflow step claims rounds but cannot reset the budget", () => {
  const store = inMemoryRoundStore();
  return Effect.gen(function* () {
    // The step's other services are built lazily and none of them is used here.
    const unused = undefined as never;
    const context = StepServices.forStep(
      unused,
      unused,
      unused,
      unused,
      yield* ArgosRounds.ArgosRounds,
      "run",
      "step",
    );
    const rounds = Context.get(context, ArgosRounds.ArgosRounds);
    const claim = { ...key, headSha: "h1", source: "workflow" };
    assert.deepStrictEqual(yield* rounds.claim(claim), { granted: true, round: 1 });
    const error = yield* Effect.flip(rounds.reset({ ...key, by: "workflow" }));
    assert.strictEqual(error._tag, "ArgosRoundStoreError");
    assert.deepStrictEqual((yield* store.load(key)).resets, []);
  }).pipe(
    Effect.provide(ArgosRounds.layer.pipe(Layer.provide(Layer.succeed(ArgosRoundStore, store)))),
  );
});
