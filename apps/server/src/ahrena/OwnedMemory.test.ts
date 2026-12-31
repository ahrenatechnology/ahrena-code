import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as Memory from "./OwnedMemory.ts";

const captureLogs = (logs: string[]) =>
  Logger.layer([Logger.make(({ message }) => logs.push(JSON.stringify(message)))], {
    mergeWithExisting: false,
  });

const drain = TestClock.adjust(0);

const fixture = Effect.fnUntraced(function* () {
  const launches: Array<Parameters<Memory.Runtime["Service"]["start"]>[0]> = [];
  const crash = yield* Deferred.make<void>();
  let enabled = true;
  let stops = 0;
  const storage = Memory.Storage.of({
    directory: "/fixture/owned-memory",
    load: Effect.sync(() => enabled),
    save: (value) =>
      Effect.sync(() => {
        enabled = value;
      }),
  });
  const handles: Memory.RuntimeHandle[] = [];
  let stuck = false;
  let rejectStop = false;
  const stopping = yield* Deferred.make<void>();
  const runtime = Memory.Runtime.of({
    start: (input) => {
      launches.push(input);
      const ready = Deferred.makeUnsafe<Memory.Instance, Memory.StartFailure>();
      Deferred.doneUnsafe(
        ready,
        Effect.succeed({
          instanceId: String(launches.length),
          callTool: (name) => Effect.succeed(name),
          sendHookBatch: (items) => Effect.succeed(items.map(() => "stored" as const)),
        }),
      );
      const exited = Deferred.isDoneUnsafe(crash) ? crash : Deferred.makeUnsafe<void>();
      const handle = {
        ready,
        exited,
        requestStop: () => {
          stops++;
          if (rejectStop) {
            rejectStop = false;
            throw new Error("private fixture detail");
          }
          Deferred.doneUnsafe(stopping, Effect.void);
          if (!stuck) Deferred.doneUnsafe(exited, Effect.void);
        },
      };
      handles.push(handle);
      return handle;
    },
  });
  const failure = (reason?: Memory.StartFailure) =>
    Memory.Runtime.of({
      start: (input) => {
        const handle = runtime.start(input);
        const ready = Deferred.makeUnsafe<Memory.Instance, Memory.StartFailure>();
        if (reason) Deferred.doneUnsafe(ready, Effect.fail(reason));
        return { ...handle, ready };
      },
    });
  const build = (adapter = runtime, store = storage) =>
    Memory.layer.pipe(
      Layer.provide(NodeCrypto.layer),
      Layer.provide(Layer.succeed(Memory.Storage, store)),
      Layer.provide(Layer.succeed(Memory.Runtime, adapter)),
    );
  return {
    launches,
    crash,
    build,
    storage,
    handles,
    runtime,
    stopping,
    failure,
    rejectNextStop: () => {
      rejectStop = true;
    },
    stall: () => {
      stuck = true;
    },
    stops: () => stops,
    enabled: () => enabled,
  };
});

it.effect("isolates launches, rotates credentials and stops on shutdown", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      assert.deepStrictEqual(yield* service.getStatus, {
        enabled: true,
        mode: "protected",
        state: "ready",
        reason: null,
        restartCount: 0,
        restartHistory: [],
      });
      const first = f.launches[0]!;
      assert.strictEqual(first.directory, f.storage.directory);
      assert.strictEqual(first.host, "127.0.0.1");
      assert.isFalse(first.inheritEnvironment);
      assert.isAtLeast(Redacted.value(first.token).length, 32);
      yield* service.restart;
      yield* drain;
      assert.strictEqual(f.stops(), 1);
      assert.isFalse(Redacted.value(first.token) === Redacted.value(f.launches[1]!.token));
    }).pipe(Effect.provide(f.build()));
    assert.strictEqual(f.stops(), 2);
  }),
);

it.effect(
  "#1230/AC-1 #1230/AC-2 bounds crash recovery, records each restart and allows manual recovery",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const warnings: unknown[] = [];
      const logger = Logger.layer(
        [
          Logger.make(({ logLevel, message }) => {
            if (logLevel === "Warn") warnings.push(message);
          }),
        ],
        { mergeWithExisting: false },
      );
      yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        yield* Deferred.succeed(f.crash, undefined);
        yield* Deferred.succeed(f.handles[0]!.exited, undefined);
        yield* drain;
        yield* TestClock.adjust("10 seconds");
        assert.deepStrictEqual(yield* service.getStatus, {
          enabled: true,
          mode: "protected",
          state: "unavailable",
          reason: "restart_limit",
          restartCount: 3,
          restartHistory: [
            { at: "1970-01-01T00:00:00.000Z", cause: "process_exited" },
            { at: "1970-01-01T00:00:01.000Z", cause: "process_exited" },
            { at: "1970-01-01T00:00:03.000Z", cause: "process_exited" },
            { at: "1970-01-01T00:00:07.000Z", cause: "restart_limit" },
          ],
        });
        assert.strictEqual(f.launches.length, 4);
        assert.strictEqual(f.handles.filter((h) => Deferred.isDoneUnsafe(h.exited)).length, 4);
        yield* service.restart;
        yield* drain;
        assert.strictEqual(f.launches.length, 5);
        yield* service.setEnabled(false);
        yield* drain;
        yield* TestClock.adjust("10 seconds");
        assert.strictEqual(f.launches.length, 5);
      }).pipe(Effect.provide(f.build().pipe(Layer.provideMerge(logger))));
      assert.deepStrictEqual(warnings, [
        [
          "Owned memory restart limit reached",
          { operation: "OwnedMemory.supervise", category: "restart_limit", restartCount: 3 },
        ],
      ]);
    }),
);

