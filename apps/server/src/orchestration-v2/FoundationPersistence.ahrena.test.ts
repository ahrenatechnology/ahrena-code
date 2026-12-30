import type * as NodeWorkerThreads from "node:worker_threads";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";
import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  class RecordedWorker extends actual.Worker {
    readonly #readOnly: boolean;
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      this.#readOnly = args[1]?.workerData?.readOnly === true;
    }
    override postMessage(...args: Parameters<NodeWorkerThreads.Worker["postMessage"]>) {
      const [message] = args;
      if (typeof message === "object" && message !== null && typeof message.sql === "string") {
        workerStatements.push({ readOnly: this.#readOnly, sql: message.sql });
      }
      return super.postMessage(...args);
    }
  }
  return { ...actual, Worker: RecordedWorker };
});

const workerStatements = vi.hoisted(
  (): Array<{ readonly readOnly: boolean; readonly sql: string }> => [],
);

const layerDatabase = SqlitePersistence.layerMemory;

const layerEventStoreProvided = EventStore.layer.pipe(Layer.provideMerge(layerDatabase));

const layerProjectionStoreProvided = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(layerDatabase),
);

const layerStoresProvided = Layer.mergeAll(
  layerDatabase,
  layerEventStoreProvided,
  layerProjectionStoreProvided,
);

const layerEventSinkProvided = EventSink.layer.pipe(Layer.provide(layerStoresProvided));

const layerEffectOutboxProvided = EffectOutbox.layer.pipe(Layer.provide(layerDatabase));

const layerCommandReceiptStoreProvided = CommandReceiptStore.layer.pipe(
  Layer.provide(layerDatabase),
);

const layerProjectionMaintenanceProvided = ProjectionMaintenance.layer.pipe(
  Layer.provide(layerDatabase),
  Layer.provide(ProviderAdapterRegistry.layerFromAdapters([])),
);

const layerProjectionReplayProvided = ProjectionReplay.layer.pipe(
  Layer.provide(layerStoresProvided),
);

const layerTest = Layer.mergeAll(
  layerStoresProvided,
  layerEventSinkProvided,
  layerEffectOutboxProvided,
  layerCommandReceiptStoreProvided,
  IdAllocator.layer,
  layerProjectionMaintenanceProvided,
  layerProjectionReplayProvided,
).pipe(Layer.provideMerge(NodeCrypto.layer));

const providerInstanceId = ProviderInstanceId.make("codex");

const providerDriver = ProviderDriverKind.make("codex");

const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;

function makeThread(threadId: ThreadId, now: DateTime.Utc): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: ProjectId.make(`project:${threadId}`),
    title: `Thread ${threadId}`,
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function threadCreatedEvent(input: {
  readonly id: string;
  readonly thread: OrchestrationV2AppThread;
  readonly now: DateTime.Utc;
}): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(input.id),
    type: "thread.created",
    threadId: input.thread.id,
    providerInstanceId,
    occurredAt: input.now,
    payload: input.thread,
  };
}

