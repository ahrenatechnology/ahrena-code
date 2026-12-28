import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  EnvironmentId,
  ProjectId,
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as ServerSettings from "../serverSettings.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderCommitBatch from "./ProviderCommitBatch.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";

it.effect.each<{
  readonly name: string;
  // Streamed snapshots of one reply, then what ends the turn.
  readonly streamed: ReadonlyArray<string>;
  readonly final: string;
  readonly lateDelta?: string;
}>([
  {
    name: "many tiny deltas",
    streamed: Array.from({ length: 400 }, (_, index) => "word ".repeat(index + 1)),
    final: `${"word ".repeat(400)}done.`,
  },
])(
  "keeps held text out of the shared commit and stores the same events for $name",
  ({ name, streamed, final, lateDelta }) =>
    Effect.gen(function* () {
      const key = `held-text-${name.replaceAll(" ", "-")}`;
      const ids = backgroundScenarioIds(key);
      const stored = yield* Ref.make<ReadonlyArray<string>>([]);
      const sharedCommits = yield* Ref.make(0);
      const reply = (text: string, streaming: boolean) =>
        [
          {
            type: "node.updated",
            driver,
            node: {
              ...makeRunOwnedSubagentNodeFixture({ ids, status: "running" }),
              id: NodeId.make(`${ids.rootNodeId}:reply`),
              kind: "assistant_message",
              status: streaming ? "running" : "completed",
            },
          },
          streamedMessageEvent({
            id: `message:${key}`,
            threadId: ids.threadId,
            runId: ids.runId,
            role: "assistant",
            text,
            streaming,
          }),
          {
            type: "turn_item.updated",
            driver,
            turnItem: {
              ...makeLinkedChildTurnItemFixture({ ids, driver, type: "assistant_message" }),
              id: ids.itemId,
              threadId: ids.threadId,
              runId: ids.runId,
              nodeId: ids.rootNodeId,
              providerTurnId: ids.rootProviderTurnId,
              text,
              streaming,
              status: streaming ? "running" : "completed",
            },
          },
        ] as ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>;
      const observed = yield* runBackgroundItemScenario(
        key,
        () => [
          ...streamed.flatMap((text) => reply(text, true)),
          ...reply(final, false),
          rootTerminalEvent(ids, "completed"),
          ...(lateDelta === undefined ? [] : reply(lateDelta, true)),
        ],
        {
          batched: true,
          onSharedCommit: Ref.update(sharedCommits, (count) => count + 1),
          onIngest: (event, write) =>
            Effect.gen(function* () {
              const label =
                event.type === "message.updated"
                  ? `message:${event.message.streaming ? "streaming" : "final"}`
                  : event.type === "turn_item.updated" &&
                      event.turnItem.type === "assistant_message"
                    ? `turn_item:${event.turnItem.streaming ? "streaming" : "final"}`
                    : undefined;
              if (label === undefined) return;
              // Everything stored for a live turn still commits through the shared transaction.
              const where = write.inSharedCommit ? "" : " outside the shared commit";
              const text =
                event.type === "message.updated" && event.message.text !== final
                  ? " with stale text"
                  : "";
              yield* Ref.update(stored, (current) => [...current, `${label}${where}${text}`]);
            }),
        },
      );
      assert.deepEqual(yield* Ref.get(stored), ["message:final", "turn_item:final"]);
      assert.isAtMost(yield* Ref.get(sharedCommits), 4);
      assert.include(observed, "root-finalized");
    }),
);

const mockEventSink = (implementation: Partial<EventSink.EventSinkV2["Service"]>) =>
  Layer.mock(EventSink.EventSinkV2)({
    consumeProviderEvents: (source, process, after) =>
      source.pipe(
        Stream.mapEffect((event) => process(event).pipe(Effect.andThen(after))),
        Stream.takeUntil(Boolean),
        Stream.runDrain,
      ),
    ...implementation,
  });

const driver = ProviderDriverKind.make("codex");

const rootAppThread = (id: ThreadId) =>
  ({
    id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  }) as OrchestrationV2AppThread;

const layerTurnItemPositionsTest = Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({
  allocate: () => Effect.succeed(1),
});