const timeAndCauseOnly = (status: Memory.OwnedMemoryStatus) =>
  (status.restartHistory ?? []).every(
    (entry) => Object.keys(entry).toSorted().join() === "at,cause",
  );

it.effect("#1230/AC-1 records a restart that fails to start", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    let starts = 0;
    const flaky = Memory.Runtime.of({
      start: (input) => (starts++ === 0 ? f.runtime : f.failure("start_failed")).start(input),
    });
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      yield* Deferred.succeed(f.handles[0]!.exited, undefined);
      yield* drain;
      yield* TestClock.adjust("40 seconds");
      const status = yield* service.getStatus;
      assert.strictEqual(status.reason, "start_failed");
      assert.deepStrictEqual(status.restartHistory, [
        { at: "1970-01-01T00:00:00.000Z", cause: "process_exited" },
        { at: "1970-01-01T00:00:01.000Z", cause: "start_failed" },
      ]);
      assert.isTrue(timeAndCauseOnly(status));
    }).pipe(Effect.provide(f.build(flaky)));
  }),
);

it.effect("#1230/AC-3 keeps the newest 10 restarts over the server's life", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      yield* Deferred.succeed(f.crash, undefined);
      yield* Deferred.succeed(f.handles[0]!.exited, undefined);
      for (let cycle = 0; cycle < 3; cycle++) {
        if (cycle > 0) yield* service.restart;
        yield* drain;
        yield* TestClock.adjust("10 seconds");
      }
      const history = (yield* service.getStatus).restartHistory ?? [];
      assert.strictEqual(history.length, 10);
      assert.deepStrictEqual(history[0], {
        at: "1970-01-01T00:00:03.000Z",
        cause: "process_exited",
      });
      assert.deepStrictEqual(history.at(-1), {
        at: "1970-01-01T00:00:27.000Z",
        cause: "restart_limit",
      });
    }).pipe(Effect.provide(f.build()));
  }),
);

it.effect("#1230/AC-4 keeps the history across manual restart, disable and enable", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const history = [{ at: "1970-01-01T00:00:00.000Z", cause: "process_exited" }] as const;
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      yield* Deferred.succeed(f.handles[0]!.exited, undefined);
      yield* drain;
      yield* TestClock.adjust("1 second");
      const recovered = yield* service.getStatus;
      assert.strictEqual(recovered.state, "ready");
      assert.strictEqual(recovered.restartCount, 1);
      assert.deepStrictEqual(recovered.restartHistory, history);
      for (const change of [service.restart, service.setEnabled(false), service.setEnabled(true)]) {
        yield* change;
        yield* drain;
        const status = yield* service.getStatus;
        assert.strictEqual(status.restartCount, 0);
        assert.deepStrictEqual(status.restartHistory, history);
      }
    }).pipe(Effect.provide(f.build()));
  }),
);

it.effect("persists disable across scopes and resumes with the same directory", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      yield* service.setEnabled(false);
      assert.isFalse(f.enabled());
      assert.strictEqual(f.stops(), 1);
    }).pipe(Effect.provide(f.build()));
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      assert.strictEqual((yield* service.restart).state, "disabled");
      assert.strictEqual(f.launches.length, 1);
      yield* service.setEnabled(true);
      yield* drain;
      assert.isTrue(f.enabled());
      assert.deepStrictEqual(
        f.launches.map((x) => x.directory),
        [f.storage.directory, f.storage.directory],
      );
    }).pipe(Effect.provide(f.build()));
  }),
);

it.effect("keeps startup asynchronous and exposes only fixed failure reasons", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    for (const reason of ["runtime_unavailable", "start_failed", "storage_unavailable"] as const) {
      const layer =
        reason === "storage_unavailable"
          ? f.build(undefined, { ...f.storage, load: Effect.fail(reason) })
          : f.build(f.failure(reason));
      yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        assert.strictEqual((yield* service.getStatus).reason, reason);
      }).pipe(Effect.provide(layer));
    }
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      assert.strictEqual((yield* service.getStatus).state, "starting");
      assert.strictEqual((yield* service.setEnabled(false)).state, "disabled");
    }).pipe(Effect.provide(f.build(f.failure())));
  }),
);

it.effect("contains adapter defects and times out stalled readiness", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    for (const adapter of [
      Memory.Runtime.of({
        start: () => {
          throw new Error("fixture failure");
        },
      }),
      f.failure(),
    ]) {
      yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        yield* TestClock.adjust("31 seconds");
        assert.deepStrictEqual(yield* service.getStatus, {
          enabled: true,
          mode: "protected",
          state: "unavailable",
          reason: "start_failed",
          restartCount: 0,
          restartHistory: [],
        });
      }).pipe(Effect.provide(f.build(adapter)));
    }
  }),
);

