import * as EffectOutbox from "./EffectOutbox.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ATHENA_FRAMEWORK_AGENT,
  CommandId,
  DEFAULT_FRAMEWORK_AGENT,
  EventId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ProviderTurnStartFixtures from "../../testkit/ProviderTurnStartFixtures.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";

type AutoRequestResolve = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "auto.request.resolve" }
>;

const layerPlatformTest = Layer.merge(
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("unused title link"),
  }),
);

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-orchestration-v2-delegated-completion-",
});

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const layerVcsDriverRegistryTest = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(layerServerConfig),
  Layer.provide(layerPlatformTest),
);

const layerCheckpointStoreTest = CheckpointStore.layer.pipe(
  Layer.provide(layerVcsDriverRegistryTest),
);

const driver = ProviderDriverKind.make("codex");

const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by delegated completion tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: "codex:test",
  },
  displayName: "Codex test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerTestProviderInstanceRegistry = Layer.merge(
  ModelManifest.layerTest,
  Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
    getInstance: (instanceId) =>
      Effect.succeed(instanceId === providerInstance.instanceId ? providerInstance : undefined),
    listInstances: Effect.succeed([providerInstance]),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.never,
  }),
);

const layerTest = Layer.mergeAll(
  RuntimeLayer.layer,
  RuntimeLayer.layerEventSink,
  ThreadCommandExecutor.layer,
  EffectOutbox.layer,
).pipe(
  Layer.provideMerge(Layer.merge(RuntimeLayer.layerProjectService, WorktreeSetupTracker.layer)),
  Layer.provide(
    Layer.mock(WorkspacePaths.WorkspacePaths)({
      normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
    }),
  ),
  Layer.provide(ProviderTurnStartFixtures.layer),
  Layer.provide(
    Layer.succeed(ProjectEnrichmentService.ProjectEnrichmentService, {
      peek: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      request: () => Effect.void,
      readRepositoryIdentity: () => Effect.succeed(null),
      getAvailable: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      invalidate: () => Effect.void,
      refreshRepositoryIdentity: () => Effect.void,
      subscribeChanges: Effect.never,
    }),
  ),
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(layerCheckpointStoreTest),
  Layer.provide(layerServerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(layerTestProviderInstanceRegistry),
  Layer.provide(layerPlatformTest),
  Layer.provide(FetchHttpClient.layer),
);

const seedParentWithTerminalTask = (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly runId: RunId;
  readonly rootNodeId: NodeId;
  readonly taskId: NodeId;
  readonly deliveryState: "pending" | "delivered" | "claimed" | "acknowledged" | "disposed";
  readonly completionWake?: "always" | "settled_only";
  readonly deliveryTaskIds?: ReadonlyArray<NodeId>;
  readonly parentRunStatus?: "running" | "completed" | "rolled_back";
  readonly siblingTasks?: ReadonlyArray<{
    readonly id: NodeId;
    readonly deliveryState: "delivered" | "claimed";
  }>;
  readonly now: DateTime.Utc;
}) =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const providerThreadId = ProviderThreadId.make(
      `provider-thread:${String(input.threadId).replace("thread:", "")}`,
    );

    yield* projects.create({
      commandId: CommandId.make(`command:seed-project:${input.threadId}`),
      projectId: input.projectId,
      title: "Delegated completion delivery",
      workspaceRoot: `/workspace/${input.projectId}`,
    });

    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`command:seed-create:${input.threadId}`),
      threadId: input.threadId,
      projectId: input.projectId,
      title: "Delegated completion delivery",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });

    yield* eventSink.write({
      commandId: CommandId.make(`command:seed-projection:${input.threadId}`),
      events: [
        {
          id: EventId.make(`event:seed-provider-thread:${input.threadId}`),
          type: "provider-thread.updated",
          threadId: input.threadId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId: null,
            appThreadId: input.threadId,
            ownerNodeId: input.rootNodeId,
            nativeThreadRef: {
              driver,
              nativeId: `native:${input.threadId}`,
              strength: "strong",
            },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: input.now,
            updatedAt: input.now,
          },
        },
        {
          id: EventId.make(`event:seed-run:${input.threadId}`),
          type: "run.updated",
          threadId: input.threadId,
          runId: input.runId,
          nodeId: input.rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: input.runId,
            threadId: input.threadId,
            ordinal: 1,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: MessageId.make(`message:seed-user:${input.threadId}`),
            rootNodeId: input.rootNodeId,
            activeAttemptId: null,
            status: input.parentRunStatus ?? "running",
            requestedAt: input.now,
            startedAt: input.now,
            completedAt: (input.parentRunStatus ?? "running") === "running" ? null : input.now,
            checkpointId: null,
            contextHandoffId: null,
            delegatedCompletion: {
              disposition: "open",
              nextGeneration: 2,
              delivery:
                input.deliveryTaskIds === undefined
                  ? null
                  : {
                      generation: 1,
                      messageId: MessageId.make(`message:delegated-delivery:${input.threadId}`),
                      taskIds: input.deliveryTaskIds,
                    },
            },
          },
        },
        ...[
          { id: input.taskId, deliveryState: input.deliveryState },
          ...(input.siblingTasks ?? []),
        ].map((task) => ({
          id: EventId.make(`event:seed-task:${input.threadId}:${task.id}`),
          type: "subagent.updated" as const,
          threadId: input.threadId,
          runId: input.runId,
          nodeId: task.id,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: task.id,
            threadId: input.threadId,
            runId: input.runId,
            parentNodeId: input.rootNodeId,
            origin: "app_owned" as const,
            createdBy: "agent" as const,
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerThreadId: null,
            childThreadId: null,
            nativeTaskRef: null,
            prompt: "Inspect the delivered ownership edge.",
            title: null,
            model: null,
            completionWake: input.completionWake ?? "settled_only",
            completionDelivery: {
              state: task.deliveryState,
              observedByRunId: task.deliveryState === "acknowledged" ? input.runId : null,
            },
            status: "completed" as const,
            result: "child finished",
            startedAt: input.now,
            completedAt: input.now,
            updatedAt: input.now,
          },
        })),
      ],
    });
  });