function captureRootRunTermination(input: {
  readonly baseline?: Effect.Effect<void>;
  readonly key: string;
  readonly projectId?: OrchestrationV2AppThread["projectId"];
  readonly providerRecovery?: OrchestrationV2Run["providerRecovery"];
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly shouldFinalizeRun: () => Effect.Effect<boolean, ProjectionStore.ProjectionStoreV2Error>;
  readonly rejectTerminalWrite?: boolean;
  readonly hasUnpairedRunInterruptRequest?: () => Effect.Effect<boolean, never>;
  readonly hasWorkspaceMoved?: () => Effect.Effect<boolean, never>;
  readonly loadRunInterruptReason?: () => Effect.Effect<string | undefined, never>;
  readonly loadDroppedInlineHandoffs?: RunExecutionService.RunExecutionServiceV2StartRootRunInput["loadDroppedInlineHandoffs"];
  readonly hasPendingBackgroundWorkForThread?: ProviderAdapter.ProviderAdapterSessionRuntime["hasPendingBackgroundWorkForThread"];
  readonly seedOpenSubagent?: boolean;
  readonly events?: (
    ids: BackgroundScenarioIds,
  ) => Stream.Stream<ProviderAdapter.ProviderAdapterEvent, ProviderAdapter.ProviderAdapterError>;
  readonly startTurn?: ProviderAdapter.ProviderAdapterSessionRuntime["startTurn"];
  readonly interruptTurn?: ProviderAdapter.ProviderAdapterSessionRuntime["interruptTurn"];
  readonly messageText?: string;
  readonly cancelsRefusedCompaction?: boolean;
  readonly initialProviderTurnId?: ProviderTurnId | null;
  readonly onStartFailure?: (
    error: RunExecutionService.RunExecutionServiceV2Error,
  ) => Effect.Effect<void>;
  readonly refreshAfterTurn?: Effect.Effect<void>;
  readonly onSubscriptionClose?: Effect.Effect<void>;
  readonly shouldStartProviderTurn?: RunExecutionService.RunExecutionServiceV2StartRootRunInput["shouldStartProviderTurn"];
  readonly appContext?: ReturnType<McpAppModelContext.McpAppModelContext["Service"]["forThread"]>;
  readonly ingestNormalized?: ProviderEventIngestor.ProviderEventIngestorV2["Service"]["ingestNormalized"];
  readonly beforeTerminalWrite?: (
    request: Parameters<EventSink.EventSinkV2["Service"]["writeIfRunCurrent"]>[0],
  ) => Effect.Effect<boolean, EventSink.EventSinkV2Error>;
  readonly afterStart?: (
    closed: Deferred.Deferred<void>,
  ) => Effect.Effect<void, never, PreviewAgentActivity.PreviewAgentActivity>;
  /** Changes the stored rows after the provider reported them, as a concurrent Stop does. */
  readonly settleStored?: (
    work: RunExecutionService.UnsettledWork,
  ) => RunExecutionService.UnsettledWork;
}) {
  return Effect.gen(function* () {
    const ids = backgroundScenarioIds(input.key);
    // The rows the provider's events stored, which the run reads back when its runtime is lost.
    const stored = {
      subagents: new Map<string, OrchestrationV2Subagent>(),
      nodes: new Map<string, OrchestrationV2ExecutionNode>(),
      turnItems: new Map<string, OrchestrationV2TurnItem>(),
    };
    const store = (event: ProviderAdapter.ProviderAdapterEvent) =>
      Effect.sync(() => {
        if (event.type === "subagent.updated")
          stored.subagents.set(event.subagent.id, event.subagent);
        if (event.type === "node.updated") stored.nodes.set(event.node.id, event.node);
        if (event.type === "turn_item.updated")
          stored.turnItems.set(event.turnItem.id, event.turnItem);
      });
    const loadUnsettledWork = (threadId: ThreadId) =>
      Effect.sync(() => {
        const work = {
          subagents: [...stored.subagents.values()].filter((row) => row.threadId === threadId),
          nodes: [...stored.nodes.values()].filter((row) => row.threadId === threadId),
          turnItems: [...stored.turnItems.values()].filter((row) => row.threadId === threadId),
        };
        return input.settleStored?.(work) ?? work;
      });
    const providerInstanceId = ProviderInstanceId.make("codex");
    const runningSubagent = makeRunOwnedSubagentFixture({
      ids,
      providerInstanceId,
      childThreadId: ids.childThreadId,
      driver,
      status: "running",
    });
    const writtenItems = yield* Ref.make<ReadonlyArray<OrchestrationV2TurnItem>>([]);
    const finalEvents = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
    const observed = yield* Ref.make<ReadonlyArray<string>>([]);
    const submittedEffects = yield* Ref.make<ReadonlyArray<PendingOrchestrationEffectV2>>([]);
    const committedEffects = yield* Ref.make<ReadonlyArray<PendingOrchestrationEffectV2>>([]);
    const ingestionDone = yield* Deferred.make<void>();
    const captureTurnItem = (payload: OrchestrationV2TurnItem) =>
      Ref.update(writtenItems, (current) => [...current, payload]);
    const captureFinalEvents = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
      Effect.gen(function* () {
        yield* Ref.update(finalEvents, (current) => [...current, ...events]);
        for (const event of events) {
          if (event.type === "turn-item.updated") {
            yield* captureTurnItem(event.payload);
          }
          if (event.type === "run.updated") {
            yield* Ref.update(observed, (current) => [...current, `run:${event.payload.status}`]);
          }
        }
      });
    const layerTest = RunExecutionService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          DelegateLaunches.layer.pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
          Layer.mock(McpAppModelContext.McpAppModelContext)({
            forThread: () => input.appContext ?? Effect.succeed([]),
          }),
          Layer.mock(CheckpointService.CheckpointServiceV2)({ captureBaseline: () => Effect.void }),
          layerTurnItemPositionsTest,
          mockEventSink({
            write: (payload) =>
              Effect.gen(function* () {
                for (const event of payload.events) {
                  if (event.type === "turn-item.updated") {
                    yield* captureTurnItem(event.payload);
                  }
                }
                return [];
              }),
            writeWithEffects: (payload) =>
              Effect.gen(function* () {
                yield* Ref.update(submittedEffects, (current) => [...current, ...payload.effects]);
                yield* Ref.update(committedEffects, (current) => [...current, ...payload.effects]);
                yield* captureFinalEvents(payload.events);
                return [];
              }),
            writeIfRunCurrent: (payload) =>
              Effect.gen(function* () {
                const effects = payload.effects ?? [];
                yield* Ref.update(submittedEffects, (current) => [...current, ...effects]);
                if (
                  input.rejectTerminalWrite === true ||
                  (input.beforeTerminalWrite !== undefined &&
                    !(yield* input.beforeTerminalWrite(payload)))
                ) {
                  return { committed: false, storedEvents: [] };
                }
                yield* Ref.update(committedEffects, (current) => [...current, ...effects]);
                yield* captureFinalEvents(payload.events);
                return { committed: true, storedEvents: [] };
              }),
            // Committed only against the row that was read, as the real conditional writes are.
            writeIfSubagentUnchanged: (payload) =>
              stored.subagents.get(payload.expected.id) === payload.expected
                ? captureFinalEvents(payload.events).pipe(
                    Effect.as({ committed: true, storedEvents: [] }),
                  )
                : Effect.succeed({ committed: false, storedEvents: [] }),
            writeIfTurnItemUnchanged: (payload) =>
              stored.turnItems.get(payload.expected.id) === payload.expected
                ? captureFinalEvents(payload.events).pipe(
                    Effect.as({ committed: true, storedEvents: [] }),
                  )
                : Effect.succeed({ committed: false, storedEvents: [] }),
          }),
          IdAllocator.layer,
          ThreadViewers.layer,
          ThreadCommandExecutor.layer,
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ingestNormalized: (request) =>
              store(request.event).pipe(
                Effect.andThen(input.ingestNormalized?.(request) ?? Effect.succeed([])),
              ),
          }),
          ServerSettings.layerTest(input.settings),
          Layer.succeed(RunFinalizationService.RunFinalizationObserver, {
            refresh: () => Effect.void,
            refreshRepositories: () => Effect.void,
            refreshAfterTurn: () =>
              Ref.update(observed, (current) => [...current, "pull-requests-refreshed"]).pipe(
                Effect.andThen(input.refreshAfterTurn ?? Effect.void),
              ),
          }),
        ),
      ),
      Layer.provideMerge(PreviewAgentActivity.layer),
      Layer.provide(Layer.mergeAll(NodeCrypto.layer, NodeServices.layer)),
    );

    const previewActivityEnded = yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      const start = runExecution.startRootRun({
        commandId: CommandId.make(`command:${input.key}`),
        appThread: {
          ...rootAppThread(ids.threadId),
          ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
        },
        providerSessionId: ProviderSessionId.make(`session:${input.key}`),
        session: {
          driver,
          providerSession: {
            capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          },
          events: Stream.empty,
          subscribeEvents: () =>
            Effect.succeed({
              events:
                input.events?.(ids) ??
                Stream.fromIterable([
                  ...(input.seedOpenSubagent
                    ? [
                        { type: "subagent.updated", driver, subagent: runningSubagent } as const,
                        {
                          type: "node.updated",
                          driver,
                          node: makeRunOwnedSubagentNodeFixture({ ids, status: "running" }),
                        } as const,
                        {
                          type: "turn_item.updated",
                          driver,
                          turnItem: makeRunOwnedSubagentTurnItemFixture({
                            ids,
                            providerInstanceId,
                            childThreadId: ids.childThreadId,
                            driver,
                            status: "running",
                          }),
                        } as const,
                      ]
                    : []),
                  rootTerminalEvent(ids, "interrupted"),
                ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>),
              close: Deferred.succeed(ingestionDone, undefined).pipe(
                Effect.andThen(input.onSubscriptionClose ?? Effect.void),
              ),
            }),
          startTurn: input.startTurn ?? (() => Effect.void),
          compactThread: input.startTurn,
          interruptTurn: input.interruptTurn ?? (() => Effect.void),
          hasPendingBackgroundWorkForThread: input.hasPendingBackgroundWorkForThread,
        } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
        run: {
          id: ids.runId,
          threadId: ids.threadId,
          ordinal: 1,
          providerInstanceId,
          ...(input.providerRecovery === undefined
            ? {}
            : { providerRecovery: input.providerRecovery }),
        } as OrchestrationV2Run,
        rootNode: {
          id: ids.rootNodeId,
          providerTurnId: ids.rootProviderTurnId,
        } as OrchestrationV2ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make(`checkpoint-scope:${input.key}`),
        } as OrchestrationV2CheckpointScope,
        providerThread: {
          id: ids.providerThreadId,
          driver,
        } as OrchestrationV2ProviderThread,
        attempt: {
          id: ids.attemptId,
          providerTurnId:
            input.initialProviderTurnId === undefined
              ? ids.rootProviderTurnId
              : input.initialProviderTurnId,
        } as OrchestrationV2RunAttempt,
        attemptId: ids.attemptId,
        providerTurnOrdinal: 1,
        ...(input.cancelsRefusedCompaction === undefined
          ? {}
          : { cancelsRefusedCompaction: input.cancelsRefusedCompaction }),
        ...(input.baseline === undefined ? {} : { baseline: input.baseline }),
        shouldFinalizeRun: input.shouldFinalizeRun,
        loadUnsettledWork,
        ...(input.loadRunInterruptReason === undefined
          ? {}
          : { loadRunInterruptReason: input.loadRunInterruptReason }),
        ...(input.shouldStartProviderTurn === undefined
          ? {}
          : { shouldStartProviderTurn: input.shouldStartProviderTurn }),
        ...(input.hasUnpairedRunInterruptRequest === undefined
          ? {}
          : {
              hasUnpairedRunInterruptRequest: input.hasUnpairedRunInterruptRequest,
            }),
        ...(input.hasWorkspaceMoved === undefined
          ? {}
          : { hasWorkspaceMoved: input.hasWorkspaceMoved }),
        ...(input.loadDroppedInlineHandoffs === undefined
          ? {}
          : { loadDroppedInlineHandoffs: input.loadDroppedInlineHandoffs }),
        message: {
          messageId: MessageId.make(`message:${input.key}`),
          text: input.messageText ?? "interrupt projection",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "readOnly",
            access: { type: "fullAccess" },
            networkAccess: false,
          },
        },
      });
      yield* start.pipe(
        Effect.catch((error) => input.onStartFailure?.(error) ?? Effect.fail(error)),
      );
      yield* input.afterStart?.(ingestionDone) ?? Effect.void;
      yield* Deferred.await(ingestionDone);
      const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
      return !(yield* activity.active(ids.threadId));
    }).pipe(Effect.provide(layerTest));

    return {
      previewActivityEnded,
      written: yield* Ref.get(writtenItems),
      finalEvents: yield* Ref.get(finalEvents),
      observed: yield* Ref.get(observed),
      submittedEffects: yield* Ref.get(submittedEffects),
      committedEffects: yield* Ref.get(committedEffects),
    };
  });
}

