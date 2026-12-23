import { assert, describe, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  admitsHeavyRun,
  type HeavyRunRow,
  isDelegatedWork,
  makeHeavyRunGate,
  planHeavyRuns,
} from "./HeavyRunGate.ts";

const row = (name: string, status: HeavyRunRow["status"], extra: Partial<HeavyRunRow> = {}) =>
  ({
    threadId: ThreadId.make(`thread:${name}`),
    runId: RunId.make(`run:${name}`),
    status,
    held: false,
    blockedOnChildren: false,
    requestedAt: "2026-01-01T00:00:00.000Z",
    createdBy: "agent",
    senderThreadId: null,
    parentThreadId: null,
    taskId: null,
    ...extra,
  }) satisfies HeavyRunRow;

const waitingNames = (rows: ReadonlyArray<HeavyRunRow>, limit: number) =>
  planHeavyRuns(rows, limit).waiting.map(({ threadId }) => threadId.replace("thread:", ""));

describe("HeavyRunGate", () => {
  it("#610/AC-1 frees a slot for each run short of the limit", () => {
    const rows = [row("a", "starting"), row("b", "running"), row("c", "waiting")];

    assert.strictEqual(planHeavyRuns(rows, 5).freeSlots, 2);
    assert.strictEqual(planHeavyRuns(rows, 3).freeSlots, 0);
    assert.strictEqual(planHeavyRuns(rows, 1).freeSlots, 0);
  });

  it("#610/AC-1 orders waiting runs by arrival", () => {
    const rows = [
      row("late", "queued", { requestedAt: "2026-01-01T00:00:02.000Z" }),
      row("early", "queued", { requestedAt: "2026-01-01T00:00:01.000Z" }),
    ];

    assert.deepEqual(waitingNames(rows, 1), ["early", "late"]);
  });

  it("#610/AC-5 leaves a held run out of the queue", () => {
    const rows = [row("stopped", "queued", { held: true }), row("next", "queued")];

    assert.deepEqual(waitingNames(rows, 1), ["next"]);
  });

  it("#610/AC-1 leaves a follow-up queued behind its own thread's run out of the queue", () => {
    const rows = [
      row("a", "running"),
      row("a", "queued", { runId: RunId.make("run:a:2") }),
      row("b", "preparing"),
      row("b", "queued", { runId: RunId.make("run:b:2") }),
    ];

    assert.deepEqual(waitingNames(rows, 4), []);
    assert.strictEqual(planHeavyRuns(rows, 4).freeSlots, 3);
  });

  it("#610/AC-2 counts neither a run the user sent nor one still preparing", () => {
    const rows = [
      row("typed", "running", { createdBy: "user" }),
      row("setup", "preparing"),
      row("handed", "running", { createdBy: "user", senderThreadId: "thread:parent" }),
    ];

    assert.strictEqual(planHeavyRuns(rows, 2).freeSlots, 1);
  });

  it("#610/AC-1 makes a new run wait at the limit, or behind one already waiting", () => {
    assert.isTrue(admitsHeavyRun([row("a", "running")], 2));
    assert.isFalse(admitsHeavyRun([row("a", "running"), row("b", "running")], 2));
    assert.isFalse(admitsHeavyRun([row("a", "queued")], 2));
  });

  it("#610/AC-2 treats a message the user typed as theirs and any other as delegated work", () => {
    assert.isFalse(isDelegatedWork({ createdBy: "user", senderThreadId: null }));
    assert.isTrue(isDelegatedWork({ createdBy: "agent", senderThreadId: null }));
    assert.isTrue(isDelegatedWork({ createdBy: "user", senderThreadId: "thread:parent" }));
  });

  it.effect("#610/AC-1 starts nothing until startup recovery opens it", () =>
    Effect.gen(function* () {
      const started: Array<ThreadId> = [];
      const gate = yield* makeHeavyRunGate({
        rows: Effect.succeed([row("a", "queued")]),
        limit: Effect.succeed(1),
        recordedTasks: Effect.succeed([]),
        withThreadLock: (_threadId, effect) => effect,
        start: (threadId) => Effect.sync(() => void started.push(threadId)),
        publishPosition: () => Effect.void,
      });

      yield* gate.signal;
      yield* TestClock.adjust("1 millis");
      assert.deepEqual(started, []);

      yield* gate.open;
      yield* TestClock.adjust("1 millis");
      assert.deepEqual(started, [ThreadId.make("thread:a")]);
    }),
  );
});