const reconcileCommandId = (name: string) => CommandId.make(`command:runtime-reconcile:${name}`);

const runEvent = (input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly status: OrchestrationV2Run["status"];
  readonly now: DateTime.Utc;
  readonly providerThreadId?: ProviderThreadId;
  readonly userMessageId?: MessageId;
  readonly delegatedCompletion?: OrchestrationV2Run["delegatedCompletion"];
}) => ({
  id: EventId.make(`event:${input.runId}:${input.status}`),
  type: "run.updated" as const,
  threadId: input.threadId,
  runId: input.runId,
  providerInstanceId: modelSelection.instanceId,
  occurredAt: input.now,
  payload: {
    id: input.runId,
    threadId: input.threadId,
    ordinal: input.ordinal,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: input.providerThreadId ?? null,
    userMessageId: input.userMessageId ?? MessageId.make(`message:${input.runId}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: input.status,
    requestedAt: input.now,
    startedAt: input.now,
    completedAt: input.status === "running" ? null : input.now,
    checkpointId: null,
    contextHandoffId: null,
    ...(input.delegatedCompletion === undefined
      ? {}
      : { delegatedCompletion: input.delegatedCompletion }),
  },
});

const seedRestartCancelledChild = (input: {
  readonly parentThreadId: ThreadId;
  readonly projectId: ProjectId;
  readonly parentRunId: RunId;
  readonly rootNodeId: NodeId;
  readonly name: string;
  readonly completionWake: "always" | "settled_only";
  readonly continuationPending: boolean;
  readonly runStatus?: "cancelled" | "completed" | "interrupted";
  readonly lostWork?: OrchestrationV2Run["restartCancelledBackgroundWork"];
  readonly now: DateTime.Utc;
}) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const taskId = NodeId.make(`node:${input.name}`);
    const childThreadId = ThreadId.make(`thread:${input.name}`);
    const childRunId = RunId.make(`run:${input.name}:1`);
    yield* eventSink.write({
      commandId: CommandId.make(`command:seed-child:${input.name}`),
      events: [
        {
          id: EventId.make(`event:${input.name}:thread`),
          type: "thread.created",
          threadId: childThreadId,
          occurredAt: input.now,
          payload: {
            createdBy: "agent",
            creationSource: "server",
            id: childThreadId,
            projectId: input.projectId,
            title: input.name,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: {
              parentThreadId: input.parentThreadId,
              relationshipToParent: "subagent",
              rootThreadId: input.parentThreadId,
            },
            forkedFrom: { type: "node", nodeId: taskId },
            createdAt: input.now,
            updatedAt: input.now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        },
        {
          id: EventId.make(`event:${input.name}:task`),
          type: "subagent.updated",
          threadId: input.parentThreadId,
          runId: input.parentRunId,
          nodeId: taskId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: taskId,
            threadId: input.parentThreadId,
            runId: input.parentRunId,
            parentNodeId: input.rootNodeId,
            origin: "app_owned",
            createdBy: "agent",
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerThreadId: null,
            childThreadId,
            nativeTaskRef: null,
            prompt: `Run ${input.name}.`,
            title: null,
            model: null,
            completionWake: input.completionWake,
            status: "running",
            result: null,
            startedAt: input.now,
            completedAt: null,
            updatedAt: input.now,
          },
        },
      ],
    });
    const childRun = runEvent({
      threadId: childThreadId,
      runId: childRunId,
      ordinal: 1,
      status: input.runStatus ?? "cancelled",
      now: input.now,
    });
    yield* eventSink.writeWithEffects({
      commandId: reconcileCommandId(input.name),
      events: [
        input.lostWork === undefined
          ? childRun
          : {
              ...childRun,
              payload: { ...childRun.payload, restartCancelledBackgroundWork: input.lostWork },
            },
      ],
      effects: input.continuationPending
        ? [
            {
              id: `effect:restart-continuation:${childRunId}`,
              commandId: reconcileCommandId(input.name),
              threadId: childThreadId,
              request: { type: "provider-runtime.continue", sourceRunId: childRunId },
            },
          ]
        : [],
    });
    return { taskId, childThreadId, childRunId };
  });

it.layer(Layer.merge(layerTest, ProviderContinuationRequests.layer))(
  "Auto follow-ups to an existing specialist",
  (it) => {
    const seedAutoSpecialist = (name: string) =>
      Effect.gen(function* () {
        const projects = yield* ProjectService.ProjectService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make(`thread:${name}`);
        const projectId = ProjectId.make(`project:${name}`);
        yield* projects.create({
          commandId: CommandId.make(`command:${name}:project`),
          projectId,
          title: "Auto follow-up",
          workspaceRoot: `/workspace/${projectId}`,
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:${name}:create`),
          threadId,
          projectId,
          title: "Auto follow-up",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          agentSelection: DEFAULT_FRAMEWORK_AGENT,
        });
        const sendUserMessage = (step: string) =>
          Effect.gen(function* () {
            const messageId = MessageId.make(`message:${name}:${step}`);
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:${name}:${step}`),
              threadId,
              messageId,
              text: `Request ${step}`,
              attachments: [],
              dispatchMode: { type: "start_immediately" },
            });
            return (yield* orchestrator.getThreadProjection(threadId)).runs.find(
              (run) => run.userMessageId === messageId,
            )!;
          });
        const finishRun = (run: OrchestrationV2Run, text: string) =>
          sink.write({
            events: [
              {
                id: EventId.make(`event:${name}:${run.id}:result`),
                type: "message.updated",
                threadId: run.threadId,
                runId: run.id,
                occurredAt: now,
                payload: {
                  id: MessageId.make(`message:${name}:${run.id}:result`),
                  threadId: run.threadId,
                  runId: run.id,
                  nodeId: null,
                  role: "assistant",
                  text,
                  attachments: [],
                  streaming: false,
                  createdBy: "agent",
                  creationSource: "server",
                  createdAt: now,
                  updatedAt: now,
                },
              },
              {
                id: EventId.make(`event:${name}:${run.id}:finished`),
                type: "run.updated",
                threadId: run.threadId,
                runId: run.id,
                occurredAt: now,
                payload: { ...run, status: "completed", startedAt: now, completedAt: now },
              },
            ],
          });
        const route = (
          run: OrchestrationV2Run,
          step: string,
          decision: Pick<AutoRequestResolve, "childThreadId" | "proposal">,
        ) =>
          orchestrator.dispatch({
            type: "auto.request.resolve",
            commandId: CommandId.make(`command:${name}:route:${step}`),
            threadId,
            runId: run.id,
            attemptId: run.activeAttemptId!,
            ...decision,
          });

        const first = yield* sendUserMessage("first");
        yield* route(first, "first", {
          childThreadId: null,
          proposal: {
            action: "delegate",
            taskId: null,
            agentSelection: ATHENA_FRAMEWORK_AGENT,
            handoff: "Diagnose the failure.",
          },
        });
        const task = (yield* orchestrator.getThreadProjection(threadId)).subagents[0]!;
        const childThreadId = task.childThreadId!;
        const childFirst = (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]!;
        return {
          name,
          orchestrator,
          sink,
          threadId,
          task,
          childThreadId,
          childFirst,
          first,
          finishRun,
          route,
          sendUserMessage,
        };
      });

    const continueWithSpecialist = (
      fx: Effect.Success<ReturnType<typeof seedAutoSpecialist>>,
      busyChild: boolean,
    ) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        yield* fx.finishRun(fx.childFirst, "FIRST RESULT");
        yield* fx.finishRun(fx.first, "The specialist answered.");
        if (busyChild)
          yield* fx.sink.write({
            events: [
              runEvent({
                threadId: fx.childThreadId,
                runId: RunId.make(`run:${fx.name}:child-busy`),
                ordinal: 2,
                status: "running",
                now,
              }),
            ],
          });
        const second = yield* fx.sendUserMessage("second");
        yield* fx.route(second, "second", {
          childThreadId: fx.childThreadId,
          proposal: {
            action: "continue",
            taskId: fx.task.id,
            agentSelection: null,
            handoff: "Include the API history.",
          },
        });
        const parent = yield* fx.orchestrator.getThreadProjection(fx.threadId);
        const child = yield* fx.orchestrator.getThreadProjection(fx.childThreadId);
        const followupRun = child.runs.find(
          (run) => run.userMessageId === MessageId.make(`auto-followup:${second.userMessageId}`),
        )!;
        return {
          second,
          followupRun,
          followupTask: parent.subagents.find((task) => task.id !== fx.task.id),
        };
      });

    const assertWokenByFollowup = (
      fx: Effect.Success<ReturnType<typeof seedAutoSpecialist>>,
      second: OrchestrationV2Run,
      followupRun: OrchestrationV2Run,
      followupTask: OrchestrationV2Subagent,
    ) =>
      Effect.gen(function* () {
        const started = { ...followupRun, status: "running" as const };
        yield* fx.finishRun(
          (yield* fx.orchestrator.getThreadProjection(fx.threadId)).runs.find(
            (run) => run.id === second.id,
          )!,
          "The specialist has the request.",
        );
        yield* fx.finishRun(started, "SECOND RESULT");
        // The runtime's own continuation worker takes the wake request, so the test observes
        // what the worker does with it: a message on the parent that carries this run's completion.
        const wakeMessage = () =>
          fx.orchestrator
            .getThreadProjection(fx.threadId)
            .pipe(
              Effect.map((parent) =>
                parent.messages.find(
                  (message) => message.delegatedCompletion?.parentRunId === second.id,
                ),
              ),
            );
        let delivered = yield* wakeMessage();
        // oxlint-disable-next-line t3code/no-polling-loop-in-tests -- the continuation worker runs on the real clock in its own fiber; no event marks its delivery, so the projection is read until it shows it.
        for (let attempt = 0; delivered === undefined && attempt < 200; attempt += 1) {
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests, effecttsgo/global-timers -- waits on the worker fiber, which the test clock does not advance.
          yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
          delivered = yield* wakeMessage();
        }
        assert.isDefined(delivered, "the specialist's completion wakes the parent");
        const woken = (yield* fx.orchestrator.getThreadProjection(fx.threadId)).subagents.find(
          (task) => task.id === followupTask.id,
        )!;
        assert.equal(woken.status, "completed");
        assert.equal(woken.result, "SECOND RESULT");
      });

    it.effect.each([{ busyChild: false }, { busyChild: true }] as const)(
      "binds an Auto follow-up to the parent run and wakes it when the specialist finishes (busy child: $busyChild) #250/AC-1 #250/AC-2",
      ({ busyChild }) =>
        Effect.gen(function* () {
          const fx = yield* seedAutoSpecialist(`auto-followup-wake-${busyChild}`);
          const { second, followupRun, followupTask } = yield* continueWithSpecialist(
            fx,
            busyChild,
          );
          assert.equal(followupRun.status, busyChild ? "queued" : "starting");
          assert.isDefined(followupTask, "the follow-up has a task in the parent");
          assert.equal(followupTask!.origin, "app_owned");
          assert.equal(followupTask!.childThreadId, fx.childThreadId);
          assert.equal(followupTask!.runId, second.id);
          assert.equal(followupTask!.completionWake, "always");
          assert.equal(followupTask!.completionDelivery?.state, "pending");
          assert.equal(followupRun.delegatedTaskId, followupTask!.id);
          yield* assertWokenByFollowup(fx, second, followupRun, followupTask!);
        }),
    );

    it.effect.each([{ sender: "none" }, { sender: "unrelated thread" }] as const)(
      "does not start a follow-up for a server-created message with $sender as sender #250/AC-3",
      ({ sender }) =>
        Effect.gen(function* () {
          const fx = yield* seedAutoSpecialist(`auto-followup-server-${sender.replace(" ", "-")}`);
          yield* fx.finishRun(fx.childFirst, "FIRST RESULT");
          yield* fx.finishRun(fx.first, "The specialist answered.");
          yield* fx.sendUserMessage("second");
          const messageId = MessageId.make(`message:server-created:${sender.replace(" ", "-")}`);
          yield* fx.orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "agent",
            creationSource: "server",
            commandId: CommandId.make(`command:${messageId}`),
            threadId: fx.childThreadId,
            ...(sender === "none" ? {} : { senderThreadId: ThreadId.make("thread:unrelated") }),
            messageId,
            text: "A server-created note.",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
          });
          const child = yield* fx.orchestrator.getThreadProjection(fx.childThreadId);
          const run = child.runs.find((row) => row.userMessageId === messageId)!;
          assert.isDefined(run, "the message started a run in the child");
          assert.isUndefined(run.delegatedTaskId);
          const parent = yield* fx.orchestrator.getThreadProjection(fx.threadId);
          assert.deepEqual(
            parent.subagents.map((task) => task.id),
            [fx.task.id],
          );
        }),
    );

    it.effect(
      "does not start a follow-up for a server-created message from a parent that is not Auto #250/AC-3",
      () =>
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const sink = yield* EventSink.EventSinkV2;
          const now = yield* DateTime.now;
          const parentThreadId = ThreadId.make("thread:plain-parent");
          yield* seedParentWithTerminalTask({
            threadId: parentThreadId,
            projectId: ProjectId.make("project:plain-parent"),
            runId: RunId.make("run:plain-parent"),
            rootNodeId: NodeId.make("node:plain-parent"),
            taskId: NodeId.make("node:plain-parent-seed"),
            deliveryState: "acknowledged",
            parentRunStatus: "completed",
            now,
          });
          const child = yield* seedRestartCancelledChild({
            parentThreadId,
            projectId: ProjectId.make("project:plain-parent"),
            parentRunId: RunId.make("run:plain-parent"),
            rootNodeId: NodeId.make("node:plain-parent"),
            name: "plain-parent-child",
            completionWake: "always",
            continuationPending: false,
            runStatus: "completed",
            now,
          });
          yield* sink.write({
            events: [
              {
                id: EventId.make("event:plain-parent-answer"),
                type: "message.updated",
                threadId: child.childThreadId,
                runId: child.childRunId,
                occurredAt: now,
                payload: {
                  id: MessageId.make("message:plain-parent-answer"),
                  threadId: child.childThreadId,
                  runId: child.childRunId,
                  nodeId: null,
                  role: "assistant",
                  text: "PLAIN RESULT",
                  attachments: [],
                  streaming: false,
                  createdBy: "agent",
                  creationSource: "server",
                  createdAt: now,
                  updatedAt: now,
                },
              },
            ],
          });
          yield* orchestrator.recoverDelegatedTasks;
          const answered = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
            (task) => task.childThreadId === child.childThreadId,
          );
          assert.isNotNull(answered?.result ?? null);
          const messageId = MessageId.make("message:plain-parent-server");
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "agent",
            creationSource: "server",
            commandId: CommandId.make("command:plain-parent-server"),
            threadId: child.childThreadId,
            senderThreadId: parentThreadId,
            messageId,
            text: "A server-created note from the parent.",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
          });
          const run = (yield* orchestrator.getThreadProjection(child.childThreadId)).runs.find(
            (row) => row.userMessageId === messageId,
          )!;
          assert.isDefined(run, "the message started a run in the child");
          assert.isUndefined(run.delegatedTaskId);
          assert.lengthOf(
            (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.filter(
              (task) => task.childThreadId === child.childThreadId,
            ),
            1,
          );
        }),
    );
  },
);