interface BackgroundScenarioIds {
  readonly threadId: ThreadId;
  readonly childThreadId: ThreadId;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly providerThreadId: ProviderThreadId;
  readonly rootProviderTurnId: ProviderTurnId;
  readonly rootNodeId: NodeId;
  readonly itemId: TurnItemId;
  readonly childItemId: TurnItemId;
  readonly subagentNodeId: NodeId;
}

function backgroundScenarioIds(key: string): BackgroundScenarioIds {
  return {
    threadId: ThreadId.make(`thread:${key}`),
    childThreadId: ThreadId.make(`thread:${key}:child`),
    runId: RunId.make(`run:${key}`),
    attemptId: RunAttemptId.make(`attempt:${key}`),
    providerThreadId: ProviderThreadId.make(`provider-thread:${key}`),
    rootProviderTurnId: ProviderTurnId.make(`provider-turn:${key}`),
    rootNodeId: NodeId.make(`node:${key}`),
    itemId: TurnItemId.make(`turn-item:${key}`),
    childItemId: TurnItemId.make(`turn-item:${key}:child`),
    subagentNodeId: NodeId.make(`node:${key}:subagent`),
  };
}

function makeRunOwnedSubagentFixture(input: {
  readonly ids: BackgroundScenarioIds;
  readonly providerInstanceId: ProviderInstanceId;
  readonly childThreadId: ThreadId;
  readonly driver: typeof driver;
  readonly status: "running" | "interrupted";
}): OrchestrationV2Subagent {
  const now = DateTime.makeUnsafe("2026-07-21T12:00:00.000Z");
  return {
    id: input.ids.subagentNodeId,
    threadId: input.ids.threadId,
    runId: input.ids.runId,
    parentNodeId: input.ids.rootNodeId,
    origin: "provider_native",
    createdBy: "agent",
    driver: input.driver,
    providerInstanceId: input.providerInstanceId,
    providerThreadId: null,
    childThreadId: input.childThreadId,
    nativeTaskRef: {
      driver: input.driver,
      nativeId: `task:${input.ids.subagentNodeId}`,
      strength: "strong",
    },
    prompt: "hold",
    title: "Live-test subagent hold",
    model: null,
    status: input.status,
    result: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  };
}