it.effect("refuses an unverified listener before authenticated readiness", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      assert.deepStrictEqual(yield* service.getStatus, {
        enabled: true,
        mode: "protected",
        state: "unavailable",
        reason: "start_failed",
        restartCount: 0,
        restartHistory: [],
      });
    }).pipe(Effect.provide(f.build(f.failure("identity_uncertain"))));
  }),
);

it.effect("bounds stalled reads and writes and releases the control lock", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      yield* TestClock.adjust("6 seconds");
      assert.strictEqual((yield* service.getStatus).reason, "storage_unavailable");
      const saving = yield* Effect.forkChild(service.setEnabled(false));
      yield* drain;
      yield* TestClock.adjust("6 seconds");
      assert.strictEqual((yield* Fiber.join(saving)).reason, "storage_unavailable");
      const restarting = yield* Effect.forkChild(service.restart);
      yield* drain;
      yield* TestClock.adjust("6 seconds");
      assert.strictEqual((yield* Fiber.join(restarting)).reason, "storage_unavailable");
    }).pipe(
      Effect.provide(
        f.build(undefined, {
          ...f.storage,
          load: Effect.never,
          save: () => Effect.never,
        }),
      ),
    );
  }),
);

it.effect(
  "interrupts a pending load on shutdown but waits for a cancelled writer before retry",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const started = yield* Deferred.make<void>();
      const cancelled = yield* Deferred.make<void>();
      const stalled = Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(cancelled, undefined).pipe(Effect.asVoid)),
      );
      yield* Deferred.await(started).pipe(
        Effect.provide(f.build(undefined, { ...f.storage, load: stalled })),
      );
      yield* Deferred.await(cancelled);
      const saving = yield* Deferred.make<void>();
      const finishSave = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        const writer = yield* Effect.forkChild(service.setEnabled(false));
        yield* Deferred.await(saving);
        yield* Fiber.interrupt(writer);
        assert.strictEqual((yield* service.getStatus).state, "unavailable");
        assert.isTrue(Option.isNone(yield* service.getInstance));
        const retry = yield* Effect.forkChild(service.restart);
        yield* drain;
        const blocked = retry.pollUnsafe() === undefined;
        yield* Deferred.succeed(finishSave, undefined);
        yield* Fiber.join(retry);
        yield* drain;
        assert.isTrue(blocked);
        assert.strictEqual(f.launches.length, 2);
      }).pipe(
        Effect.provide(
          f.build(undefined, {
            ...f.storage,
            save: () =>
              Deferred.succeed(saving, undefined).pipe(Effect.andThen(Deferred.await(finishSave))),
          }),
        ),
      );
    }),
);

it.effect("closes the service without waiting for an uninterruptible storage acquisition", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const cleaned = yield* Deferred.make<void>();
    const load = Effect.acquireUseRelease(
      Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      () => Effect.succeed(true),
      () => Deferred.succeed(cleaned, undefined).pipe(Effect.asVoid),
    );
    const closing = yield* Deferred.await(entered).pipe(
      Effect.provide(f.build(undefined, { ...f.storage, load })),
      Effect.forkChild,
    );
    yield* Deferred.await(entered);
    yield* drain;
    const closedBeforeRelease = closing.pollUnsafe() !== undefined;
    yield* Deferred.succeed(release, undefined);
    yield* Deferred.await(cleaned);
    yield* Fiber.join(closing);
    assert.isTrue(closedBeforeRelease);
    assert.strictEqual(f.launches.length, 0);
  }),
);

it.effect("times out a stuck finalizer and serializes the next write behind it", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const writes: boolean[] = [];
    const save = Effect.fnUntraced(function* (enabled: boolean) {
      writes.push(enabled);
      if (enabled) return yield* f.storage.save(true);
      yield* Effect.void.pipe(
        Effect.ensuring(
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(f.storage.save(false).pipe(Effect.orDie)),
          ),
        ),
      );
    });
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      const first = yield* Effect.forkChild(service.setEnabled(false));
      yield* Deferred.await(entered);
      yield* drain;
      yield* TestClock.adjust("6 seconds");
      const expired = first.pollUnsafe() !== undefined;
      const retry = yield* Effect.forkChild(service.setEnabled(true));
      yield* drain;
      yield* TestClock.adjust("6 seconds");
      const retryExpired = retry.pollUnsafe() !== undefined;
      const last = yield* Effect.forkChild(service.setEnabled(true));
      yield* drain;
      const attemptsBeforeRelease = writes.length;
      yield* Deferred.succeed(release, undefined);
      assert.isTrue(expired);
      assert.isTrue(retryExpired);
      assert.strictEqual((yield* Fiber.join(first)).reason, "storage_unavailable");
      assert.strictEqual((yield* Fiber.join(retry)).reason, "storage_unavailable");
      assert.strictEqual(attemptsBeforeRelease, 1);
      yield* Fiber.join(last);
      assert.deepStrictEqual(writes, [false, true]);
      assert.isTrue(f.enabled());
    }).pipe(Effect.provide(f.build(undefined, { ...f.storage, save })));
  }),
);

