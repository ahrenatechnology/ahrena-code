import { assert, describe, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts";

import {
  admitsHeavyRun,
  type HeavyRunRow,
  isDelegatedWork,
  planHeavyRuns,
} from "./HeavyRunGate.ts";

const row = (name: string, status: HeavyRunRow["status"], extra: Partial<HeavyRunRow> = {}) =>
  ({
    threadId: ThreadId.make(`thread:${name}`),
    runId: RunId.make(`run:${name}`),
    status,
    held: false,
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
  it("frees a slot for each run short of the limit", () => {
    const rows = [row("a", "starting"), row("b", "running"), row("c", "waiting")];

    assert.strictEqual(planHeavyRuns(rows, 5).freeSlots, 2);
    assert.strictEqual(planHeavyRuns(rows, 3).freeSlots, 0);
    assert.strictEqual(planHeavyRuns(rows, 1).freeSlots, 0);
  });

  it("orders waiting runs by arrival", () => {
    const rows = [
      row("late", "queued", { requestedAt: "2026-01-01T00:00:02.000Z" }),
      row("early", "queued", { requestedAt: "2026-01-01T00:00:01.000Z" }),
    ];

    assert.deepEqual(waitingNames(rows, 1), ["early", "late"]);
  });

  it("leaves a held run out of the queue", () => {
    const rows = [row("stopped", "queued", { held: true }), row("next", "queued")];

    assert.deepEqual(waitingNames(rows, 1), ["next"]);
  });

  it("leaves a follow-up queued behind its own thread's run out of the queue", () => {
    const rows = [
      row("a", "running"),
      row("a", "queued", { runId: RunId.make("run:a:2") }),
      row("b", "preparing"),
      row("b", "queued", { runId: RunId.make("run:b:2") }),
    ];

    assert.deepEqual(waitingNames(rows, 4), []);
    assert.strictEqual(planHeavyRuns(rows, 4).freeSlots, 3);
  });

  it("counts neither a run the user sent nor one still preparing", () => {
    const rows = [
      row("typed", "running", { createdBy: "user" }),
      row("setup", "preparing"),
      row("handed", "running", { createdBy: "user", senderThreadId: "thread:parent" }),
    ];

    assert.strictEqual(planHeavyRuns(rows, 2).freeSlots, 1);
  });

  it("makes a new run wait at the limit, or behind one already waiting", () => {
    assert.isTrue(admitsHeavyRun([row("a", "running")], 2));
    assert.isFalse(admitsHeavyRun([row("a", "running"), row("b", "running")], 2));
    assert.isFalse(admitsHeavyRun([row("a", "queued")], 2));
  });

  it("treats a message the user typed as theirs and any other as delegated work", () => {
    assert.isFalse(isDelegatedWork({ createdBy: "user", senderThreadId: null }));
    assert.isTrue(isDelegatedWork({ createdBy: "agent", senderThreadId: null }));
    assert.isTrue(isDelegatedWork({ createdBy: "user", senderThreadId: "thread:parent" }));
  });
});