function makeRunOwnedSubagentTurnItemFixture(input: {
  readonly ids: BackgroundScenarioIds;
  readonly providerInstanceId: ProviderInstanceId;
  readonly childThreadId: ThreadId;
  readonly driver: typeof driver;
  readonly status: "running" | "interrupted";
}): Extract<OrchestrationV2TurnItem, { type: "subagent" }> {
  const now = DateTime.makeUnsafe("2026-07-21T12:00:00.000Z");
  return {
    id: input.ids.itemId,
    threadId: input.ids.threadId,
    runId: input.ids.runId,
    nodeId: input.ids.subagentNodeId,
    providerThreadId: input.ids.providerThreadId,
    providerTurnId: input.ids.rootProviderTurnId,
    nativeItemRef: {
      driver: input.driver,
      nativeId: `task:${input.ids.subagentNodeId}`,
      strength: "strong",
    },
    parentItemId: null,
    ordinal: 3,
    status: input.status,
    title: "Live-test subagent hold",
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    type: "subagent",
    subagentId: input.ids.subagentNodeId,
    origin: "provider_native",
    driver: input.driver,
    providerInstanceId: input.providerInstanceId,
    childThreadId: input.childThreadId,
    prompt: "hold",
    result: null,
  };
}

function makeLinkedChildTurnItemFixture(input: {
  readonly ids: BackgroundScenarioIds;
  readonly driver: typeof driver;
  readonly type: "assistant_message" | "command_execution" | "reasoning";
}): OrchestrationV2TurnItem {
  const now = DateTime.makeUnsafe("2026-07-21T12:00:00.000Z");
  const base = {
    id: input.ids.childItemId,
    threadId: input.ids.childThreadId,
    runId: null,
    nodeId: NodeId.make(`${input.ids.subagentNodeId}:child-root`),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "running" as const,
    title: "Working",
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  };
  if (input.type === "assistant_message") {
    return {
      ...base,
      type: "assistant_message",
      messageId: MessageId.make(`${input.ids.childItemId}:message`),
      text: "partial response",
      streaming: true,
    };
  }
  if (input.type === "reasoning") {
    return {
      ...base,
      type: "reasoning",
      text: "partial progress",
      streaming: true,
    };
  }
  return {
    ...base,
    type: "command_execution",
    input: "sleep 300",
  };
}

