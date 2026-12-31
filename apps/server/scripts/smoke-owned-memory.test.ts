import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as Memory from "../src/ahrena/OwnedMemory.ts";
import { smokeOwnedMemory } from "./smoke-owned-memory.ts";

it.effect.each(["authentication", "status", "status timeout", "no exit", "success"] as const)(
  "#696 releases the native helper after %s",
  (scenario) =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<Memory.Instance, Memory.StartFailure>();
      const exited = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      let stops = 0;
      const calls: string[] = [];
      const runtime = Memory.Runtime.of({
        start: ({ host, inheritEnvironment }) => {
          assert.equal(host, "127.0.0.1");
          assert.isFalse(inheritEnvironment);
          return {
            ready,
            exited,
            requestStop: () => {
              stops++;
              Deferred.doneUnsafe(stopped, Effect.void);
            },
          };
        },
      });
      if (scenario === "authentication") yield* Deferred.fail(ready, "start_failed");
      else
        yield* Deferred.succeed(ready, {
          instanceId: "fixture",
          sendHookBatch: () => Effect.fail("unavailable" as const),
          callTool: (name, args) => {
            calls.push(name);
            assert.deepEqual(args, {});
            if (scenario === "status timeout") return Effect.never;
            return scenario === "status" ? Effect.fail("unavailable" as const) : Effect.void;
          },
        });
      const fiber = yield* smokeOwnedMemory(runtime, "/fixture", Redacted.make("fixture")).pipe(
        Effect.result,
        Effect.forkChild,
      );
      if (scenario === "status timeout") yield* TestClock.adjust("46 seconds");
      yield* Deferred.await(stopped);
      const premature = fiber.pollUnsafe() !== undefined;
      if (scenario === "no exit") yield* TestClock.adjust("11 seconds");
      const expired = fiber.pollUnsafe() !== undefined;
      yield* Deferred.succeed(exited, undefined);
      assert.isFalse(premature);
      assert.equal(expired, scenario === "no exit");
      const result = yield* Fiber.join(fiber);
      assert.equal(result._tag, scenario === "success" ? "Success" : "Failure");
      if (result._tag === "Failure") {
        if (scenario === "authentication") assert.equal(result.failure, "start_failed");
        else if (scenario === "status") assert.equal(result.failure, "unavailable");
        else
          assert.equal(typeof result.failure === "object" && result.failure._tag, "TimeoutError");
      }
      assert.equal(stops, 1);
      assert.deepEqual(calls, scenario === "authentication" ? [] : ["memory_status"]);
    }),
);