it.effect("revokes old tool references and waits for confirmed exit before replacement", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      const previous = Option.getOrThrow(yield* service.getInstance);
      const call = previous.callTool("read", {});
      assert.strictEqual(yield* call, "read");
      f.stall();
      const restart = yield* Effect.forkChild(service.restart);
      yield* Deferred.await(f.stopping);
      assert.isTrue(Option.isNone(yield* service.getInstance));
      assert.strictEqual(yield* Effect.flip(Effect.asVoid(call)), "unavailable");
      yield* TestClock.adjust("6 seconds");
      assert.strictEqual((yield* Fiber.join(restart)).state, "unavailable");
      assert.strictEqual((yield* service.restart).state, "unavailable");
      assert.strictEqual(f.launches.length, 1);
      yield* Deferred.succeed(f.handles[0]!.exited, undefined);
      yield* service.restart;
      yield* drain;
      assert.strictEqual(f.launches.length, 2);
      assert.notStrictEqual(
        Option.getOrThrow(yield* service.getInstance).instanceId,
        previous.instanceId,
      );
      assert.strictEqual(yield* Effect.flip(Effect.asVoid(call)), "unavailable");
      yield* Deferred.succeed(f.handles[1]!.exited, undefined);
    }).pipe(Effect.provide(f.build()));
  }),
);

it.effect("serializes disable behind restart and never relaunches on late exit", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    f.stall();
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      const restart = yield* Effect.forkChild(service.restart);
      yield* Deferred.await(f.stopping);
      const disable = yield* Effect.forkChild(service.setEnabled(false));
      yield* TestClock.adjust("6 seconds");
      assert.strictEqual((yield* Fiber.join(restart)).state, "unavailable");
      assert.isFalse((yield* Fiber.join(disable)).enabled);
      yield* Deferred.succeed(f.handles[0]!.exited, undefined);
      yield* TestClock.adjust("10 seconds");
      assert.strictEqual(f.launches.length, 1);
      assert.isFalse(f.enabled());
      assert.strictEqual(f.stops(), 1);
    }).pipe(Effect.provide(f.build()));
  }),
);

it.effect.each(["pending", "failed"] as const)(
  "bounds server shutdown with %s readiness and stalled exit",
  (readiness) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      f.stall();
      const logs: string[] = [];
      const closing = yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        assert.strictEqual(f.launches.length, 1);
        assert.isTrue(Option.isNone(yield* service.getInstance));
      }).pipe(
        Effect.provide(
          f
            .build(f.failure(readiness === "failed" ? "start_failed" : undefined))
            .pipe(Layer.provideMerge(captureLogs(logs))),
        ),
        Effect.forkChild,
      );
      yield* Deferred.await(f.stopping);
      yield* TestClock.adjust("6 seconds");
      const closed = closing.pollUnsafe() !== undefined;
      yield* Deferred.succeed(f.handles[0]!.exited, undefined);
      yield* Fiber.join(closing);
      assert.isTrue(closed);
      assert.include(logs.join(" "), "OwnedMemory.awaitExit");
      assert.lengthOf(
        logs.filter((line) => line.includes("exit_timeout")),
        1,
      );
      assert.notInclude(logs.join(" "), "stop_request_failed");
      assert.strictEqual(f.stops(), 1);
    }),
);

it.effect.each(["disable", "share", "exit", "timeout"] as const)(
  "ends stalled tool calls on %s before adapter cleanup finishes",
  (event) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const entered = yield* Deferred.make<void>();
      const respond = yield* Deferred.make<string>();
      const exited = yield* Deferred.make<void>();
      const adapter = Memory.Runtime.of({
        start: () => {
          const ready = Deferred.makeUnsafe<Memory.Instance, Memory.StartFailure>();
          Deferred.doneUnsafe(
            ready,
            Effect.succeed({
              instanceId: "fixture",
              sendHookBatch: () => Effect.fail("unavailable" as const),
              callTool: () =>
                Deferred.succeed(entered, undefined).pipe(
                  Effect.andThen(Effect.uninterruptible(Deferred.await(respond))),
                ),
            }),
          );
          return {
            ready,
            exited,
            requestStop: () => {},
          };
        },
      });
      yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        const client = Option.getOrThrow(yield* service.getInstance);
        const pending = yield* Effect.forkChild(
          client.callTool("read", {}).pipe(Effect.asVoid, Effect.flip),
        );
        yield* Deferred.await(entered);
        const change =
          event === "disable" || event === "share"
            ? yield* Effect.forkChild(
                service.setEnabled(event === "share", event === "share" ? "shared" : "disabled"),
              )
            : undefined;
        if (event === "exit") yield* Deferred.succeed(exited, undefined);
        yield* TestClock.adjust(event === "timeout" ? "31 seconds" : "1 second");
        const completed = pending.pollUnsafe() !== undefined;
        yield* Deferred.succeed(exited, undefined);
        yield* Deferred.succeed(respond, "old");
        if (change) yield* Fiber.join(change);
        assert.isTrue(completed);
        assert.strictEqual(yield* Fiber.join(pending), "unavailable");
      }).pipe(Effect.provide(f.build(adapter)));
    }),
);