function makeRunOwnedSubagentNodeFixture(input: {
  readonly ids: BackgroundScenarioIds;
  readonly status: "running" | "interrupted";
}): OrchestrationV2ExecutionNode {
  const now = DateTime.makeUnsafe("2026-07-21T12:00:00.000Z");
  return {
    id: input.ids.subagentNodeId,
    threadId: input.ids.threadId,
    runId: input.ids.runId,
    parentNodeId: input.ids.rootNodeId,
    rootNodeId: input.ids.rootNodeId,
    kind: "subagent",
    status: input.status,
    countsForRun: false,
    providerThreadId: input.ids.providerThreadId,
    providerTurnId: input.ids.rootProviderTurnId,
    nativeItemRef: {
      driver,
      nativeId: `task:${input.ids.subagentNodeId}`,
      strength: "strong",
    },
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: now,
    completedAt: null,
  };
}

function rootTerminalEvent(
  ids: BackgroundScenarioIds,
  status: "completed" | "interrupted" | "cancelled" | "failed",
): ProviderAdapter.ProviderAdapterEvent {
  const common = {
    type: "turn.terminal" as const,
    driver,
    providerThreadId: ids.providerThreadId,
    providerTurnId: ids.rootProviderTurnId,
    runOrdinal: 1,
    threadDisposition: "reusable" as const,
  };
  return status === "failed"
    ? {
        ...common,
        status,
        failureItemOrdinal: 101,
        failure: {
          class: "provider_error",
          message: "Provider failed",
          code: null,
          retryable: null,
        },
      }
    : { ...common, status, failure: null };
}

