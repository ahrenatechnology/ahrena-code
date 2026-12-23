/**
 * The machine's heavy run slots (`maxHeavyAgentRuns`). Delegated implementation,
 * test and review runs take one while they execute; past the limit they stay
 * `queued` and start in the order they arrived. The counting is pure;
 * `makeHeavyRunGate` wires it to the orchestrator's queue.
 */
import type { NodeId, OrchestrationV2TaskRole, RunId, ThreadId } from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

export const HEAVY_TASK_ROLES = [
  "implementation",
  "test",
  "review",
] as const satisfies ReadonlyArray<OrchestrationV2TaskRole>;

export const isHeavyTaskRole = (role: OrchestrationV2TaskRole | undefined): boolean =>
  HEAVY_TASK_ROLES.some((heavy) => heavy === role);

export interface HeavyRunRow {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly status: "queued" | "preparing" | "starting" | "running" | "waiting";
  readonly held: boolean;
  /** Its turn waits on a heavy run on this machine, so it gives its slot to it. */
  readonly blockedOnChildren: boolean;
  readonly requestedAt: string;
  readonly createdBy: string | null;
  readonly senderThreadId: string | null;
  /** With `taskId`, the delegated task on this machine that follows the run. */
  readonly parentThreadId: ThreadId | null;
  readonly taskId: NodeId | null;
}

/** A message the user typed in the thread is their own run, outside the slots. */
export const isDelegatedWork = (message: {
  readonly createdBy?: string | null | undefined;
  readonly senderThreadId?: string | null | undefined;
}): boolean => message.createdBy !== "user" || (message.senderThreadId ?? null) !== null;

// Resuming after a child ends continues the run, so it never queues again.
const occupiesSlot = ({ status, blockedOnChildren }: HeavyRunRow) =>
  !blockedOnChildren && (status === "starting" || status === "running" || status === "waiting");

export const planHeavyRuns = (
  rows: ReadonlyArray<HeavyRunRow>,
  limit: number,
): { readonly freeSlots: number; readonly waiting: ReadonlyArray<HeavyRunRow> } => {
  const delegated = rows.filter(isDelegatedWork);
  // A run queued behind its own thread's run waits for that one, not for a slot.
  const busyThreads = new Set(
    rows.filter(({ status }) => status !== "queued").map(({ threadId }) => threadId),
  );
  return {
    freeSlots: Math.max(0, limit - delegated.filter(occupiesSlot).length),
    waiting: delegated
      .filter((row) => row.status === "queued" && !row.held && !busyThreads.has(row.threadId))
      .toSorted((left, right) => left.requestedAt.localeCompare(right.requestedAt)),
  };
};

/** Whether a new run may start now: a slot is free and no run arrived before it. */
export const admitsHeavyRun = (rows: ReadonlyArray<HeavyRunRow>, limit: number): boolean => {
  const { freeSlots, waiting } = planHeavyRuns(rows, limit);
  return freeSlots > 0 && waiting.length === 0;
};

/** Only the tag is logged: an error may carry prompts or provider responses. */
const errorTagOf = (error: unknown): string =>
  Predicate.hasProperty(error, "_tag") ? String(error._tag) : "unknown";

export interface SlotQueuedTask {
  readonly parentThreadId: ThreadId;
  readonly taskId: NodeId;
}

export interface HeavyRunGateOptions<E, EStart, EPublish> {
  readonly rows: Effect.Effect<ReadonlyArray<HeavyRunRow>, E>;
  readonly limit: Effect.Effect<number>;
  /** Tasks left marked as waiting by an earlier process. */
  readonly recordedTasks: Effect.Effect<ReadonlyArray<SlotQueuedTask>, E>;
  /** Runs `effect` as the only writer of the thread. */
  readonly withThreadLock: <A, E2>(
    threadId: ThreadId,
    effect: Effect.Effect<A, E2>,
  ) => Effect.Effect<A, E2>;
  /** Starts the thread's next queued run, if nothing but the gate kept it waiting. */
  readonly start: (threadId: ThreadId) => Effect.Effect<void, EStart>;
  /** Records the task's place in the slot queue, or that it no longer waits. */
  readonly publishPosition: (
    task: SlotQueuedTask,
    position: number | undefined,
  ) => Effect.Effect<void, EPublish>;
}