it.effect.each(["restart", "shutdown"] as const)(
  "retries a rejected stop on %s without logging adapter details",
  (retry) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const logs: string[] = [];
      f.rejectNextStop();
      yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        const old = Option.getOrThrow(yield* service.getInstance);
        const first = yield* Effect.forkChild(service.restart);
        yield* TestClock.adjust("6 seconds");
        assert.strictEqual((yield* Fiber.join(first)).state, "unavailable");
        assert.strictEqual(f.launches.length, 1);
        assert.strictEqual(
          yield* Effect.flip(Effect.asVoid(old.callTool("read", {}))),
          "unavailable",
        );
        if (retry === "restart") {
          yield* service.restart;
          yield* drain;
          assert.strictEqual(f.launches.length, 2);
        }
      }).pipe(Effect.provide(Layer.merge(f.build(), captureLogs(logs))));
      assert.strictEqual(f.stops(), retry === "restart" ? 3 : 2);
      const output = logs.join(" ");
      assert.include(output, "OwnedMemory.requestStop");
      assert.include(output, "stop_request_failed");
      assert.notInclude(output, "private fixture detail");
      assert.notInclude(output, "exit_timeout");
    }),
);

it.effect.each(["idle", "restart"] as const)(
  "reports a single exit timeout after failed readiness during %s",
  (action) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      f.stall();
      const logs: string[] = [];
      const failed = f.failure("identity_uncertain");
      const adapter = Memory.Runtime.of({
        start: (input) => (f.handles.length === 0 ? failed : f.runtime).start(input),
      });
      yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        assert.strictEqual((yield* service.getStatus).reason, "start_failed");
        assert.isTrue(Option.isNone(yield* service.getInstance));
        assert.strictEqual(f.stops(), 1);
        yield* TestClock.adjust("4 seconds");
        assert.isEmpty(logs);
        const restart = action === "restart" ? yield* Effect.forkChild(service.restart) : undefined;
        yield* TestClock.adjust("2 seconds");
        assert.lengthOf(
          logs.filter((line) => line.includes("exit_timeout")),
          1,
        );
        if (restart) assert.strictEqual((yield* Fiber.join(restart)).state, "unavailable");
        assert.strictEqual(f.launches.length, 1);
        yield* Deferred.succeed(f.handles[0]!.exited, undefined);
        yield* service.restart;
        yield* drain;
        assert.strictEqual((yield* service.getStatus).state, "ready");
        assert.strictEqual(f.launches.length, 2);
        yield* Deferred.succeed(f.handles[1]!.exited, undefined);
      }).pipe(Effect.provide(f.build(adapter).pipe(Layer.provideMerge(captureLogs(logs)))));
      assert.lengthOf(logs, 1);
      assert.strictEqual(f.stops(), 1);
    }),
);

it.effect.each(["page_not_found", "query_scope_not_found"] as const)(
  "revocation takes priority over %s from the old instance",
  (reason) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const exited = yield* Deferred.make<void>();
      const adapter = Memory.Runtime.of({
        start: () => {
          const ready = Deferred.makeUnsafe<Memory.Instance, Memory.StartFailure>();
          Deferred.doneUnsafe(
            ready,
            Effect.succeed({
              instanceId: "fixture",
              sendHookBatch: () => Effect.fail("unavailable" as const),
              callTool: (name) =>
                Effect.gen(function* () {
                  if (name === "exit") yield* Deferred.succeed(exited, undefined);
                  return yield* Effect.fail(reason);
                }),
            }),
          );
          return { ready, exited, requestStop: () => {} };
        },
      });
      yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        const client = Option.getOrThrow(yield* service.getInstance);
        assert.strictEqual(yield* Effect.flip(Effect.asVoid(client.callTool("read", {}))), reason);
        assert.strictEqual(
          yield* Effect.flip(Effect.asVoid(client.callTool("exit", {}))),
          "unavailable",
        );
      }).pipe(Effect.provide(f.build(adapter)));
    }),
);