function runBackgroundItemScenario(
  key: string,
  makeEvents: (
    ids: BackgroundScenarioIds,
  ) =>
    | ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>
    | Stream.Stream<ProviderAdapter.ProviderAdapterEvent>,
  options?: {
    readonly onIngest?: (
      event: ProviderAdapter.ProviderAdapterEvent,
      write: { readonly inSharedCommit: boolean },
    ) => Effect.Effect<void>;
    // Consumes through the real commit coordinator, as the event sink does.
    readonly batched?: boolean;
    readonly onSharedCommit?: Effect.Effect<void>;
    readonly onBatchPrediction?: (
      event: { readonly type: string },
      batches: boolean,
    ) => Effect.Effect<void>;
    readonly keepEventStreamOpen?: boolean;
    readonly hasPendingBackgroundWorkForThread?: (
      providerThread: OrchestrationV2ProviderThread,
    ) => Effect.Effect<boolean>;
    readonly loadInheritedBackgroundTurnItems?: () => Effect.Effect<
      ReadonlyArray<{ readonly id: TurnItemId; readonly runId: RunId }>
    >;
    readonly onSubscribe?: Effect.Effect<void>;
    readonly onEventsConsumed?: Effect.Effect<void>;
    // Owner-gated root snapshots store nothing, as after a newer run claims the thread.
    readonly providerThreadOwnerLost?: boolean;
    readonly afterEvents?: (
      activity: PreviewAgentActivity.PreviewAgentActivity["Service"],
    ) => Effect.Effect<void>;
    readonly onFinalized?: (
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
    ) => Effect.Effect<void>;
  },
) {
  return Effect.gen(function* () {
    const ids = backgroundScenarioIds(key);
    const providerInstanceId = ProviderInstanceId.make("codex");
    const observed = yield* Ref.make<ReadonlyArray<string>>([]);
    const ingestionDone = yield* Deferred.make<void>();
    const previewActivity = yield* PreviewAgentActivity.PreviewAgentActivity.pipe(
      Effect.provide(PreviewAgentActivity.layer),
    );
    let inSharedCommit = false;
    const coordinator =
      options?.batched === true
        ? yield* ProviderCommitBatch.make(
            (work) =>
              Effect.suspend(() => {
                inSharedCommit = true;
                return Effect.andThen(options?.onSharedCommit ?? Effect.void, work);
              }).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    inSharedCommit = false;
                  }),
                ),
              ),
            true,
          )
        : undefined;
    const layerTest = RunExecutionService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          DelegateLaunches.layer.pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
          McpAppModelContext.layerEmpty,
          Layer.succeed(PreviewAgentActivity.PreviewAgentActivity, previewActivity),
          Layer.mock(CheckpointService.CheckpointServiceV2)({ captureBaseline: () => Effect.void }),
          layerTurnItemPositionsTest,
          mockEventSink({
            ...(coordinator === undefined
              ? {}
              : {
                  consumeProviderEvents: (source, process, after, canBatch, priority) =>
                    coordinator.consume(
                      source,
                      process,
                      after,
                      (event) =>
                        (Effect.isEffect(canBatch) ? canBatch : canBatch(event)).pipe(
                          Effect.tap(
                            (batches) =>
                              options?.onBatchPrediction?.(event, batches) ?? Effect.void,
                          ),
                        ),
                      priority,
                    ),
                }),
            write: () => Effect.succeed([]),
            writeWithEffects: (input) =>
              Effect.gen(function* () {
                if (
                  input.events.some(
                    (event) => event.type === "run.updated" && event.runId === ids.runId,
                  )
                ) {
                  yield* Ref.update(observed, (current) => [...current, "root-finalized"]);
                  yield* options?.onFinalized?.(input.events) ?? Effect.void;
                }
                return [];
              }),
            writeIfRunCurrent: () => Effect.succeed({ committed: true, storedEvents: [] }),
          }),
          IdAllocator.layer,
          ThreadViewers.layer,
          ThreadCommandExecutor.layer,
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ingestNormalized: (input) => {
              const write = Effect.gen(function* () {
                const event = input.event;
                yield* options?.onIngest?.(event, { inSharedCommit }) ?? Effect.void;
                if (event.type === "turn_item.updated") {
                  yield* Ref.update(observed, (current) => [
                    ...current,
                    `turn_item:${event.turnItem.status}`,
                  ]);
                }
                if (event.type === "subagent.updated") {
                  yield* Ref.update(observed, (current) => [
                    ...current,
                    `subagent:${event.subagent.status}`,
                  ]);
                }
                // Only the count of stored events matters to the run.
                return event.type === "provider_thread.updated" &&
                  !(
                    options?.providerThreadOwnerLost === true &&
                    input.writeIfProviderThreadOwner !== undefined
                  )
                  ? [{} as OrchestrationV2StoredEvent]
                  : [];
              });
              // A write outside a batch waits for queued snapshots, as the event sink's does.
              return coordinator === undefined ? write : coordinator.barrier(write);
            },
          }),
          ServerSettings.layerTest(),
        ),
      ),
      Layer.provide(Layer.mergeAll(NodeCrypto.layer, NodeServices.layer)),
    );

    yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      yield* runExecution.startRootRun({
        commandId: CommandId.make(`command:${key}`),
        appThread: rootAppThread(ids.threadId),
        providerSessionId: ProviderSessionId.make(`session:${key}`),
        session: {
          providerSession: {
            capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          },
          events: Stream.empty,
          ...(options?.hasPendingBackgroundWorkForThread === undefined
            ? {}
            : { hasPendingBackgroundWorkForThread: options.hasPendingBackgroundWorkForThread }),
          subscribeEvents: () =>
            Effect.gen(function* () {
              yield* options?.onSubscribe ?? Effect.void;
              const source = makeEvents(ids);
              const events = (Stream.isStream(source) ? source : Stream.fromIterable(source)).pipe(
                Stream.concat(
                  Stream.fromEffect(
                    Effect.andThen(
                      options?.onEventsConsumed ?? Effect.void,
                      options?.afterEvents?.(previewActivity) ?? Effect.void,
                    ),
                  ).pipe(Stream.drain),
                ),
              );
              return {
                events:
                  options?.keepEventStreamOpen === true
                    ? events.pipe(Stream.concat(Stream.never))
                    : events,
                close: Deferred.succeed(ingestionDone, undefined),
              };
            }),
          startTurn: () => Effect.void,
        } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
        run: {
          id: ids.runId,
          threadId: ids.threadId,
          ordinal: 1,
          providerInstanceId,
        } as OrchestrationV2Run,
        rootNode: { id: ids.rootNodeId } as OrchestrationV2ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make(`checkpoint-scope:${key}`),
        } as OrchestrationV2CheckpointScope,
        providerThread: {
          id: ids.providerThreadId,
          driver,
        } as OrchestrationV2ProviderThread,
        attempt: {
          id: ids.attemptId,
          providerTurnId: ids.rootProviderTurnId,
        } as OrchestrationV2RunAttempt,
        attemptId: ids.attemptId,
        ...(options?.loadInheritedBackgroundTurnItems === undefined
          ? {}
          : {
              loadInheritedBackgroundTurnItems: options.loadInheritedBackgroundTurnItems,
            }),
        providerTurnOrdinal: 1,
        message: {
          messageId: MessageId.make(`message:${key}:user`),
          text: "Start a background item and finish.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "readOnly",
            access: { type: "fullAccess" },
            networkAccess: false,
          },
        },
      });
    }).pipe(Effect.provide(layerTest));

    // No timeout: tests advance the TestClock, which would fire it early.
    yield* Deferred.await(ingestionDone);

    return yield* Ref.get(observed);
  });
}