it.layer(layerTest)("orchestration V2 foundation persistence: Ahrena context breakdown", (it) => {
  // The breakdown rides on a provider turn's token usage; the adapter attaches it at turn end only.
  const contextWindowFixture = Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const maintenance = yield* ProjectionReplay.ProjectionReplay;
    const now = yield* DateTime.now;
    return { eventSink, projectionStore, maintenance, now };
  });
  const contextWindowBreakdown = {
    coverage: "full",
    categories: [
      { id: "system_prompt", kind: "used", tokens: 3_000 },
      { id: "messages", kind: "used", tokens: 9_000 },
      { id: "free_space", kind: "free", tokens: 188_000 },
    ],
  } as const;
  const contextWindowEvents = (key: string, now: DateTime.Utc) => {
    const threadId = ThreadId.make(`thread:context-window:${key}`);
    const providerThreadId = ProviderThreadId.make(`provider-thread:context-window:${key}`);
    const nodeId = NodeId.make(`node:context-window:${key}`);
    const runId = RunId.make(`run:context-window:${key}`);
    const providerTurn = {
      id: ProviderTurnId.make(`provider-turn:context-window:${key}`),
      providerThreadId,
      nodeId,
      runAttemptId: null,
      nativeTurnRef: null,
      ordinal: 1,
      status: "running" as const,
      startedAt: now,
      completedAt: null,
    };
    const created = threadCreatedEvent({
      id: `event:context-window:${key}:thread`,
      thread: makeThread(threadId, now),
      now,
    });
    const usage = (
      id: string,
      tokenUsage: OrchestrationV2ProviderTurnTokenUsage | undefined,
      status: "running" | "completed" = "running",
    ): OrchestrationV2DomainEvent => ({
      id: EventId.make(`event:context-window:${key}:${id}`),
      type: "provider-turn.updated",
      threadId,
      nodeId,
      driver: providerDriver,
      occurredAt: now,
      payload: {
        ...providerTurn,
        status,
        completedAt: status === "completed" ? now : null,
        ...(tokenUsage === undefined ? {} : { tokenUsage }),
      },
    });
    const compaction = (completedAt: string): OrchestrationV2DomainEvent => ({
      id: EventId.make(`event:context-window:${key}:compaction`),
      type: "turn-item.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make(`item:context-window:${key}:compaction`),
        threadId,
        runId,
        nodeId: null,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        type: "compaction",
        driver: providerDriver,
        status: "completed",
        title: "Context compacted",
        beforeTokenCount: 150_000,
        afterTokenCount: 20_000,
        startedAt: DateTime.makeUnsafe(completedAt),
        completedAt: DateTime.makeUnsafe(completedAt),
        updatedAt: DateTime.makeUnsafe(completedAt),
      },
    });
    return { threadId, providerThreadId, created, usage, compaction };
  };
  const latestContextWindow = (projection: OrchestrationV2ThreadProjection) =>
    deriveLatestContextWindowSnapshot(
      projection.turnItems.map((item) => ({ item })),
      latestProviderTurnTokenUsage(projection.providerTurns),
    );

  it.effect(
    "#292/AC-1 reads a provider turn's breakdown back intact from the projection after a replay",
    () =>
      Effect.gen(function* () {
        const { eventSink, projectionStore, maintenance, now } = yield* contextWindowFixture;
        const events = contextWindowEvents("round-trip", now);
        const turnEnd = {
          usedTokens: 12_000,
          maxTokens: 200_000,
          autoCompactThreshold: 160_000,
          contextBreakdown: contextWindowBreakdown,
          updatedAt: "2026-12-15T12:00:05.000Z",
        } satisfies OrchestrationV2ProviderTurnTokenUsage;
        yield* eventSink.write({
          events: [
            events.created,
            events.usage("turn-end", turnEnd),
            events.usage("completed", undefined, "completed"),
          ],
        });

        const read = yield* projectionStore.getThreadProjection(events.threadId);
        assert.deepEqual(read.providerTurns[0]?.tokenUsage, turnEnd);
        assert.deepEqual(latestContextWindow(read)?.contextBreakdown, contextWindowBreakdown);

        assert.isTrue((yield* maintenance.rebuild).valid);
        const replayed = yield* projectionStore.getThreadProjection(events.threadId);
        assert.deepEqual(replayed.providerTurns[0]?.tokenUsage, turnEnd);
        assert.deepEqual(latestContextWindow(replayed)?.contextBreakdown, contextWindowBreakdown);
      }),
  );

  it.effect(
    "#292/AC-1 keeps the turn's breakdown against a late usage update and grafts it onto no newer totals",
    () =>
      Effect.gen(function* () {
        const { eventSink, projectionStore, maintenance, now } = yield* contextWindowFixture;
        const events = contextWindowEvents("wrong-order", now);
        const summary = {
          usedTokens: 12_000,
          maxTokens: 200_000,
          contextBreakdown: contextWindowBreakdown,
          updatedAt: "2026-12-15T12:00:05.000Z",
        } satisfies OrchestrationV2ProviderTurnTokenUsage;
        const lateStreamed = {
          usedTokens: 11_000,
          maxTokens: 200_000,
          updatedAt: "2026-12-15T12:00:04.000Z",
        } satisfies OrchestrationV2ProviderTurnTokenUsage;
        const nextTurnRunning = {
          usedTokens: 15_000,
          maxTokens: 200_000,
          updatedAt: "2026-12-15T12:01:00.000Z",
        } satisfies OrchestrationV2ProviderTurnTokenUsage;

        yield* eventSink.write({
          events: [events.created, events.usage("summary", summary)],
        });
        yield* eventSink.write({ events: [events.usage("late-streamed", lateStreamed)] });
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(events.threadId)).providerTurns[0]
            ?.tokenUsage,
          summary,
        );

        yield* eventSink.write({ events: [events.usage("running-again", nextTurnRunning)] });
        const newer = yield* projectionStore.getThreadProjection(events.threadId);
        assert.deepEqual(newer.providerTurns[0]?.tokenUsage, nextTurnRunning);
        assert.isNull(latestContextWindow(newer)?.contextBreakdown);

        assert.isTrue((yield* maintenance.rebuild).valid);
        const replayed = yield* projectionStore.getThreadProjection(events.threadId);
        assert.deepEqual(replayed.providerTurns[0]?.tokenUsage, nextTurnRunning);
      }),
  );

  it.effect(
    "#292/AC-2 leaves no breakdown from before a compaction on the latest context window",
    () =>
      Effect.gen(function* () {
        const { eventSink, projectionStore, maintenance, now } = yield* contextWindowFixture;
        const events = contextWindowEvents("compaction", now);
        const beforeCompaction = {
          usedTokens: 150_000,
          maxTokens: 200_000,
          contextBreakdown: contextWindowBreakdown,
          updatedAt: "2026-12-15T12:00:05.000Z",
        } satisfies OrchestrationV2ProviderTurnTokenUsage;
        const afterCompaction = {
          usedTokens: 21_000,
          maxTokens: 200_000,
          updatedAt: "2026-12-15T12:02:00.000Z",
        } satisfies OrchestrationV2ProviderTurnTokenUsage;
        const assertLatest = (
          projection: OrchestrationV2ThreadProjection,
          expected: { readonly usedTokens: number; readonly updatedAt: string },
        ) => {
          const latest = latestContextWindow(projection);
          assert.equal(latest?.usedTokens, expected.usedTokens);
          assert.equal(latest?.updatedAt, expected.updatedAt);
          assert.isNull(latest?.contextBreakdown);
        };

        yield* eventSink.write({
          events: [
            events.created,
            events.usage("before", beforeCompaction),
            events.compaction("2026-12-15T12:01:00.000Z"),
          ],
        });
        const compacted = yield* projectionStore.getThreadProjection(events.threadId);
        assert.deepEqual(compacted.providerTurns[0]?.tokenUsage, beforeCompaction);
        assertLatest(compacted, { usedTokens: 20_000, updatedAt: "2026-12-15T12:01:00.000Z" });

        yield* eventSink.write({ events: [events.usage("after", afterCompaction)] });
        assertLatest(yield* projectionStore.getThreadProjection(events.threadId), afterCompaction);

        assert.isTrue((yield* maintenance.rebuild).valid);
        assertLatest(yield* projectionStore.getThreadProjection(events.threadId), afterCompaction);
      }),
  );
});