it.effect(
  "revokes access before saving, rotates sessions and defaults legacy enable to protected",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const saving = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let shared = false;
      const store = Memory.Storage.of({
        ...f.storage,
        load: Effect.sync(() => (shared ? ("shared" as const) : true)),
        save: (_, mode) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(saving, undefined);
            yield* Deferred.await(release);
            shared = mode === "shared";
          }),
      });
      yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        const first = Option.getOrThrow(yield* service.getInstance);
        const change = yield* Effect.forkChild(service.setEnabled(true, "shared"));
        yield* drain;
        assert.isTrue(Deferred.isDoneUnsafe(saving));
        assert.isTrue(Option.isNone(yield* service.getInstance));
        assert.strictEqual((yield* service.getStatus).mode, "protected");
        assert.strictEqual(
          yield* Effect.flip(Effect.asVoid(first.callTool("read", {}))),
          "unavailable",
        );
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(change);
        yield* drain;
        assert.strictEqual((yield* service.getStatus).mode, "shared");
        const second = Option.getOrThrow(yield* service.getInstance);
        assert.notStrictEqual(first.instanceId, second.instanceId);
        yield* service.restart;
        yield* drain;
        assert.strictEqual((yield* service.getStatus).mode, "shared");
        const original = Option.getOrThrow(yield* service.getInstance);
        yield* service.setEnabled(true);
        assert.strictEqual((yield* service.getStatus).mode, "protected");
        yield* service.setEnabled(true, "shared");
        yield* drain;
        assert.notStrictEqual(Option.getOrThrow(yield* service.getInstance), original);
        assert.strictEqual(
          yield* Effect.flip(Effect.asVoid(original.callTool("read", {}))),
          "unavailable",
        );
        assert.strictEqual((yield* service.setEnabled(false)).mode, "disabled");
      }).pipe(Effect.provide(f.build(undefined, store)));
    }),
);

it.effect("fails closed on a failed downgrade and refuses inconsistent enable requests", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      const first = Option.getOrThrow(yield* service.getInstance);
      assert.strictEqual((yield* service.setEnabled(false, "shared")).state, "ready");
      assert.strictEqual(
        (yield* service.setEnabled(true, "protected")).reason,
        "storage_unavailable",
      );
      assert.isTrue(Option.isNone(yield* service.getInstance));
      assert.strictEqual(
        yield* Effect.flip(Effect.asVoid(first.callTool("read", {}))),
        "unavailable",
      );
    }).pipe(
      Effect.provide(
        f.build(undefined, {
          ...f.storage,
          load: Effect.succeed("shared" as const),
          save: () => Effect.fail("storage_unavailable"),
        }),
      ),
    );
  }),
);

it.effect("#795/AC-2 rolls back a failed launch and saves offline without starting memory", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const base = {
      localEmbeddings: false,
      semanticDedup: false,
      coldCompression: true,
      maintenance: "daily",
      observationRetentionDays: null,
    } as const;
    let saved: import("./OwnedMemoryPreferences.ts").OwnedMemoryPreferences = base;
    const store = Memory.Storage.of({
      ...f.storage,
      preferences: {
        load: Effect.sync(() => saved),
        save: (value) =>
          Effect.sync(() => {
            const old = saved;
            saved = value;
            return old;
          }),
      },
    });
    const adapter = Memory.Runtime.of({
      start: (input) =>
        input.preferences?.maintenance === "weekly"
          ? f.failure("start_failed").start(input)
          : f.runtime.start(input),
    });
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      const next = { ...base, maintenance: "weekly" } as const;
      assert.strictEqual((yield* service.configure(next)).status, "rolled_back");
      assert.deepStrictEqual(saved, base);
      assert.strictEqual((yield* service.getStatus).state, "ready");
      assert.strictEqual(f.launches.length, 3);
      yield* service.setEnabled(false);
      const expires = { ...next, observationRetentionDays: 30 };
      const settings = yield* service.getPreferences;
      assert.isTrue(
        settings.status === "available" && settings.canEnableObservationRetention === false,
      );
      assert.strictEqual((yield* service.configure(expires)).status, "unsupported");
      assert.deepStrictEqual(saved, base);
      saved = expires;
      assert.strictEqual(
        (yield* service.configure({ ...expires, observationRetentionDays: 1 })).status,
        "unsupported",
      );
      assert.strictEqual((yield* service.configure(next)).status, "applied");
      assert.deepStrictEqual(saved, next);
      assert.strictEqual(f.launches.length, 3);
    }).pipe(Effect.provide(f.build(adapter, store)));
  }),
);