function streamedMessageEvent(input: {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly role: "assistant" | "user";
  readonly text: string;
  readonly streaming: boolean;
}): ProviderAdapter.ProviderAdapterEvent {
  const now = DateTime.makeUnsafe("2026-07-21T12:00:00.000Z");
  return {
    type: "message.updated",
    driver,
    message: {
      createdBy: input.role === "user" ? "user" : "agent",
      creationSource: "provider",
      id: MessageId.make(input.id),
      threadId: input.threadId,
      runId: input.runId,
      nodeId: null,
      role: input.role,
      text: input.text,
      attachments: [],
      streaming: input.streaming,
      createdAt: now,
      updatedAt: now,
    },
  } as ProviderAdapter.ProviderAdapterEvent;
}

it.effect.each([true, false])(
  "#813/AC-3 reports a turn start refused as in use once, none for an automatic compaction=%s",
  (automatic) =>
    Effect.gen(function* () {
      const refused = new ProviderAdapter.ProviderAdapterTurnStartError({
        driver,
        threadId: ThreadId.make("thread"),
        providerThreadId: ProviderThreadId.make("provider-thread"),
        runId: RunId.make("run"),
        cause: new ProviderAdapter.ProviderAdapterThreadInUseError({
          driver,
          providerThreadId: ProviderThreadId.make("provider-thread"),
          detail: "This conversation is open in another Codex client.",
          cause: "thread already has an active writer",
        }),
      });
      const result = yield* captureRootRunTermination({
        key: `thread-in-use-start:${automatic}`,
        messageText: "/compact",
        cancelsRefusedCompaction: automatic,
        shouldFinalizeRun: () => Effect.succeed(true),
        startTurn: () => Effect.fail(refused),
        events: () => Stream.never,
      });
      assert.deepEqual(
        result.written.map((item) => `${item.type}:${item.status}`),
        [automatic ? "compaction:cancelled" : "error:failed"],
      );
      assert.include(result.observed, automatic ? "run:completed" : "run:failed");
    }),
);