export interface HeavyRunGate<E> {
  /** Starts what the free slots now allow. Signals arriving before a sweep begins share it. */
  readonly signal: Effect.Effect<void>;
  /** Lets signals start runs; until then recovery may still be rewriting them. */
  readonly open: Effect.Effect<void>;
  /**
   * Keeps other runs from counting the slots until the returned effect, or the
   * end of the scope, releases.
   */
  readonly holdSlots: Effect.Effect<Effect.Effect<void>, never, Scope.Scope>;
  /** Whether a run about to be recorded has to wait; call while holding the slots. */
  readonly mustWait: Effect.Effect<boolean, E>;
}

export const makeHeavyRunGate = Effect.fn("HeavyRunGate.make")(function* <E, EStart, EPublish>(
  options: HeavyRunGateOptions<E, EStart, EPublish>,
): Effect.fn.Return<HeavyRunGate<E>, never, Scope.Scope> {
  // Held from counting the free slots until the run that takes one is committed.
  const slots = yield* Semaphore.make(1);
  const sweeps = yield* KeyedLock.makeRunner<"sweep">();
  const marked = new Map<NodeId, SlotQueuedTask>();
  let recordedTasksRead = false;
  let sweepPending = false;
  let opened = false;

  const startWaiting = (threadId: ThreadId) =>
    options.withThreadLock(
      threadId,
      slots.withPermits(1)(
        Effect.gen(function* () {
          const plan = planHeavyRuns(yield* options.rows, yield* options.limit);
          if (plan.freeSlots === 0) return;
          if (plan.waiting.some((row) => row.threadId === threadId)) yield* options.start(threadId);
        }),
      ),
    );

  const publishPositions = Effect.gen(function* () {
    if (!recordedTasksRead) {
      for (const task of yield* options.recordedTasks) marked.set(task.taskId, task);
      recordedTasksRead = true;
    }
    const { waiting } = planHeavyRuns(yield* options.rows, yield* options.limit);
    const positions = new Map<NodeId, number>();
    for (const [index, row] of waiting.entries()) {
      if (row.taskId === null || row.parentThreadId === null) continue;
      marked.set(row.taskId, { parentThreadId: row.parentThreadId, taskId: row.taskId });
      positions.set(row.taskId, index + 1);
    }
    for (const task of marked.values()) {
      const position = positions.get(task.taskId);
      yield* options.publishPosition(task, position);
      if (position === undefined) marked.delete(task.taskId);
    }
  });

  // The next signal sweeps again, so a failure costs nothing but the wait.
  const reportFailure =
    (operation: "start" | "sweep", threadId?: ThreadId) =>
    <E2>(cause: Cause.Cause<E2>) =>
      Effect.logWarning("Failed to start the runs waiting for a heavy run slot", {
        operation,
        threadId,
        errorTag: errorTagOf(Cause.squash(cause)),
      });

  const sweep = Effect.gen(function* () {
    const { waiting } = planHeavyRuns(yield* options.rows, yield* options.limit);
    for (const { threadId } of waiting) {
      yield* startWaiting(threadId).pipe(Effect.catchCause(reportFailure("start", threadId)));
    }
    yield* publishPositions;
  }).pipe(Effect.catchCause(reportFailure("sweep")));

  const signal = Effect.suspend(() => {
    if (!opened || sweepPending) return Effect.void;
    sweepPending = true;
    return sweeps.run(
      "sweep",
      Effect.suspend(() => {
        sweepPending = false;
        return sweep;
      }),
    );
  });

  const holdSlots: Effect.Effect<Effect.Effect<void>, never, Scope.Scope> = Effect.gen(
    function* () {
      const released = yield* Ref.make(false);
      const release = Ref.getAndSet(released, true).pipe(
        Effect.flatMap((done) => (done ? Effect.void : slots.release(1))),
        Effect.asVoid,
      );
      yield* Effect.acquireRelease(slots.take(1), () => release, { interruptible: true });
      return release;
    },
  );

  const mustWait = Effect.gen(function* () {
    return !admitsHeavyRun(yield* options.rows, yield* options.limit);
  });

  const open = Effect.suspend(() => {
    opened = true;
    return signal;
  });

  return { signal, open, holdSlots, mustWait };
});