it.effect.each(["load", "installed", "save", "restore", "restoreFailure"] as const)(
  "#795/AC-2 bounds %s and prevents control writes overlapping late preferences",
  (stage) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const release = yield* Deferred.make<void>();
      const entered = yield* Deferred.make<void>();
      const suspended = Effect.uninterruptible(
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      );
      const base = {
        localEmbeddings: false,
        semanticDedup: false,
        coldCompression: true,
        maintenance: "daily",
        observationRetentionDays: null,
      } as const;
      let saved: import("./OwnedMemoryPreferences.ts").OwnedMemoryPreferences = base;
      let changing = false;
      const store = Memory.Storage.of({
        ...f.storage,
        preferences: {
          load: Effect.suspend(() =>
            stage === "load" && changing ? suspended.pipe(Effect.as(saved)) : Effect.succeed(saved),
          ),
          save: (value) =>
            Effect.gen(function* () {
              const old = saved;
              if (stage === "save" || (stage === "restore" && value.maintenance === "daily"))
                yield* suspended;
              if (stage === "restoreFailure" && value.maintenance === "daily")
                return yield* Effect.fail("storage_unavailable" as const);
              saved = value;
              return old;
            }).pipe(Effect.uninterruptible),
        },
      });
      const runtime = Memory.Runtime.of({
        installed: () =>
          stage === "installed" ? suspended.pipe(Effect.as(true)) : Effect.succeed(true),
        start: (input) =>
          input.preferences?.maintenance === "weekly"
            ? f.failure("start_failed").start(input)
            : f.runtime.start(input),
      });
      yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        changing = true;
        const update = yield* Effect.forkChild(
          service.configure({
            ...base,
            localEmbeddings: stage === "installed",
            maintenance: "weekly",
          }),
        );
        yield* drain;
        const started = Deferred.isDoneUnsafe(entered);
        yield* TestClock.adjust("6 seconds");
        const returned = update.pollUnsafe() !== undefined;
        const launches = f.launches.length;
        const restart = yield* Effect.forkChild(service.restart);
        yield* drain;
        yield* TestClock.adjust("6 seconds");
        const restarted = restart.pollUnsafe() !== undefined;
        const disable = yield* Effect.forkChild(service.setEnabled(false));
        yield* drain;
        yield* TestClock.adjust("6 seconds");
        const disabled = disable.pollUnsafe() !== undefined;
        const beforeRelease = f.enabled();
        yield* Deferred.succeed(release, undefined);
        if (stage !== "restoreFailure") assert.isTrue(started);
        assert.isTrue(returned);
        assert.isTrue(restarted);
        assert.isTrue(disabled);
        assert.strictEqual((yield* Fiber.join(update)).status, "unavailable");
        if (stage === "restore" || stage === "restoreFailure") assert.strictEqual(launches, 2);
        if (stage !== "restoreFailure") {
          assert.isTrue(beforeRelease);
          assert.strictEqual((yield* Fiber.join(restart)).reason, "storage_unavailable");
          assert.strictEqual((yield* Fiber.join(disable)).reason, "storage_unavailable");
        }
        assert.strictEqual((yield* service.setEnabled(false)).state, "disabled");
        if (stage === "restore") assert.deepStrictEqual(saved, base);
        if (stage === "save") assert.strictEqual(saved.maintenance, "weekly");
      }).pipe(Effect.provide(f.build(runtime, store)));
    }),
);

it.effect("#795/AC-1 neutralizes persisted expiry at startup, resume and rollback", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const manual = {
      localEmbeddings: false,
      semanticDedup: false,
      coldCompression: true,
      observationRetentionDays: 30,
      maintenance: "manual",
    } as const;
    let saved: import("./OwnedMemoryPreferences.ts").OwnedMemoryPreferences = manual;
    const store = Memory.Storage.of({
      ...f.storage,
      preferences: {
        load: Effect.sync(() => saved),
        save: (value) =>
          Effect.sync(() => {
            const old = saved;
            saved = value;
            return old;
          }),
      },
    });
    const runtime = Memory.Runtime.of({
      start: (input) =>
        input.preferences?.maintenance === "weekly"
          ? f.failure("start_failed").start(input)
          : f.runtime.start(input),
    });
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      assert.strictEqual(f.launches[0]?.preferences?.observationRetentionDays, null);
      assert.deepStrictEqual(saved, manual);
      assert.strictEqual(
        (yield* service.configure({ ...manual, maintenance: "daily" })).status,
        "unsupported",
      );
      yield* service.setEnabled(false);
      yield* service.setEnabled(true);
      yield* drain;
      const safe = { ...manual, observationRetentionDays: null };
      assert.strictEqual(
        (yield* service.configure({ ...safe, maintenance: "weekly" })).status,
        "rolled_back",
      );
      assert.deepStrictEqual(saved, manual);
      assert.strictEqual(
        (yield* service.configure({ ...safe, maintenance: "daily" })).status,
        "applied",
      );
      assert.isNull(saved.observationRetentionDays);
      assert.strictEqual(f.launches.length, 5);
      for (const input of f.launches) assert.isNull(input.preferences?.observationRetentionDays);
    }).pipe(Effect.provide(f.build(runtime, store)));
  }),
);

it.effect.each(["save", "restore"] as const)(
  "#795/AC-2 waits for a late native %s callback before a new preference write",
  (stage) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const base = {
        localEmbeddings: false,
        semanticDedup: false,
        coldCompression: true,
        observationRetentionDays: null,
        maintenance: "daily",
      } as const;
      type Preferences = import("./OwnedMemoryPreferences.ts").OwnedMemoryPreferences;
      let saved: Preferences = base;
      const writes: string[] = [];
      let finish: (() => void) | undefined;
      const save = Effect.effectify(
        (value: Preferences, callback: (error: Error | null, previous?: Preferences) => void) => {
          const previous = saved;
          writes.push(value.maintenance);
          const commit = () => {
            saved = value;
            callback(null, previous);
          };
          if (writes.length === (stage === "save" ? 1 : 2)) finish = commit;
          else commit();
        },
      );
      const store = Memory.Storage.of({
        ...f.storage,
        preferences: {
          load: Effect.sync(() => saved),
          save: (value) => save(value).pipe(Effect.mapError(() => "storage_unavailable" as const)),
        },
      });
      const runtime = Memory.Runtime.of({
        start: (input) =>
          input.preferences?.maintenance === "weekly"
            ? f.failure("start_failed").start(input)
            : f.runtime.start(input),
      });
      yield* Effect.gen(function* () {
        const service = yield* Memory.OwnedMemory;
        yield* drain;
        const changing = yield* Effect.forkChild(
          service.configure({ ...base, maintenance: "weekly" }),
        );
        yield* drain;
        yield* TestClock.adjust("5 seconds");
        const timedOut = changing.pollUnsafe() !== undefined;
        const newer = yield* Effect.forkChild(
          service.configure({ ...base, maintenance: "manual" }),
        );
        yield* drain;
        const before = writes.slice();
        finish?.();
        yield* drain;
        assert.isTrue(timedOut);
        assert.strictEqual((yield* Fiber.join(changing)).status, "unavailable");
        assert.strictEqual((yield* Fiber.join(newer)).status, "applied");
        assert.deepStrictEqual(before, stage === "save" ? ["weekly"] : ["weekly", "daily"]);
        assert.strictEqual(saved.maintenance, "manual");
      }).pipe(Effect.provide(f.build(runtime, store)));
    }),
);