it.effect.each([
  {
    name: "authorized initial refusal",
    enabled: true,
    refused: true,
    previous: false,
    reject: false,
    expected: "pending",
  },
  {
    name: "Labs disabled",
    enabled: false,
    refused: true,
    previous: false,
    reject: false,
    expected: undefined,
  },
  {
    name: "uncertain initial delivery",
    enabled: true,
    refused: false,
    previous: false,
    reject: false,
    expected: undefined,
  },
  {
    name: "next refusal keeps the chain budget",
    enabled: true,
    refused: true,
    previous: true,
    reject: false,
    expected: "pending",
  },
  {
    name: "uncertain successor blocks the chain",
    enabled: true,
    refused: false,
    previous: true,
    reject: false,
    expected: "blocked",
  },
  {
    name: "Stop wins the conditional write",
    enabled: true,
    refused: true,
    previous: false,
    reject: true,
    expected: "pending",
  },
] as const)("persists recovery finalization: $name", (scenario) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("recovery-project");
    const environmentId = EnvironmentId.make("recovery-environment");
    const sourceId = ProviderInstanceId.make("codex");
    const key = `recovery-finalization:${scenario.name}`;
    const ids = backgroundScenarioIds(key);
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const previous: NonNullable<OrchestrationV2Run["providerRecovery"]> = {
      environmentId,
      projectId,
      rootRunId: RunId.make("original-recovery-run"),
      policyRevision: 4,
      maxSwitches: 2,
      switchCount: 1,
      visitedInstanceIds: [ProviderInstanceId.make("previous-account")],
      deadlineAtMs: nowMs + 30_000,
      status: "running",
      failure: {
        reason: "subscription_quota",
        quotaBucket: "previous-quota",
        delivery: "not_sent",
      },
    };
    const writes = yield* Ref.make<
      ReadonlyArray<Parameters<EventSink.EventSinkV2["Service"]["writeIfRunCurrent"]>[0]>
    >([]);
    const starts = yield* Ref.make(0);
    const result = yield* captureRootRunTermination({
      key,
      projectId,
      ...(scenario.previous ? { providerRecovery: previous } : {}),
      settings: {
        projectProviderRecoveryEnabled: scenario.enabled,
        projectProviderPolicies: {
          [projectId]: {
            environmentId,
            projectId,
            revision: 8,
            enabled: true,
            targets: [{ instanceId: sourceId, model: "gpt-5.4" }],
            triggers: ["transient_failure"],
            maxSwitches: 1,
            billingMode: "subscription_only",
          },
        },
      },
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () => Stream.never,
      afterStart: (closed) => Deferred.succeed(closed, undefined),
      beforeTerminalWrite: (batch) =>
        Ref.update(writes, (all) => [...all, batch]).pipe(Effect.as(!scenario.reject)),
      startTurn: (turnInput) =>
        Ref.update(starts, (n) => n + 1).pipe(
          Effect.andThen(
            Effect.fail(
              new ProviderAdapter.ProviderAdapterTurnStartError({
                driver,
                threadId: turnInput.threadId,
                providerThreadId: turnInput.providerThread.id,
                runId: turnInput.runId,
                ...(scenario.refused ? { refusedBeforePrompt: true } : {}),
                recoveryFailure: { reason: "transient_failure", quotaBucket: null },
                cause: "synthetic structured admission failure",
              }),
            ),
          ),
        ),
    });
    assert.equal(yield* Ref.get(starts), 1, "finalization never replays the provider inline");
    const batches = yield* Ref.get(writes);
    assert.equal(batches.length, 1);
    const batch = batches[0]!;
    assert.equal(batch.activeAttemptId, ids.attemptId);
    assert.equal(batch.expectedStatus, "running");
    const recoveryEvent = batch.events.find(
      (event) => event.type === "run.provider-recovery-updated",
    );
    const effects = batch.effects ?? [];
    assert.deepEqual(
      // Run finalization also queues a checkpoint capture; this test is about recovery.
      effects.map((effect) => effect.request.type).filter((type) => type !== "checkpoint.capture"),
      scenario.expected === "pending" ? ["provider-recovery.evaluate"] : [],
    );
    if (scenario.expected === undefined) {
      assert.isUndefined(recoveryEvent);
    } else {
      assert.isDefined(recoveryEvent);
      const recovery = recoveryEvent.payload.recovery;
      assert.equal(recovery.status, scenario.expected);
      assert.equal(recovery.rootRunId, scenario.previous ? previous.rootRunId : ids.runId);
      assert.equal(
        recovery.deadlineAtMs,
        scenario.previous ? previous.deadlineAtMs : nowMs + 120_000,
      );
      assert.equal(recovery.maxSwitches, scenario.previous ? previous.maxSwitches : 1);
      assert.equal(recovery.switchCount, scenario.previous ? previous.switchCount : 0);
      assert.equal(recovery.policyRevision, scenario.previous ? previous.policyRevision : 8);
      assert.deepEqual(
        recovery.visitedInstanceIds,
        scenario.previous ? previous.visitedInstanceIds : [],
      );
      assert.equal(recovery.failure.delivery, scenario.refused ? "not_sent" : "uncertain");
      if (scenario.expected === "blocked")
        assert.equal(recovery.blockedReason, "delivery_uncertain");
      if (scenario.expected === "pending") {
        assert.deepEqual(effects[0]?.request, {
          type: "provider-recovery.evaluate",
          sourceRunId: ids.runId,
        });
        assert.equal(
          effects[0]?.id,
          `effect:provider-recovery.evaluate:${ids.runId}:${ids.attemptId}`,
        );
      }
    }
    if (scenario.reject) {
      assert.deepEqual(result.finalEvents, []);
      assert.deepEqual(result.committedEffects, []);
    } else {
      assert.isTrue(
        result.finalEvents.some(
          (event) => event.type === "run.updated" && event.payload.status === "failed",
        ),
      );
      assert.deepEqual(result.committedEffects, effects);
    }
  }),
);

it.effect("blocks recovery metadata when preparation fails before the provider starts", () =>
  Effect.gen(function* () {
    const starts = yield* Ref.make(0);
    const recovery: NonNullable<OrchestrationV2Run["providerRecovery"]> = {
      environmentId: EnvironmentId.make("test"),
      projectId: ProjectId.make("test"),
      rootRunId: RunId.make("root-before-preparation"),
      policyRevision: 1,
      maxSwitches: 2,
      switchCount: 1,
      visitedInstanceIds: [ProviderInstanceId.make("first")],
      deadlineAtMs: 120_000,
      status: "running",
      failure: { reason: "transient_failure", quotaBucket: null, delivery: "not_sent" },
    };
    const result = yield* captureRootRunTermination({
      key: "recovery-preparation-failure",
      providerRecovery: recovery,
      baseline: Effect.die("synthetic preparation failure"),
      shouldFinalizeRun: () => Effect.succeed(true),
      startTurn: () => Ref.update(starts, (count) => count + 1),
      afterStart: (closed) => Deferred.succeed(closed, undefined),
    });
    assert.equal(yield* Ref.get(starts), 0);
    const recorded = result.finalEvents.find(
      (event) => event.type === "run.provider-recovery-updated",
    );
    assert.isDefined(recorded);
    assert.equal(recorded.payload.recovery.status, "blocked");
    assert.equal(recorded.payload.recovery.rootRunId, recovery.rootRunId);
    assert.equal(recorded.payload.recovery.switchCount, 1);
    assert.isFalse(
      result.committedEffects.some(
        (effect) => effect.request.type === "provider-recovery.evaluate",
      ),
    );
  }),
);