it.effect.each([
  ["#864/AC-1", "applied"],
  ["#864/AC-2", "rolled_back"],
] as const)("%s reconciles a late save with the running process (%s)", ([, expected]) =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const daily = {
      localEmbeddings: false,
      semanticDedup: false,
      coldCompression: true,
      observationRetentionDays: null,
      maintenance: "daily",
    } as const;
    const weekly = { ...daily, maintenance: "weekly" } as const;
    type Preferences = import("./OwnedMemoryPreferences.ts").OwnedMemoryPreferences;
    let saved: Preferences = daily;
    let finish: (() => void) | undefined;
    const save = Effect.effectify(
      (value: Preferences, callback: (error: Error | null, previous?: Preferences) => void) => {
        const commit = () => {
          const previous = saved;
          saved = value;
          callback(null, previous);
        };
        if (finish) commit();
        else finish = commit;
      },
    );
    const store = Memory.Storage.of({
      ...f.storage,
      preferences: {
        load: Effect.sync(() => saved),
        save: (value) => save(value).pipe(Effect.mapError(() => "storage_unavailable" as const)),
      },
    });
    let failWeekly = expected === "rolled_back";
    const runtime = Memory.Runtime.of({
      start: (input) => {
        if (failWeekly && input.preferences?.maintenance === "weekly") {
          failWeekly = false;
          return f.failure("start_failed").start(input);
        }
        return f.runtime.start(input);
      },
    });
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      const changing = yield* Effect.forkChild(service.configure(weekly));
      yield* drain;
      yield* TestClock.adjust("6 seconds");
      assert.strictEqual((yield* Fiber.join(changing)).status, "unavailable");
      finish?.();
      yield* drain;
      assert.deepStrictEqual(saved, weekly);
      assert.deepStrictEqual(f.launches.at(-1)?.preferences, daily);

      assert.strictEqual((yield* service.configure(weekly)).status, expected);
      if (expected === "rolled_back") {
        assert.deepStrictEqual(f.launches.at(-2)?.preferences, weekly);
        assert.deepStrictEqual(saved, daily);
        assert.deepStrictEqual(f.launches.at(-1)?.preferences, daily);
        assert.strictEqual((yield* service.configure(weekly)).status, "applied");
      }
      assert.deepStrictEqual(saved, weekly);
      assert.deepStrictEqual(f.launches.at(-1)?.preferences, weekly);
      const count = f.launches.length;
      assert.strictEqual((yield* service.configure(weekly)).status, "applied");
      assert.strictEqual(f.launches.length, count);
    }).pipe(Effect.provide(f.build(runtime, store)));
  }),
);

it.effect("#795/AC-2 waits for a legacy mode migration before disabling", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    let finish: (() => void) | undefined;
    let enabled = true;
    const migrate = Effect.effectify((callback: (error: Error | null, mode?: boolean) => void) => {
      finish = () => {
        enabled = true;
        callback(null, true);
      };
    });
    const store = Memory.Storage.of({
      ...f.storage,
      load: migrate().pipe(Effect.mapError(() => "storage_unavailable" as const)),
      save: (value) =>
        Effect.sync(() => {
          enabled = value;
        }),
    });
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      yield* TestClock.adjust("5 seconds");
      const disabling = yield* Effect.forkChild(service.setEnabled(false));
      yield* drain;
      finish?.();
      yield* drain;
      assert.strictEqual((yield* Fiber.join(disabling)).state, "disabled");
      assert.isFalse(enabled);
    }).pipe(Effect.provide(f.build(undefined, store)));
  }),
);

it.effect("#1279/AC-4 forwards hook batches only while the instance is live", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* Effect.gen(function* () {
      const service = yield* Memory.OwnedMemory;
      yield* drain;
      const client = Option.getOrThrow(yield* service.getInstance);
      const item = { url: "/hook?event=session-start&ingest_key=k1", body: { session_id: "s1" } };
      assert.deepStrictEqual(yield* client.sendHookBatch([item]), ["stored"]);
      yield* service.restart;
      assert.strictEqual(yield* Effect.flip(client.sendHookBatch([item])), "unavailable");
    }).pipe(Effect.provide(f.build()));
  }),
);
