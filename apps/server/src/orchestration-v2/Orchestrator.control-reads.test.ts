import {
  acceptedDelegationContext,
  TOPIC_DELEGATION_HANDOFF,
  withRemainingTopics,
} from "../ahrena/autoCoordination.ts";
import {
  autoRestrictedInstructions,
  autoInteractionAllowsCompletion,
  autoInteractionPermitsCoordinatorWork,
} from "../ahrena/autoOutcome.ts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import * as NodeSqlite from "node:sqlite";

import { assert, it } from "@effect/vitest";
import {
  TextGenerationError,
  ChatAttachmentId,
  DEFAULT_FRAMEWORK_AGENT,
  ATHENA_FRAMEWORK_AGENT,
  CommandId,
  MessageId,
  type ModelSelection,
  EventId,
  EnvironmentId,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  OrchestrationV2AppThread,
  StoredFrameworkSpecialistSelection,
  NonNegativeInt,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Schema from "effect/Schema";
import { autoSkill } from "../ahrena/autoSkills.ts";
import * as AutoCoordinationService from "./AutoCoordinationService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import { makeLazyProviderTextGeneration } from "@t3tools/provider-core/server/lazyAdapter";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as DelegatedTaskQuestionReactor from "./DelegatedTaskQuestionReactor.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";

const decodeRecordedCoordinationContext = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ instruction: Schema.String, taskId: Schema.String })),
);

declare module "node:sqlite" {
  interface StatementSync {
    // Node 26 has this; @types/node 24 does not declare it yet.
    stat(counter: "vmStep"): number;
  }
}

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const NO_CANONICAL_FIT = {
  competence: "tax law",
  reason: "No installed specialist card covers tax law.",
};
const AUTO_TOPICS = [
  "Add a button that opens the linked issue from the thread header",
  "Add a Workflow entry to the sidebar",
  "Reduce the context size sent on every turn",
] as const;
const CONTINUE_TOPICS = [
  "Include the API history in the investigation",
  "Draft a release note for the sidebar change",
] as const;
const CONTINUE_TOPICS_MESSAGE =
  "Include the API history in the investigation, and draft a release note for the sidebar change.";
const TOPICS_LEAKING_HANDOFF = `Scope note: this is the first of three deliverables; the other two (${AUTO_TOPICS[1]}, and ${AUTO_TOPICS[2]}) are handled elsewhere.`;
const AUTO_TOPICS_MESSAGE =
  "Three things: the issue button, the Workflow entry and the context size.";
const claudeInstanceId = ProviderInstanceId.make("claude");
const claudeModelSelection = { instanceId: claudeInstanceId, model: "claude-sonnet-4-5" };
// A test arms this to make the adapter's capability reads fail or report other capabilities.
const adapterFault: {
  capabilities?: ReturnType<ProviderAdapter.ProviderAdapter["Service"]["getCapabilities"]>;
} = {};
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => adapterFault.capabilities ?? Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for metadata controls"),
} as ProviderAdapter.ProviderAdapter["Service"];
const claudeAdapter = {
  ...adapter,
  instanceId: claudeInstanceId,
  driver: ProviderDriverKind.make("claudeAgent"),
} as ProviderAdapter.ProviderAdapter["Service"];
const replayInstanceId = ProviderInstanceId.make("devReplay");
const replayAdapter = {
  ...adapter,
  instanceId: replayInstanceId,
  driver: ProviderDriverKind.make("devReplay"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const makeTestLayer = (
  wrapProjectionStore?: (
    store: ProjectionStore.ProjectionStoreV2Shape,
  ) => ProjectionStore.ProjectionStoreV2Shape,
  serverSettings?: Layer.Layer<ServerSettings.ServerSettingsService>,
) =>
  Layer.mergeAll(
    layerDatabase,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
    EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "control-reads" },
      ProviderAdapterRegistry.layerFromAdapters([adapter, claudeAdapter, replayAdapter]),
      {
        databaseLayer: layerDatabase,
        runEffectWorker: false,
        ...(wrapProjectionStore ? { wrapProjectionStore } : {}),
        ...(serverSettings ? { serverSettings } : {}),
      },
    ),
  );
const layerTest = makeTestLayer();
const RECEIPT_ENVIRONMENT_ID = EnvironmentId.make("receipt-environment");
const layerReceiptTest = makeTestLayer().pipe(
  Layer.provide(
    Layer.succeed(ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(RECEIPT_ENVIRONMENT_ID),
    }),
  ),
);
const LINKED_ENVIRONMENT_ID = EnvironmentId.make("linked-environment");
const layerNamedAutoTest = makeTestLayer(
  undefined,
  ServerSettings.layerTest({ responseStreamingMode: "turn", autoDisplayName: "Ari" }).pipe(
    Layer.orDie,
  ),
);

it.effect.each(
  (["provider.switch", "thread.model-selection.set"] as const).flatMap((type) =>
    [
      { active: true, selectionChange: "instance" },
      { active: false, selectionChange: "instance" },
      { active: true, selectionChange: "next-turn" },
      { active: true, selectionChange: "restart" },
    ].map((scenario) => ({ type, ...scenario })),
  ),
)("$type $selectionChange ($active)", ({ type, active, selectionChange }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const threadId = ThreadId.make("thread:instance-switch");
    const now = yield* DateTime.now;
    const sessionId = ProviderSessionId.make("session:instance-switch");
    const providerThreadId = ProviderThreadId.make("provider-thread:instance-switch");
    const runId = RunId.make("run:instance-switch");
    const nodeId = NodeId.make("node:instance-switch");
    const attemptId = RunAttemptId.make("attempt:instance-switch");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-instance-switch"),
      threadId,
      projectId: ProjectId.make("project:instance-switch"),
      title: "Instance switch",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("instance-switch:session"),
      type: "provider-session.attached",
      threadId,
      occurredAt: now,
      payload: {
        id: sessionId,
        driver: adapter.driver,
        providerInstanceId: instanceId,
        status: "ready",
        cwd: "/repo",
        model: modelSelection.model,
        capabilities: CodexProviderCapabilities,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      },
    });
    yield* projections.apply({
      id: EventId.make("instance-switch:provider-thread"),
      type: "provider-thread.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: providerThreadId,
        driver: adapter.driver,
        providerInstanceId: instanceId,
        providerSessionId: sessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: {
          driver: adapter.driver,
          nativeId: "native:instance-switch",
          strength: "strong",
        },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    });
    if (active) {
      yield* projections.apply({
        id: EventId.make("instance-switch:run"),
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: MessageId.make("message:instance-switch"),
          rootNodeId: nodeId,
          activeAttemptId: attemptId,
          status: "running",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* projections.apply({
        id: EventId.make("instance-switch:turn"),
        type: "provider-turn.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: ProviderTurnId.make("provider-turn:instance-switch"),
          providerThreadId,
          nodeId,
          runAttemptId: attemptId,
          nativeTurnRef: { driver: adapter.driver, nativeId: "native:turn", strength: "strong" },
          ordinal: 1,
          status: "running",
          startedAt: now,
          completedAt: null,
        },
      });
    }
    const before = yield* projections.getThreadProjection(threadId);
    const sequence = yield* orchestrator.getThreadEventSequence(threadId);
    const commandId = CommandId.make("switch-instance");
    const target = {
      instanceId:
        selectionChange === "instance" ? ProviderInstanceId.make("codex-other") : instanceId,
      model: selectionChange === "instance" ? modelSelection.model : "gpt-6",
    };
    const outcome = yield* orchestrator
      .dispatch({
        type,
        commandId,
        threadId,
        modelSelection: target,
      })
      .pipe(Effect.result);
    const after = yield* projections.getThreadProjection(threadId);
    if (active && selectionChange !== "next-turn") {
      assert.deepEqual(
        after,
        before,
        "a refused switch must preserve the turn, session and selection",
      );
      assert.deepEqual(
        yield* outbox.listByCommandId(commandId),
        [],
        "a refused switch must not release the provider session",
      );
      assert.equal(yield* orchestrator.getThreadEventSequence(threadId), sequence);
      assert.ok(Result.isFailure(outcome));
      assert.instanceOf(outcome.failure, Orchestrator.OrchestratorProviderSelectionBusyError);
    } else {
      assert.ok(Result.isSuccess(outcome));
      assert.deepEqual(after.thread.modelSelection, target);
      assert.equal(after.thread.providerInstanceId, target.instanceId);
      assert.deepEqual(after.runs, before.runs);
      assert.deepEqual(after.providerTurns, before.providerTurns);
    }
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        layerDatabase,
        ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provide(layerDatabase),
        ),
        EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
        ProviderReplayHarness.layerWithRegistry(
          { name: "instance-switch" },
          ProviderAdapterRegistry.layerFromAdapters([
            {
              ...adapter,
              planSelectionTransition: () =>
                Effect.succeed(
                  selectionChange === "restart"
                    ? { type: "restart_session" as const }
                    : { type: "apply_on_next_turn" as const },
                ),
            },
            { ...adapter, instanceId: ProviderInstanceId.make("codex-other") },
          ]),
          { databaseLayer: layerDatabase, runEffectWorker: false },
        ),
      ),
    ),
  ),
);

it.effect(
  "records approval feedback and targets only its runtime request without dispatching a parent turn",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("thread:approval-feedback");
      const sessionId = ProviderSessionId.make("session:approval-feedback");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-approval-feedback"),
        threadId,
        projectId: ProjectId.make("project:approval-feedback"),
        title: "Parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* projections.apply({
        id: EventId.make("session:approval-feedback"),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: modelSelection.model,
          capabilities: CodexProviderCapabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      for (const name of ["child", "other"]) {
        yield* projections.apply({
          id: EventId.make(`request:${name}`),
          type: "runtime-request.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: RuntimeRequestId.make(name),
            nodeId: NodeId.make(`node:${name}`),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "command",
            status: "pending",
            responseCapability: {
              type: "live",
              providerSessionId: sessionId,
              supportsFeedback: name === "child",
            },
            createdAt: now,
            resolvedAt: null,
          },
        });
      }
      yield* projections.apply({
        id: EventId.make("item:project-approval"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make("item:project-approval"),
          threadId,
          runId: null,
          nodeId: NodeId.make("node:child"),
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          title: null,
          status: "waiting",
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "approval_request",
          requestId: RuntimeRequestId.make("child"),
          requestKind: "mcp-elicitation",
          options: [
            { decision: "acceptAlways", label: "Always allow in this project", scope: "project" },
          ],
        },
      });
      const commandId = CommandId.make("respond:approval-feedback");
      const feedback = "Run it in a safer manner.";
      for (const [index, invalid] of [
        { requestId: RuntimeRequestId.make("other"), decision: "decline" as const, feedback },
        { requestId: RuntimeRequestId.make("child"), decision: "accept" as const, feedback },
        { requestId: RuntimeRequestId.make("child"), decision: "decline" as const, feedback: "  " },
      ].entries()) {
        const rejectedId = CommandId.make(`invalid-feedback:${index}`);
        const rejected = yield* orchestrator
          .dispatch({
            type: "runtime-request.respond",
            commandId: rejectedId,
            threadId,
            ...invalid,
          })
          .pipe(Effect.result);
        assert.isTrue(Result.isFailure(rejected));
        assert.deepEqual(yield* outbox.listByCommandId(rejectedId), []);
      }
      const unauthorized = CommandId.make("respond:remember-without-settings-scope");
      const rememberResult = yield* orchestrator
        .dispatch({
          type: "runtime-request.respond",
          commandId: unauthorized,
          threadId,
          requestId: RuntimeRequestId.make("child"),
          decision: "acceptAlways",
        })
        .pipe(Effect.result);
      assert.isTrue(Result.isFailure(rememberResult));
      assert.deepEqual(yield* outbox.listByCommandId(unauthorized), []);
      yield* orchestrator.dispatch({
        type: "runtime-request.respond",
        commandId,
        threadId,
        requestId: RuntimeRequestId.make("child"),
        decision: "decline",
        feedback,
      });
      const projection = yield* projections.getThreadProjection(threadId);
      assert.equal(
        projection.runtimeRequests.find((request) => request.id === "child")?.feedback,
        feedback,
      );
      assert.equal(
        projection.runtimeRequests.find((request) => request.id === "other")?.status,
        "pending",
      );
      assert.equal(projection.messages.at(-1)?.text, feedback);
      const feedbackMessageId = MessageId.make("approval-feedback:child");
      assert.ok(
        projection.visibleTurnItems.some(
          ({ item }) =>
            item.type === "user_message" &&
            item.messageId === feedbackMessageId &&
            item.text === feedback,
        ),
      );
      const history = yield* projections.getTimelinePage(threadId, { limit: 20, view: "messages" });
      assert.ok(
        history.items.some(
          ({ item }) =>
            item.type === "user_message" &&
            item.messageId === feedbackMessageId &&
            item.text === feedback,
        ),
      );
      assert.equal(projection.runs.length, 0);
      assert.deepEqual(
        (yield* outbox.listByCommandId(commandId)).map((effect) => effect.request),
        [
          {
            type: "runtime-request.respond",
            providerSessionId: sessionId,
            requestId: RuntimeRequestId.make("child"),
            decision: "decline",
            feedback,
          },
        ],
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a change to a thread's tool overrides waits for its work and replaces its session", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const threadId = ThreadId.make("thread:tool-overrides");
    const sessionId = ProviderSessionId.make("session:tool-overrides");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-tool-overrides"),
      threadId,
      projectId: ProjectId.make("project:tool-overrides"),
      title: "Tools",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("session:tool-overrides"),
      type: "provider-session.attached",
      threadId,
      occurredAt: now,
      payload: {
        id: sessionId,
        driver: adapter.driver,
        providerInstanceId: instanceId,
        status: "ready",
        cwd: "/repo",
        model: modelSelection.model,
        capabilities: CodexProviderCapabilities,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      },
    });
    const request = (status: "pending" | "resolved") =>
      projections.apply({
        id: EventId.make(`request:tool-overrides:${status}`),
        type: "runtime-request.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: RuntimeRequestId.make("tool-overrides"),
          nodeId: NodeId.make("node:tool-overrides"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "command",
          status,
          responseCapability: {
            type: "live",
            providerSessionId: sessionId,
            supportsFeedback: false,
          },
          createdAt: now,
          resolvedAt: status === "resolved" ? now : null,
        },
      });
    const setOverrides = (commandId: CommandId) =>
      orchestrator.dispatch({
        type: "thread.tool-overrides.set",
        commandId,
        threadId,
        toolOverrides: { mcpServers: { github: true } },
      });

    yield* request("pending");
    const busy = CommandId.make("tool-overrides:busy");
    assert.isTrue(Result.isFailure(yield* setOverrides(busy).pipe(Effect.result)));
    assert.deepEqual(yield* outbox.listByCommandId(busy), []);

    yield* request("resolved");
    const changed = CommandId.make("tool-overrides:changed");
    yield* setOverrides(changed);
    assert.deepEqual((yield* projections.getThreadProjection(threadId)).thread.toolOverrides, {
      mcpServers: { github: true },
    });
    assert.deepEqual(
      (yield* outbox.listByCommandId(changed)).map((effect) => effect.request),
      [{ type: "provider-session.detach", providerSessionId: sessionId, detail: "Tools changed." }],
    );
    // The same switches again leave the session alone.
    const unchanged = CommandId.make("tool-overrides:unchanged");
    yield* setOverrides(unchanged);
    assert.deepEqual(yield* outbox.listByCommandId(unchanged), []);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("marks a never-visited thread's first completion unread", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:completion-watermark");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-completion-watermark"),
      threadId,
      projectId: ProjectId.make("project:completion-watermark"),
      title: "Background task",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    assert.isNull((yield* projections.getThreadShell(threadId))?.lastVisitedAt);
    const dispatch = (id: string) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        threadId,
        messageId: MessageId.make(id),
        text: "Run in the background",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "agent",
        creationSource: "mcp",
      });
    yield* TestClock.adjust("1 second");
    const dispatchedAt = yield* DateTime.now;
    yield* dispatch("first-completion-watermark");
    yield* orchestrator.dispatch({
      type: "run.interrupt",
      commandId: CommandId.make("interrupt-completion-watermark"),
      threadId,
      runId: (yield* projections.getThreadProjection(threadId)).runs[0]!.id,
    });
    // The run ends in the dispatch's millisecond and must still be unread.
    const ended = yield* projections.getThreadShell(threadId);
    assert.ok(ended?.lastVisitedAt && ended.latestRunCompletedAt);
    assert.equal(
      DateTime.toEpochMillis(ended.lastVisitedAt),
      DateTime.toEpochMillis(dispatchedAt) - 1,
    );
    assert.isAbove(
      DateTime.toEpochMillis(ended.latestRunCompletedAt),
      DateTime.toEpochMillis(ended.lastVisitedAt),
    );

    yield* TestClock.adjust("1 second");
    yield* dispatch("second-completion-watermark");
    assert.deepEqual(
      (yield* projections.getThreadShell(threadId))?.lastVisitedAt,
      ended.lastVisitedAt,
    );
  }).pipe(Effect.provide(layerTest)),
);

const completeAndSnoozeThread = Effect.fn("test.completeAndSnoozeThread")(function* (
  name: string,
  snoozeMinutes: number,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make(`thread:${name}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create-${name}`),
    threadId,
    projectId: ProjectId.make(`project:${name}`),
    title: "Snoozed completion",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`dispatch-${name}`),
    threadId,
    messageId: MessageId.make(`dispatch-${name}`),
    text: "Run in the background",
    attachments: [],
    dispatchMode: { type: "defer_start" },
    createdBy: "agent",
    creationSource: "mcp",
  });
  yield* orchestrator.dispatch({
    type: "run.interrupt",
    commandId: CommandId.make(`interrupt-${name}`),
    threadId,
    runId: (yield* projections.getThreadProjection(threadId)).runs[0]!.id,
  });
  const completedAt = (yield* projections.getThreadProjection(threadId)).runs.at(-1)?.completedAt;
  assert.ok(completedAt);
  yield* TestClock.adjust("1 second");
  const snoozedUntil = DateTime.add(yield* DateTime.now, { minutes: snoozeMinutes });
  yield* orchestrator.dispatch({
    type: "thread.snooze",
    commandId: CommandId.make(`snooze-${name}`),
    threadId,
    snoozedUntil: DateTime.formatIso(snoozedUntil),
  });
  return { threadId, completedAt, snoozedUntil };
});

it.effect("mark unread leaves a future snooze untouched", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { threadId, completedAt } = yield* completeAndSnoozeThread(
      "mark-unread-future-snooze",
      60,
    );
    yield* TestClock.adjust("1 minute");
    yield* orchestrator.dispatch({
      type: "thread.visit",
      commandId: CommandId.make("visit-snoozed"),
      threadId,
      visitedAt: DateTime.formatIso(yield* DateTime.now),
    });
    const visited = yield* projections.getThread(threadId);
    assert.isNotNull(visited.snoozedUntil);

    yield* orchestrator.dispatch({
      type: "thread.mark-unread",
      commandId: CommandId.make("mark-unread-future-snooze"),
      threadId,
    });
    assert.deepEqual(yield* projections.getThread(threadId), {
      ...visited,
      lastVisitedAt: DateTime.subtract(completedAt, { milliseconds: 1 }),
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "dispatches metadata, queue resume and request controls without hydrating unrelated history",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("thread:control-dispatch");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-control"),
        threadId,
        projectId: ProjectId.make("project:control-dispatch"),
        title: "Before",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      for (const enabled of [false, true]) {
        yield* orchestrator.dispatch({
          type: "thread.auto-settle.set",
          commandId: CommandId.make(`auto-settle-${enabled}`),
          threadId,
          enabled,
        });
        const updated = yield* projections.getThreadProjection(threadId);
        assert.equal(updated.thread.autoSettleDisabledAt == null, enabled);
        const shell = yield* projections.getThreadShell(threadId);
        assert.ok(shell);
        assert.equal(shell.autoSettleDisabledAt == null, enabled);
      }
      yield* sql`INSERT INTO orchestration_v2_projection_messages
      (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
      VALUES ('obsolete', ${threadId}, NULL, NULL, 'assistant', 0, ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      assert.equal((yield* Effect.exit(projections.getThreadProjection(threadId)))._tag, "Failure");
      yield* sql`UPDATE orchestration_v2_projection_messages SET role = 'user' WHERE message_id = 'obsolete'`;
      yield* orchestrator.dispatch({
        type: "queue.resume",
        commandId: CommandId.make("resume-empty-queue"),
        threadId,
      });
      yield* sql`UPDATE orchestration_v2_projection_messages SET role = 'assistant' WHERE message_id = 'obsolete'`;
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("rename-control"),
        threadId,
        title: "After",
      });
      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make("mode-control"),
        threadId,
        runtimeMode: "approval-required",
      });
      yield* orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("model-control"),
        threadId,
        modelSelection: { ...modelSelection, model: "gpt-6" },
      });
      const sessionId = ProviderSessionId.make("session:control-dispatch");
      yield* projections.apply({
        id: EventId.make("attach-control"),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: "gpt-6",
          capabilities: CodexProviderCapabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      for (const mode of ["live", "message"] as const) {
        const requestId = RuntimeRequestId.make(`request:${mode}`);
        yield* projections.apply({
          id: EventId.make(`request:${mode}`),
          type: "runtime-request.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: requestId,
            nodeId: NodeId.make(`node:${mode}`),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input",
            status: "pending",
            responseCapability:
              mode === "live"
                ? { type: "live", providerSessionId: sessionId }
                : { type: "message" },
            createdAt: now,
            resolvedAt: null,
          },
        });
        const nodeId = NodeId.make(`node:${mode}`);
        yield* projections.apply({
          id: EventId.make(`node:${mode}`),
          type: "node.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: nodeId,
            threadId,
            runId: null,
            parentNodeId: null,
            rootNodeId: nodeId,
            kind: "user_input_request",
            status: "waiting",
            countsForRun: false,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: requestId,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        });
        yield* projections.apply({
          id: EventId.make(`item:${mode}`),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`item:${mode}`),
            threadId,
            runId: null,
            nodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: mode === "live" ? 1 : 2,
            status: "waiting",
            title: null,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            type: "user_input_request",
            requestId,
            // "invalid" keeps the value checks below from failing on the key instead.
            questions: ["text", "list", "codex", "invalid"].map((id) => ({
              id,
              header: id,
              question: id,
              options: [],
            })),
          },
        });
        const answers = { text: "Blue", list: ["Red"], codex: { answers: ["Green"] } };
        const normalizedAnswers = { ...answers, codex: ["Green"] };
        if (mode === "live") {
          const pending = yield* projections.getRuntimeResponseContext(threadId, requestId);
          const sequence = yield* orchestrator.getThreadEventSequence(threadId);
          for (const [index, value] of [
            null,
            42,
            { choice: "Blue" },
            ["Blue", 42],
            { answers: [42] },
          ].entries()) {
            const commandId = CommandId.make(`invalid-answer:${index}`);
            const result = yield* orchestrator
              .dispatch({
                type: "runtime-request.respond",
                commandId,
                threadId,
                requestId,
                answers: { ...answers, invalid: value },
              })
              .pipe(Effect.result);
            assert.isTrue(Result.isFailure(result));
            assert.deepEqual(
              yield* projections.getRuntimeResponseContext(threadId, requestId),
              pending,
            );
            assert.equal(yield* orchestrator.getThreadEventSequence(threadId), sequence);
            assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
          }
        }
        if (mode === "live") {
          yield* orchestrator.dispatch({
            type: "thread.snooze",
            commandId: CommandId.make("snooze-live-control"),
            threadId,
            snoozedUntil: "2099-07-25T09:00:00.000Z",
          });
        }
        yield* orchestrator.dispatch(
          mode === "live"
            ? {
                type: "runtime-request.respond",
                commandId: CommandId.make(`respond:${mode}`),
                threadId,
                requestId,
                answers,
              }
            : {
                type: "thread.user-input.dismiss",
                commandId: CommandId.make(`respond:${mode}`),
                threadId,
                requestId,
              },
        );
        assert.equal(
          (yield* projections.getRuntimeRequest(threadId, requestId))?.status,
          "resolved",
        );
        const response = yield* projections.getRuntimeResponseContext(threadId, requestId);
        assert.equal(response.node?.status, mode === "live" ? "completed" : "cancelled");
        assert.equal(response.item?.status, mode === "live" ? "completed" : "cancelled");
        if (mode === "live") {
          assert.isNull((yield* projections.getThread(threadId)).snoozedUntil);
          assert.isNull((yield* projections.getThread(threadId)).snoozedAt);
          assert.deepEqual(response.request?.answers, normalizedAnswers);
          assert.equal(response.item?.type, "user_input_request");
          if (response.item?.type === "user_input_request") {
            assert.deepEqual(response.item.questionAnswer?.answers, normalizedAnswers);
          }
          const effects = yield* outbox.listByCommandId(CommandId.make(`respond:${mode}`));
          assert.deepEqual(
            effects.map((effect) => effect.request),
            [
              {
                type: "runtime-request.respond",
                providerSessionId: sessionId,
                requestId,
                answers: normalizedAnswers,
              },
            ],
          );
        }
      }
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("workspace-control"),
        threadId,
        worktreePath: "/new-repo",
      });
      const thread = yield* projections.getThread(threadId);
      assert.equal(thread.title, "After");
      assert.equal(thread.modelSelection.model, "gpt-6");
      assert.equal(thread.runtimeMode, "approval-required");
      assert.deepEqual(
        (yield* projections.getThreadProviderContext(threadId)).providerSessions,
        [],
      );
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
          type, status, ordinal, updated_at, payload_json)
        VALUES ('obsolete-output', ${threadId}, NULL, NULL, NULL, NULL,
          'command_execution', 'completed', 900, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_plans
        (plan_id, thread_id, run_id, node_id, kind, status, payload_json)
        VALUES ('obsolete-plan', ${threadId}, NULL, 'old-node', 'proposed', 'completed', '{"obsolete":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_context_handoffs
        (context_handoff_id, thread_id, target_run_id, to_provider_thread_id, strategy, status, updated_at, payload_json)
        VALUES ('obsolete-handoff', ${threadId}, 'old-run', 'old-provider-thread', 'full_thread_summary', 'ready', ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      for (const status of [
        "resolved_native",
        "resolved_portable",
        "failed",
        "consumed",
        "superseded",
      ]) {
        yield* sql`INSERT INTO orchestration_v2_projection_context_transfers
          (context_transfer_id, source_thread_id, target_thread_id, target_run_id,
            type, status, updated_at, payload_json)
          VALUES (${`obsolete-transfer:${status}`}, 'old-source', ${threadId}, NULL,
            'merge_back', ${status}, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      }
      assert.equal(
        (yield* Effect.exit(projections.getThreadRecords(threadId, ["contextTransfers"])))._tag,
        "Failure",
      );
      // A delegated task that ended and handed its result over.
      yield* sql`INSERT INTO orchestration_v2_projection_subagents
        (subagent_id, thread_id, run_id, parent_node_id, provider, provider_thread_id,
          child_thread_id, origin, status, updated_at, payload_json, completion_delivery_state)
        VALUES ('obsolete-task', ${threadId}, 'old-run', 'old-node', 'codex', 'obsolete-task-thread',
          'old-child', 'app_owned', 'completed', ${DateTime.formatIso(now)}, '{"obsolete":true}',
          'delivered')`;
      yield* sql`INSERT INTO orchestration_v2_projection_nodes
        (node_id, thread_id, run_id, root_node_id, kind, status, payload_json)
        VALUES ('obsolete-task', ${threadId}, 'old-run', 'old-node', 'subagent', 'completed',
          '{"obsolete":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_provider_threads
        (provider_thread_id, thread_id, provider, status, updated_at, payload_json)
        VALUES ('obsolete-task-thread', 'old-child', 'codex', 'idle', ${DateTime.formatIso(now)},
          '{"obsolete":true}')`;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("dispatch-with-old-history"),
        threadId,
        messageId: MessageId.make("fresh-input"),
        text: "Continue",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      const fresh = yield* projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["user_message"],
      });
      assert.isAbove(fresh.turnItems.at(-1)!.ordinal, 900);
      // Archive and deletion read transfer history to find side chats.
      yield* sql`DELETE FROM orchestration_v2_projection_context_transfers
        WHERE target_thread_id = ${threadId}`;
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("archive-with-old-history"),
        threadId,
      });
      // Deletion still reads the thread's tasks.
      yield* sql`DELETE FROM orchestration_v2_projection_subagents
        WHERE subagent_id = 'obsolete-task'`;
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("delete-with-old-history"),
        threadId,
      });
      assert.isNotNull((yield* projections.getThread(threadId)).deletedAt);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("implements a proposed plan that the command projection leaves out", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:implement-plan");
    const planId = PlanId.make("plan:implement-plan");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-implement-plan"),
      threadId,
      projectId: ProjectId.make("project:implement-plan"),
      title: "Plan",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "plan",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("plan:implement-plan"),
      type: "plan.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: planId,
        threadId,
        runId: null,
        nodeId: NodeId.make("node:implement-plan"),
        kind: "proposed_plan",
        status: "active",
        markdown: "# Plan\n\n1. Do the thing.",
      },
    });

    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("implement-plan"),
      threadId,
      messageId: MessageId.make("implement-plan-input"),
      text: "Implement the plan.",
      attachments: [],
      sourcePlanRef: { threadId, planId },
      dispatchMode: { type: "defer_start" },
      createdBy: "user",
      creationSource: "web",
    });

    assert.equal((yield* projections.getPlan(threadId, planId))?.status, "completed");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("settles only the stopped run's background work, once", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:settle-binding");
    const providerThreadId = ProviderThreadId.make("provider-thread:settle-binding");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-settle-binding"),
      threadId,
      projectId: ProjectId.make("project:settle-binding"),
      title: "Settle binding",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("settle-binding:provider-thread"),
      type: "provider-thread.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: providerThreadId,
        driver: adapter.driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 2,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    });
    const commandItem = (ordinal: number) => TurnItemId.make(`turn-item:settle-binding:${ordinal}`);
    for (const ordinal of [1, 2]) {
      const runId = RunId.make(`run:settle-binding:${ordinal}`);
      const attemptId = RunAttemptId.make(`attempt:settle-binding:${ordinal}`);
      const nodeId = NodeId.make(`node:settle-binding:${ordinal}`);
      const providerTurnId = ProviderTurnId.make(`provider-turn:settle-binding:${ordinal}`);
      yield* projections.apply({
        id: EventId.make(`settle-binding:run:${ordinal}`),
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: MessageId.make(`message:settle-binding:${ordinal}`),
          rootNodeId: nodeId,
          activeAttemptId: attemptId,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:attempt:${ordinal}`),
        type: "run-attempt.created",
        threadId,
        occurredAt: now,
        payload: {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId: instanceId,
          providerThreadId,
          providerTurnId,
          reason: "initial",
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:turn:${ordinal}`),
        type: "provider-turn.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: providerTurnId,
          providerThreadId,
          nodeId,
          runAttemptId: attemptId,
          nativeTurnRef: null,
          ordinal,
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:item:${ordinal}`),
        type: "turn-item.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: commandItem(ordinal),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: ordinal * 10,
          status: "running",
          title: `Background command ${ordinal}`,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "command_execution",
          input: `sleep ${ordinal}`,
        },
      });
    }
    const itemStatuses = Effect.map(projections.getThreadProjection(threadId), (projection) =>
      projection.turnItems
        .flatMap((item) => (item.type === "command_execution" ? [`${item.id}:${item.status}`] : []))
        .toSorted(),
    );
    const settle = {
      type: "thread.background-work.settle",
      commandId: CommandId.make("stop-run-1:background-work-settled"),
      threadId,
      providerThreadId,
      providerTurnId: ProviderTurnId.make("provider-turn:settle-binding:1"),
    } as const;
    yield* orchestrator.dispatch(settle);
    assert.deepEqual(yield* itemStatuses, [
      `${commandItem(1)}:interrupted`,
      `${commandItem(2)}:running`,
    ]);

    const emptySettle = {
      ...settle,
      commandId: CommandId.make("stop-run-1-again:background-work-settled"),
    };
    const first = yield* orchestrator.dispatch(emptySettle);
    assert.lengthOf(first.storedEvents, 0);
    yield* projections.apply({
      id: EventId.make("settle-binding:item:late"),
      type: "turn-item.updated",
      threadId,
      runId: RunId.make("run:settle-binding:1"),
      occurredAt: now,
      payload: {
        id: commandItem(3),
        threadId,
        runId: RunId.make("run:settle-binding:1"),
        nodeId: NodeId.make("node:settle-binding:1"),
        providerThreadId,
        providerTurnId: ProviderTurnId.make("provider-turn:settle-binding:1"),
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 30,
        status: "running",
        title: "Late background command",
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "command_execution",
        input: "sleep 3",
      },
    });
    const replayed = yield* orchestrator.dispatch(emptySettle);
    assert.lengthOf(replayed.storedEvents, 0);
    assert.deepEqual(yield* itemStatuses, [
      `${commandItem(1)}:interrupted`,
      `${commandItem(2)}:running`,
      `${commandItem(3)}:running`,
    ]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "wakes the parent once when its delegated task asks a question, and #551/AC-4 a follow-up keeps the child's title",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const reactor = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
      const parentThreadId = ThreadId.make("thread:question-parent");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-question-parent"),
        threadId: parentThreadId,
        projectId: ProjectId.make("project:question"),
        title: "Parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("start-question-parent"),
        threadId: parentThreadId,
        messageId: MessageId.make("message:question-parent"),
        text: "Delegate the research",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const parentRun = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;
      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("delegate-question-task"),
        parentThreadId,
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId!,
        task: "Research the sources",
        completionWake: "settled_only",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const task = (yield* projections.getThreadProjection(parentThreadId)).subagents[0]!;
      // with no caller title the name comes from the task, not the parent's title.
      assert.equal(
        (yield* projections.getThreadShell(task.childThreadId!))?.title,
        "Research the sources",
      );
      const childRun = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"]))
        .runs[0]!;
      const now = yield* DateTime.now;
      const requestEvent = (
        eventId: string,
        requestId: string,
        responseCapability: "live" | "message" = "message",
        kind: "user_input" | "command" = "user_input",
        run = childRun,
      ) =>
        ({
          id: EventId.make(eventId),
          type: "runtime-request.updated",
          threadId: task.childThreadId!,
          runId: run.id,
          occurredAt: now,
          payload: {
            id: RuntimeRequestId.make(requestId),
            nodeId: run.rootNodeId!,
            providerTurnId: null,
            nativeRequestRef: null,
            kind,
            status: "pending",
            responseCapability:
              responseCapability === "live"
                ? { type: "live", providerSessionId: ProviderSessionId.make("session:question") }
                : { type: "message" },
            createdAt: now,
            resolvedAt: null,
          },
        }) satisfies OrchestrationV2DomainEvent;
      const question = requestEvent("event:question", "request:question", "live");
      const asyncQuestion = requestEvent("event:async-question", "request:async-question");
      const answered = requestEvent("event:answered", "request:answered", "live");
      const approval = requestEvent("event:approval", "request:approval", "message", "command");
      const eventSink = yield* EventSink.EventSinkV2;
      yield* eventSink.write({
        events: [question, asyncQuestion, answered, approval],
      });

      yield* reactor.handle(question);
      assert.isFalse(
        (yield* projections.getThreadProjection(parentThreadId)).messages.some(
          (message) => message.notification !== undefined,
        ),
      );
      yield* reactor.handle(asyncQuestion);
      assert.equal(
        (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
          (message) => message.notification !== undefined,
        ).length,
        1,
      );
      yield* reactor.handle(asyncQuestion);
      yield* reactor.handle(answered);
      yield* eventSink.write({
        events: [
          {
            ...answered,
            id: EventId.make("event:answered-resolved"),
            payload: { ...answered.payload, status: "resolved", resolvedAt: now },
          },
        ],
      });
      yield* reactor.handle(answered);
      yield* reactor.handle(approval);

      const wakes = (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      );
      assert.include(wakes[0]?.text, "asked a question and is still working");
      assert.deepEqual(
        wakes.map((message) => message.notification),
        [
          {
            source: {
              kind: "delegated_task",
              taskIds: [task.id],
              childThreadId: task.childThreadId!,
            },
            outcome: "updated",
            summary: 'Delegated task "Research the sources" has a question',
          },
        ],
      );

      const wakeRun = (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
        (run) => run.userMessageId === wakes[0]!.id,
      )!;
      assert.equal(wakeRun.status, "queued");
      const resolved = {
        ...asyncQuestion,
        id: EventId.make("event:question-resolved"),
        payload: { ...asyncQuestion.payload, status: "resolved" as const, resolvedAt: now },
      };
      yield* eventSink.write({ events: [resolved] });
      yield* reactor.handle(resolved);
      assert.equal(
        (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
          (run) => run.id === wakeRun.id,
        )?.status,
        "cancelled",
      );
      const parentCompleted = {
        id: EventId.make("event:question-parent-completed"),
        type: "run.updated",
        threadId: parentThreadId,
        runId: parentRun.id,
        occurredAt: now,
        payload: { ...parentRun, status: "completed", completedAt: now },
      } satisfies OrchestrationV2DomainEvent;
      for (const status of [
        "preparing",
        "starting",
        "running",
        "queued",
        "cancelled",
        "rolled_back",
        "interrupted",
      ] as const) {
        yield* reactor.handle({ ...parentCompleted, payload: { ...parentRun, status } });
      }
      assert.equal(
        (yield* projections.getThreadRecords(parentThreadId, ["messages"])).messages.length,
        2,
      );
      yield* eventSink.write({ events: [parentCompleted] });
      for (const state of ["disposed", "pending"] as const) {
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`event:question-task-${state}`),
              type: "subagent.updated",
              threadId: parentThreadId,
              occurredAt: now,
              payload: {
                ...task,
                // The child's question can reach the store before the task leaves idle.
                status: "idle",
                completionDelivery: { state, observedByRunId: null },
              },
            },
          ],
        });
        yield* reactor.handle(parentCompleted);
        if (state === "disposed") {
          assert.equal(
            (yield* projections.getThreadRecords(parentThreadId, ["messages"])).messages.length,
            2,
          );
        }
      }
      yield* reactor.handle(parentCompleted);
      const caughtUp = (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      );
      assert.equal(caughtUp.length, 2);
      assert.equal(
        caughtUp.filter((message) => message.text.includes(`requestId ${question.payload.id}.`))
          .length,
        1,
      );
      assert.include(caughtUp[1]?.text, "is blocked on a question");
      assert.isFalse(
        caughtUp.some((message) => message.text.includes(`requestId ${answered.payload.id}.`)),
      );
      yield* reactor.handle(question);
      assert.equal(
        (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
          (message) => message.notification !== undefined,
        ).length,
        2,
      );
      const terminalQuestion = requestEvent(
        "event:terminal-question",
        "request:terminal-question",
        "live",
      );
      yield* eventSink.write({ events: [terminalQuestion] });
      yield* reactor.handle(terminalQuestion);
      assert.equal(
        (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
          (message) => message.notification !== undefined,
        ).length,
        3,
      );
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:question-parent-running-again"),
            type: "run.updated",
            threadId: parentThreadId,
            runId: parentRun.id,
            occurredAt: now,
            payload: { ...parentRun, status: "running", completedAt: null },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "delegated_task.wake-policy",
        commandId: CommandId.make("terminal-question-wait-ended"),
        parentThreadId,
        taskId: task.id,
        completionWake: "always",
      });
      const upgradedQuestion = requestEvent(
        "event:upgraded-question",
        "request:upgraded-question",
        "live",
      );
      yield* eventSink.write({ events: [upgradedQuestion] });
      yield* reactor.handle(upgradedQuestion);
      assert.equal(
        (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
          (message) => message.notification !== undefined,
        ).length,
        4,
      );
      const waitDelivered = requestEvent("event:wait-delivered", "request:wait-delivered", "live");
      const waitDeliveredParentCompleted = {
        ...parentCompleted,
        id: EventId.make("event:wait-delivered-parent-completed"),
      };
      yield* eventSink.write({ events: [waitDelivered, waitDeliveredParentCompleted] });
      yield* reactor.handle(waitDeliveredParentCompleted);
      assert.isFalse(
        (yield* projections.getThreadProjection(parentThreadId)).messages.some((message) =>
          message.text.includes(`requestId ${waitDelivered.payload.id}.`),
        ),
      );
      yield* eventSink.write({
        commandId: CommandId.make("command:runtime-reconcile:question-followup"),
        events: [
          {
            id: EventId.make("event:question-child-completed"),
            type: "run.updated",
            threadId: task.childThreadId!,
            occurredAt: now,
            payload: { ...childRun, status: "completed", completedAt: now },
          },
          {
            id: EventId.make("event:question-task-completed"),
            type: "subagent.updated",
            threadId: parentThreadId,
            occurredAt: now,
            payload: {
              ...task,
              status: "completed",
              result: "Sources researched.",
              completedAt: now,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("question-followup"),
        threadId: task.childThreadId!,
        messageId: MessageId.make("message:question-followup"),
        text: "Check the sources again",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const followup = (yield* projections.getThreadRecords(task.childThreadId!, [
        "runs",
      ])).runs.find((run) => run.userMessageId === "message:question-followup")!;
      assert.isDefined(followup.delegatedTaskId);
      assert.notEqual(followup.delegatedTaskId, task.id);
      // a follow-up starts a task on the same child, so it keeps the title already
      // validated and never takes the follow-up message as its name.
      const childTitle = (yield* projections.getThreadProjection(task.childThreadId!)).thread.title;
      const followupTask = (yield* projections.getThreadRecords(parentThreadId, ["subagents"], {
        subagentIds: [followup.delegatedTaskId!],
      })).subagents.find((subagent) => subagent.id === followup.delegatedTaskId)!;
      assert.strictEqual(followupTask.title, childTitle);
      assert.notInclude(childTitle, "Check the sources again");
      assert.notInclude(followupTask.title ?? "", "Check the sources again");
      const followupQuestion = requestEvent(
        "event:followup-question",
        "request:followup-question",
        "live",
        "user_input",
        followup,
      );
      yield* eventSink.write({ events: [followupQuestion] });
      yield* reactor.handle(followupQuestion);
      const followupWake = (yield* projections.getThreadRecords(parentThreadId, [
        "messages",
      ])).messages.find((message) =>
        message.text.includes(`requestId ${followupQuestion.payload.id}`),
      )!;
      assert.deepEqual(followupWake.notification?.source, {
        kind: "delegated_task",
        taskIds: [followup.delegatedTaskId],
        childThreadId: task.childThreadId!,
      });
    }).pipe(Effect.provide(DelegatedTaskQuestionReactor.layer.pipe(Layer.provideMerge(layerTest)))),
);

it.effect.each([false])("drops a stale question wake (missed terminal event: %s)", (missedEvent) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const reactor = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
    const eventSink = yield* EventSink.EventSinkV2;
    const parentThreadId = ThreadId.make("thread:stale-question-parent");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-stale-question-parent"),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:stale-question"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-stale-question-parent"),
      threadId: parentThreadId,
      messageId: MessageId.make("message:stale-question-parent"),
      text: "Delegate the proof",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parentRun = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate-stale-question-task"),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Capture the proof",
      completionWake: "settled_only",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const task = (yield* projections.getThreadProjection(parentThreadId)).subagents[0]!;
    const childRun = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"])).runs[0]!;
    const now = yield* DateTime.now;
    const question = {
      id: EventId.make("event:stale-question"),
      type: "runtime-request.updated",
      threadId: task.childThreadId!,
      runId: childRun.id,
      occurredAt: now,
      payload: {
        id: RuntimeRequestId.make("request:stale-question"),
        nodeId: childRun.rootNodeId!,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "message" },
        createdAt: now,
        resolvedAt: null,
      },
    } satisfies OrchestrationV2DomainEvent;
    yield* eventSink.write({ events: [question] });
    yield* reactor.handle(question);
    const wake = (yield* projections.getThreadRecords(parentThreadId, ["messages"])).messages.find(
      (message) => message.notification !== undefined,
    )!;
    const wakeRun = () =>
      projections
        .getThreadRecords(parentThreadId, ["runs"])
        .pipe(Effect.map(({ runs }) => runs.find((run) => run.userMessageId === wake.id)));
    assert.equal((yield* wakeRun())?.status, "queued");

    // The child finishes without ever resolving its message-capability question.
    const childCompleted = {
      id: EventId.make("event:stale-question-child-completed"),
      type: "run.updated",
      threadId: task.childThreadId!,
      runId: childRun.id,
      occurredAt: now,
      payload: { ...childRun, status: "completed", completedAt: now },
    } satisfies OrchestrationV2DomainEvent;
    const taskCompleted = {
      id: EventId.make("event:stale-question-task-completed"),
      type: "subagent.updated",
      threadId: parentThreadId,
      occurredAt: now,
      payload: { ...task, status: "completed", result: "Proof captured.", completedAt: now },
    } satisfies OrchestrationV2DomainEvent;
    yield* eventSink.write({
      commandId: CommandId.make("command:runtime-reconcile:stale-question"),
      events: [childCompleted, taskCompleted],
    });
    yield* reactor.handle(childCompleted);
    if (missedEvent) {
      // An acknowledged result drops the task from the parent's command projection.
      yield* orchestrator.dispatch({
        type: "delegated_task.completion-delivery.acknowledge",
        commandId: CommandId.make("ack-stale-question-task"),
        parentThreadId,
        taskId: task.id,
        observedByRunId: parentRun.id,
      });
      // Persisted terminal state can predate the reactor subscription after restart.
      yield* projections.apply({
        id: EventId.make("event:stale-question-parent-finished"),
        type: "run.updated",
        threadId: parentThreadId,
        occurredAt: now,
        payload: { ...parentRun, status: "completed", completedAt: now },
      });
      yield* orchestrator.dispatch({
        type: "queue.resume",
        commandId: CommandId.make("resume-stale-question"),
        threadId: parentThreadId,
      });
    } else {
      yield* reactor.handle(taskCompleted);
    }
    assert.equal((yield* wakeRun())?.status, "cancelled");
    if (missedEvent) {
      const before = (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.length;
      const delayedQuestion = {
        ...question,
        id: EventId.make("event:delayed-question"),
        payload: { ...question.payload, id: RuntimeRequestId.make("request:delayed-question") },
      };
      yield* eventSink.write({ events: [delayedQuestion] });
      yield* reactor.handle(delayedQuestion);
      // A stale delivery is accepted without starting work, not rejected.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("stale-question-redelivery"),
        threadId: parentThreadId,
        messageId: MessageId.make("message:stale-question-redelivery"),
        text: "Answer the delegated question",
        notification: {
          source: {
            kind: "delegated_task",
            taskIds: [task.id],
            childThreadId: task.childThreadId!,
          },
          outcome: "updated",
          summary: "Delegated task has a question",
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
      assert.equal(
        (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.length,
        before,
      );
      return;
    }

    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("stale-question-followup"),
      threadId: task.childThreadId!,
      messageId: MessageId.make("message:stale-question-followup"),
      text: "Capture another proof",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const followup = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"])).runs.find(
      (run) => run.userMessageId === "message:stale-question-followup",
    )!;
    const followupQuestion = {
      ...question,
      id: EventId.make("event:stale-question-followup"),
      runId: followup.id,
      payload: {
        ...question.payload,
        id: RuntimeRequestId.make("request:stale-question-followup"),
        nodeId: followup.rootNodeId!,
      },
    };
    yield* eventSink.write({ events: [followupQuestion] });
    yield* reactor.handle(followupQuestion);
    const followupWake = (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
      (run) =>
        run.userMessageId ===
        `message:delegated-task-question:${parentThreadId}:${followupQuestion.payload.id}`,
    )!;
    assert.equal(followupWake.status, "queued");
    yield* reactor.handle(taskCompleted);
    assert.equal(
      (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
        (run) => run.id === followupWake.id,
      )?.status,
      "queued",
    );
    yield* projections.apply({
      id: EventId.make("event:followup-question-parent-finished"),
      type: "run.updated",
      threadId: parentThreadId,
      occurredAt: now,
      payload: { ...parentRun, status: "completed", completedAt: now },
    });
    yield* orchestrator.dispatch({
      type: "queue.resume",
      commandId: CommandId.make("resume-followup-question"),
      threadId: parentThreadId,
    });
    assert.equal(
      (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
        (run) => run.id === followupWake.id,
      )?.status,
      "starting",
    );
  }).pipe(Effect.provide(DelegatedTaskQuestionReactor.layer.pipe(Layer.provideMerge(layerTest)))),
);

it.effect("an answered question reads only the parent's queued runs", () => {
  const parentThreadId = ThreadId.make("thread:answered-question-parent");
  const decodedParentRuns: Array<OrchestrationV2Run["status"]> = [];
  const layer = makeTestLayer((store) => ({
    ...store,
    getThreadRecords: (threadId, parts, filter) =>
      store.getThreadRecords(threadId, parts, filter).pipe(
        Effect.tap((records) =>
          Effect.sync(() => {
            if (threadId === parentThreadId && "runs" in records) {
              const { runs } = records as ProjectionStore.ProjectionRecords<"runs">;
              decodedParentRuns.push(...runs.map((run) => run.status));
            }
          }),
        ),
      ),
  }));
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const reactor = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
    const eventSink = yield* EventSink.EventSinkV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-answered-question-parent"),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:answered-question"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-answered-question-parent"),
      threadId: parentThreadId,
      messageId: MessageId.make("message:answered-question-parent"),
      text: "Delegate the proof",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parentRun = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate-answered-question-task"),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Capture the proof",
      completionWake: "settled_only",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const task = (yield* projections.getThreadProjection(parentThreadId)).subagents[0]!;
    const childRun = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"])).runs[0]!;
    const now = yield* DateTime.now;
    const question = {
      id: EventId.make("event:answered-question"),
      type: "runtime-request.updated",
      threadId: task.childThreadId!,
      runId: childRun.id,
      occurredAt: now,
      payload: {
        id: RuntimeRequestId.make("request:answered-question"),
        nodeId: childRun.rootNodeId!,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "message" },
        createdAt: now,
        resolvedAt: null,
      },
    } satisfies OrchestrationV2DomainEvent;
    yield* eventSink.write({ events: [question] });
    yield* reactor.handle(question);
    // A question answered before it ever woke the parent has nothing queued to cancel.
    const resolved = {
      ...question,
      id: EventId.make("event:answered-question-resolved"),
      payload: {
        ...question.payload,
        id: RuntimeRequestId.make("request:answered-before-wake"),
        status: "resolved" as const,
        resolvedAt: now,
      },
    };
    yield* eventSink.write({ events: [resolved] });

    decodedParentRuns.length = 0;
    yield* reactor.handle(resolved);
    assert.deepEqual(
      decodedParentRuns.filter((status) => status !== "queued"),
      [],
    );
  }).pipe(Effect.provide(DelegatedTaskQuestionReactor.layer.pipe(Layer.provideMerge(layer))));
});

it.effect.each(["after deletion"] as const)(
  "preserves distinct provider-thread records when importing the same native session %s",
  (scenario) =>
    Effect.gen(function* () {
      const firstRead = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const original = ThreadId.make("thread:native-import-original");
      const testLayer =
        scenario === "after deletion"
          ? layerTest
          : makeTestLayer((store) => ({
              ...store,
              hasProviderThread: (threadId, providerThreadId) =>
                store
                  .hasProviderThread(threadId, providerThreadId)
                  .pipe(
                    Effect.tap(() =>
                      threadId === original
                        ? Deferred.succeed(firstRead, undefined).pipe(
                            Effect.andThen(Deferred.await(releaseFirst)),
                          )
                        : Effect.void,
                    ),
                  ),
            }));
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const replacement = ThreadId.make("thread:native-import-replacement");
        const ref = {
          driver: adapter.driver,
          nativeId: "native-reimport",
          strength: "strong",
        } as const;
        const create = (threadId: ThreadId) =>
          orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`create:${threadId}`),
            threadId,
            projectId: ProjectId.make("project:native-reimport"),
            title: "Imported session",
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
            importedNativeThread: { ref },
          });

        let originalProviderThreadId: ProviderThreadId | undefined;
        if (scenario === "after deletion") {
          yield* create(original);
          const beforeDeletion = yield* projections.getThreadRecords(original, ["providerThreads"]);
          originalProviderThreadId = beforeDeletion.providerThreads[0]?.id;
          yield* orchestrator.dispatch({
            type: "thread.delete",
            commandId: CommandId.make("delete:native-import-original"),
            threadId: original,
          });
          yield* create(replacement);
        } else {
          const first = yield* create(original).pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(firstRead);
          const second = yield* create(replacement).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.succeed(releaseFirst, undefined);
          yield* Fiber.join(first);
          yield* Fiber.join(second);
        }

        const retained = yield* projections.getThreadRecords(original, ["providerThreads"]);
        const imported = yield* projections.getThreadRecords(replacement, ["providerThreads"]);
        assert.lengthOf(retained.providerThreads, 1);
        assert.lengthOf(imported.providerThreads, 1);
        if (scenario === "after deletion") {
          assert.equal(retained.providerThreads[0]?.id, originalProviderThreadId);
        }
        assert.equal(retained.thread.activeProviderThreadId, retained.providerThreads[0]?.id);
        assert.notEqual(imported.providerThreads[0]?.id, retained.providerThreads[0]?.id);
        assert.equal(imported.thread.activeProviderThreadId, imported.providerThreads[0]?.id);
        assert.deepEqual(imported.providerThreads[0]?.nativeThreadRef, ref);
      }).pipe(Effect.provide(testLayer));
    }),
);

it.effect.each([false])("rejects thread.create for an existing id (deleted: %s)", (deleted) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make(`thread:duplicate-create:${deleted}`);
    const create = {
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:duplicate-create"),
      title: "Original",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
      importedNativeThread: {
        ref: { driver: adapter.driver, nativeId: "native-original", strength: "strong" },
      },
    } as const;
    const failedSpans: Array<string> = [];
    const tracer = Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        const end = span.end.bind(span);
        span.end = (time, exit) => {
          end(time, exit);
          if (Exit.isFailure(exit)) failedSpans.push(span.name);
        };
        return span;
      },
    });
    yield* orchestrator.dispatch(create).pipe(Effect.withTracer(tracer));
    // The id check expects a miss; a failed span there reads as an error in Tempo.
    assert.deepEqual(failedSpans, []);
    if (deleted) {
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make(`delete:${threadId}`),
        threadId,
      });
    }
    const before = yield* projections.getThread(threadId);
    assert.isNotNull(before.activeProviderThreadId);
    assert.equal(before.deletedAt !== null, deleted);
    const sequence = yield* orchestrator.getThreadEventSequence(threadId);
    yield* TestClock.adjust("1 second");
    const duplicate = {
      ...create,
      commandId: CommandId.make(`duplicate:${threadId}`),
      title: "Replacement",
      importedNativeThread: undefined,
    };
    const outcome = yield* orchestrator.dispatch(duplicate).pipe(Effect.result);
    assert.ok(Result.isFailure(outcome), "duplicate create must be rejected");
    const refused = outcome.failure;
    assert.equal(refused._tag, "OrchestratorThreadAlreadyExistsError");
    assert.equal(refused.message, `Thread ${threadId} already exists. Use a new thread id.`);
    assert.deepEqual(yield* projections.getThread(threadId), before);
    assert.equal(yield* orchestrator.getThreadEventSequence(threadId), sequence);
    const retried = yield* orchestrator.dispatch(duplicate).pipe(Effect.flip);
    assert.equal(retried._tag, "OrchestratorCommandPreviouslyRejectedError");
    assert.include(retried.message, refused.message);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("records a new thread and delegates work without reading the parent's history", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const parentThreadId = ThreadId.make("thread:long-parent");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-long-parent"),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:long-parent"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-long-parent"),
      threadId: parentThreadId,
      messageId: MessageId.make("message:long-parent"),
      text: "Delegate the work",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parent = yield* projections.getThreadRecords(parentThreadId, [
      "runs",
      "attempts",
      "providerThreads",
    ]);
    const parentRun = parent.runs[0]!;
    const providerTurnId = ProviderTurnId.make("provider-turn:long-parent");
    const nativeRef = (nativeId: string) => ({
      driver: adapter.driver,
      nativeId,
      strength: "strong" as const,
    });
    for (const event of [
      {
        type: "provider-thread.updated",
        payload: { ...parent.providerThreads[0]!, nativeThreadRef: nativeRef("native:parent") },
      },
      // A steered run: its attempt points at a provider turn that another attempt started.
      {
        type: "provider-turn.updated",
        payload: {
          id: providerTurnId,
          providerThreadId: parentRun.providerThreadId!,
          nodeId: parentRun.rootNodeId!,
          runAttemptId: null,
          nativeTurnRef: nativeRef("native:parent:turn"),
          ordinal: 1,
          status: "running",
          startedAt: now,
          completedAt: null,
        },
      },
      { type: "run-attempt.updated", payload: { ...parent.attempts[0]!, providerTurnId } },
    ] as const) {
      yield* projections.apply({
        ...event,
        id: EventId.make(`event:long-parent:${event.type}`),
        threadId: parentThreadId,
        runId: parentRun.id,
        occurredAt: now,
      });
    }

    // Exclude the recovery work around these operations.
    const measuredSpans = [
      "orchestrationV2.dispatch.delegatedTaskRequest",
      "orchestrationV2.dispatch.createdThreadRecord",
      "Orchestrator.finalizeAppOwnedSubagent",
      "test.followUp",
    ];
    const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const recordStatements = Effect.provideService(
      Statement.CurrentTransformer,
      (statement, _make, _fiber, span) => {
        for (
          let parent = Option.some<Tracer.AnySpan>(span);
          Option.isSome(parent) && parent.value._tag === "Span";
          parent = parent.value.parent
        ) {
          if (measuredSpans.includes(parent.value.name)) {
            statements.push(statement.compile());
            break;
          }
        }
        return Effect.succeed(statement);
      },
    );
    yield* orchestrator
      .dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("delegate-long-parent"),
        parentThreadId,
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId!,
        task: "Do the work",
        completionWake: "always",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      })
      .pipe(recordStatements);
    const started = yield* projections.getThreadRecords(parentThreadId, ["subagents", "turnItems"]);
    const task = started.subagents[0]!;
    const childThreadId = task.childThreadId!;
    assert.equal(
      started.turnItems.find((item) => item.type === "subagent")?.providerTurnId,
      providerTurnId,
    );
    const child = yield* projections.getThreadRecords(childThreadId, ["runs", "contextTransfers"]);
    const spawnPoint = child.contextTransfers[0]?.sourcePoint;
    assert.deepEqual(
      [spawnPoint?.providerThreadRef, spawnPoint?.providerTurnRef],
      [nativeRef("native:parent"), nativeRef("native:parent:turn")],
    );
    const recorded = yield* orchestrator
      .dispatch({
        type: "thread.created.record",
        commandId: CommandId.make("record-created-thread"),
        parentThreadId,
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId!,
        targetThreadId: childThreadId,
        targetRunId: child.runs[0]!.id,
      })
      .pipe(recordStatements);
    assert.deepInclude(recorded.storedEvents[0]?.event.payload, {
      type: "thread_created",
      providerTurnId,
      targetRunId: child.runs[0]!.id,
    });

    // The run listener skips reconcile commands, so the recovery below finishes the task here.
    yield* eventSink.write({
      commandId: CommandId.make("command:runtime-reconcile:long-parent"),
      events: [
        {
          id: EventId.make("event:long-parent:child-completed"),
          type: "run.updated",
          threadId: childThreadId,
          runId: child.runs[0]!.id,
          occurredAt: now,
          payload: { ...child.runs[0]!, status: "completed", completedAt: now },
        },
      ],
    });
    yield* orchestrator.recoverDelegatedTasks.pipe(recordStatements);
    const finished = yield* projections.getThreadRecords(parentThreadId, [
      "subagents",
      "nodes",
      "turnItems",
      "runs",
    ]);
    assert.deepEqual(
      [
        finished.subagents[0]?.status,
        finished.subagents[0]?.completionDelivery?.state,
        finished.nodes.find((node) => node.id === task.id)?.status,
        finished.turnItems.find((item) => item.type === "subagent")?.status,
        finished.runs[0]?.delegatedCompletion?.delivery?.taskIds,
      ],
      ["completed", "claimed", "completed", "completed", [task.id]],
    );

    // A person's follow-up to the finished child binds a new task to the parent's running run.
    yield* orchestrator
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("follow-up-long-parent"),
        threadId: childThreadId,
        messageId: MessageId.make("message:long-parent:follow-up"),
        text: "One more thing",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(Effect.withSpan("test.followUp"), recordStatements);
    const followedUp = yield* projections.getThreadRecords(parentThreadId, [
      "subagents",
      "turnItems",
    ]);
    const followUp = followedUp.subagents.find((candidate) => candidate.id !== task.id);
    assert.deepEqual(
      [
        followUp?.runId,
        followedUp.turnItems.find(
          (item) => item.type === "subagent" && item.subagentId === followUp?.id,
        )?.providerTurnId,
      ],
      [parentRun.id, providerTurnId],
    );

    // SQLite VM steps must stay flat as parent history grows. Exclude the counts that number
    // the task and its wake, which walk one index.
    const copyPath = "file:/delegated-task-reads?vfs=memdb";
    using copy = new NodeSqlite.DatabaseSync(copyPath);
    yield* sql`VACUUM INTO ${copyPath}`;
    const reads = statements.filter(
      ([query]) => /^\s*(SELECT|WITH)\b/.test(query) && !query.includes("COUNT(*)"),
    );
    const readSteps = () =>
      reads.reduce((steps, [query, params]) => {
        const statement = copy.prepare(query);
        statement.all(...(params as ReadonlyArray<NodeSqlite.SQLInputValue>));
        return steps + statement.stat("vmStep");
      }, 0);
    const shortSteps = readSteps();
    assert.isAbove(shortSteps, 0);
    const addHistory = (table: string, key: string, renamed: ReadonlyArray<string> = []) => {
      const name = `orchestration_v2_projection_${table}`;
      const columns = copy
        .prepare(`SELECT name FROM pragma_table_info('${name}')`)
        .all()
        .map((column) => String(column.name));
      const values = columns.map((column) =>
        column === key || renamed.includes(column)
          ? `CASE WHEN ${column} = '${parentThreadId}' THEN ${column} ELSE ${column} || ':history:' || history.n END`
          : column === "ordinal"
            ? "ordinal + history.n"
            : column,
      );
      copy.exec(`WITH RECURSIVE history(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM history WHERE n < 300)
        INSERT INTO ${name} (${columns.join(", ")})
        SELECT ${values.join(", ")} FROM ${name}, history
        WHERE '${parentThreadId}' IN (${columns.filter((column) => column.endsWith("thread_id")).join(", ")})`);
    };
    addHistory("nodes", "node_id");
    addHistory("turn_items", "turn_item_id", ["node_id"]);
    addHistory("subagents", "subagent_id", ["child_thread_id"]);
    addHistory("context_transfers", "context_transfer_id", [
      "source_thread_id",
      "target_thread_id",
    ]);
    addHistory("runs", "run_id");
    // The history's runs have ended; only the parent's own run is still going.
    copy.exec(`UPDATE orchestration_v2_projection_runs
      SET status = 'completed', completed_at = requested_at WHERE run_id LIKE '%:history:%'`);
    addHistory("run_attempts", "attempt_id", ["run_id"]);
    addHistory("messages", "message_id");
    addHistory("provider_turns", "provider_turn_id", ["run_attempt_id"]);
    assert.isAtMost(readSteps(), shortSteps * 1.1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("replays a thread.create receipt without changing the thread", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:create-receipt-replay");
    const create = {
      type: "thread.create",
      commandId: CommandId.make("create:receipt-replay"),
      threadId,
      projectId: ProjectId.make("project:duplicate-create"),
      title: "Original",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    } as const;
    const original = yield* orchestrator.dispatch(create);
    const before = yield* projections.getThread(threadId);
    const replayed = yield* orchestrator.dispatch(create);
    assert.equal(replayed.sequence, original.sequence);
    // Marked so client analytics do not count the retry again.
    assert.deepEqual(replayed, { ...original, replayed: true });
    assert.deepEqual(yield* projections.getThread(threadId), before);
    assert.equal(yield* orchestrator.getThreadEventSequence(threadId), original.sequence);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("explicit settle clears snooze atomically and stays idempotent after re-snoozing", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const events = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:settle-snoozed");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-settle-snoozed"),
      threadId,
      projectId: ProjectId.make("project:settle-snoozed"),
      title: "Snoozed thread",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const now = yield* DateTime.now;
    const settledAt = DateTime.add(now, { seconds: 1 });
    const snoozedUntil = DateTime.add(now, { hours: 1 });
    for (const round of [1, 2]) {
      yield* orchestrator.dispatch({
        type: "thread.snooze",
        commandId: CommandId.make(`snooze-before-settle-${round}`),
        threadId,
        snoozedUntil: DateTime.formatIso(snoozedUntil),
      });
      assert.deepInclude(yield* projections.getThread(threadId), {
        snoozedUntil,
        snoozedAt: yield* DateTime.now,
      });
      yield* TestClock.adjust("1 second");
      const commandId = CommandId.make(`settle-snoozed-${round}`);
      yield* orchestrator.dispatch({ type: "thread.settle", commandId, threadId });
      const expected = {
        settledOverride: "settled",
        settledAt,
        snoozedUntil: null,
        snoozedAt: null,
        updatedAt: yield* DateTime.now,
      } as const;
      const committed = yield* events.readByCommandId({ commandId }).pipe(Stream.runCollect);
      assert.lengthOf(committed, 1);
      assert.equal(committed[0]?.event.type, "thread.settled");
      assert.deepInclude(committed[0]?.event.payload, expected);
      const settled = yield* projections.getThreadShell(threadId);
      assert.deepInclude(settled, expected);
      assert.deepInclude((yield* projections.getThreadProjection(threadId)).thread, expected);

      yield* TestClock.adjust("1 second");
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make(`settle-again-${round}`),
        threadId,
      });
      assert.deepEqual(yield* projections.getThreadShell(threadId), settled);
    }
    yield* orchestrator.dispatch({
      type: "thread.unsettle",
      commandId: CommandId.make("unsettle-after-snooze"),
      threadId,
      reason: "user",
    });
    const active = {
      settledOverride: "active",
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
    } as const;
    assert.deepInclude(yield* projections.getThreadShell(threadId), active);
    assert.deepInclude((yield* projections.getThreadProjection(threadId)).thread, active);

    // Settling keeps the prior unsettledAt so a settled group origin still holds its Active place,
    // while Undo still restores either the previous anchor or null explicitly.
    for (const restoreUnsettledAt of [DateTime.formatIso(now), null]) {
      const priorUnsettledAt = (yield* projections.getThreadShell(threadId))?.unsettledAt ?? null;
      yield* TestClock.adjust("1 second");
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make(`settle-before-undo-${restoreUnsettledAt}`),
        threadId,
      });
      assert.deepEqual(
        (yield* projections.getThreadShell(threadId))?.unsettledAt ?? null,
        priorUnsettledAt,
      );
      yield* orchestrator.dispatch({
        type: "thread.unsettle",
        commandId: CommandId.make(`undo-settle-${restoreUnsettledAt}`),
        threadId,
        reason: "user",
        restoreUnsettledAt,
      });
      assert.deepInclude(yield* projections.getThreadShell(threadId), {
        ...active,
        unsettledAt: restoreUnsettledAt === null ? null : now,
      });
    }

    // A drag after the reopen places the thread, so settling drops the superseded reopen time.
    yield* orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("settle-before-reopen"),
      threadId,
    });
    yield* orchestrator.dispatch({
      type: "thread.unsettle",
      commandId: CommandId.make("reopen-before-drag"),
      threadId,
      reason: "user",
      restoreUnsettledAt: DateTime.formatIso(now),
    });
    yield* orchestrator.dispatch({
      type: "thread.active.reorder",
      commandId: CommandId.make("drag-before-settle"),
      threadId,
      orderKey: "a0",
    });
    assert.deepInclude(yield* projections.getThreadShell(threadId), {
      unsettledAt: now,
      activeOrderKey: "a0",
    });
    yield* orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("settle-after-drag"),
      threadId,
    });
    assert.deepInclude(yield* projections.getThreadShell(threadId), {
      unsettledAt: null,
      activeOrderKey: null,
    });
  }).pipe(Effect.provide(layerTest)),
);

const checkQueueAndStopReads = (type: "thread.stop" | "run.interrupt") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:long-history-reads");
    const driver = ProviderDriverKind.make("codex");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-long-history-reads"),
      threadId,
      projectId: ProjectId.make("project:long-history-reads"),
      title: "Long history",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const providerThreadId = ProviderThreadId.make("provider-thread:long-history-reads");
    yield* projections.apply({
      id: EventId.make("event:long-history-reads:provider-thread"),
      type: "provider-thread.updated",
      threadId,
      driver,
      providerInstanceId: instanceId,
      occurredAt: now,
      payload: {
        id: providerThreadId,
        appThreadId: threadId,
        ownerNodeId: null,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 4,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        pendingBackgroundTasks: [],
      },
    });
    const dispatch = (name: string) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`dispatch:long-history-reads:${name}`),
        threadId,
        messageId: MessageId.make(`message:long-history-reads:${name}`),
        // A compacting target lets promote skip it without a live provider session.
        text: name === "active" ? "/compact" : `Request ${name}`,
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
    const nextOrdinal = Effect.gen(function* () {
      const [row] = yield* sql<{ readonly ordinal: number }>`
        SELECT COALESCE(MAX(ordinal), 0) + 1 AS ordinal
        FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}`;
      return row!.ordinal;
    });
    // Settled history: each run leaves completed leaf nodes, tool output and a reply.
    for (const name of ["1", "2", "3", "active"]) {
      yield* dispatch(name);
      const run = (yield* projections.getThreadProjection(threadId)).runs.at(-1)!;
      const active = name === "active";
      yield* projections.apply({
        id: EventId.make(`event:long-history-reads:${name}:run`),
        type: "run.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          ...run,
          providerThreadId,
          status: active ? "running" : "completed",
          queuePosition: null,
          startedAt: now,
          completedAt: active ? null : now,
        },
      });
      if (active) continue;
      for (const kind of ["tool_call", "assistant_message"] as const) {
        const nodeId = NodeId.make(`node:long-history-reads:${name}:${kind}`);
        yield* projections.apply({
          id: EventId.make(`event:${nodeId}`),
          type: "node.updated",
          threadId,
          runId: run.id,
          nodeId,
          driver,
          occurredAt: now,
          payload: {
            id: nodeId,
            threadId,
            runId: run.id,
            rootNodeId: run.rootNodeId!,
            parentNodeId: run.rootNodeId,
            kind,
            status: "completed",
            countsForRun: false,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: now,
          },
        });
      }
      const replyId = MessageId.make(`message:long-history-reads:${name}:reply`);
      yield* projections.apply({
        id: EventId.make(`event:${replyId}`),
        type: "message.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: replyId,
          threadId,
          runId: run.id,
          nodeId: NodeId.make(`node:long-history-reads:${name}:assistant_message`),
          createdBy: "agent",
          creationSource: "server",
          role: "assistant",
          text: `Reply ${name}`,
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      const itemBase = {
        threadId,
        runId: run.id,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        status: "completed" as const,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      };
      for (const item of [
        {
          ...itemBase,
          id: TurnItemId.make(`item:long-history-reads:${name}:command`),
          nodeId: NodeId.make(`node:long-history-reads:${name}:tool_call`),
          ordinal: yield* nextOrdinal,
          title: "command",
          type: "command_execution" as const,
          input: "cat build.log",
        },
        {
          ...itemBase,
          id: TurnItemId.make(`item:long-history-reads:${name}:reply`),
          nodeId: NodeId.make(`node:long-history-reads:${name}:assistant_message`),
          ordinal: yield* nextOrdinal,
          title: null,
          type: "assistant_message" as const,
          messageId: replyId,
          text: `Reply ${name}`,
          streaming: false,
        },
      ]) {
        yield* projections.apply({
          id: EventId.make(`event:${item.id}`),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          nodeId: item.nodeId,
          driver,
          occurredAt: now,
          payload: item,
        });
      }
    }
    const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
    const oldRun = runs[0]!;
    // Stop disposes the active run's open delegated cohort.
    const activeRun = {
      ...runs.at(-1)!,
      delegatedCompletion: { disposition: "open", nextGeneration: 1, delivery: null },
    } satisfies OrchestrationV2Run;
    yield* projections.apply({
      id: EventId.make("event:long-history-reads:open-cohort"),
      type: "run.updated",
      threadId,
      runId: activeRun.id,
      occurredAt: now,
      payload: activeRun,
    });
    // Stop needs a live provider turn to interrupt.
    yield* projections.apply({
      id: EventId.make("event:long-history-reads:active-turn"),
      type: "provider-turn.updated",
      threadId,
      runId: activeRun.id,
      occurredAt: now,
      payload: {
        id: ProviderTurnId.make("provider-turn:long-history-reads"),
        providerThreadId,
        nodeId: activeRun.rootNodeId!,
        runAttemptId: activeRun.activeAttemptId!,
        nativeTurnRef: { driver, nativeId: "native:long-history-reads", strength: "strong" },
        ordinal: 4,
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    });

    const statements: Array<ReturnType<Statement.Statement<unknown>["compile"]>> = [];
    const stopReads: typeof statements = [];
    const observe: Statement.Transformer = (statement) => {
      const compiled = statement.compile();
      // Row reads and the message-ordering pass; a MAX(ordinal) probe reads one index entry.
      if (/_(nodes|turn_items)\b/.test(compiled[0]) && /payload_json|GROUP BY/.test(compiled[0])) {
        statements.push(compiled);
      }
      if (
        /^\s*SELECT payload_json\s+FROM orchestration_v2_projection_(runs|messages)\b/.test(
          compiled[0],
        )
      ) {
        stopReads.push(compiled);
      }
      return Effect.succeed(statement);
    };
    const historyWalks = Effect.fnUntraced(function* (commandType: string) {
      const walks: Array<string> = [];
      for (const [query, params] of statements.splice(0)) {
        const plan = yield* sql.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, params);
        for (const { detail } of plan) {
          // A history-sized read: an ordering pass over every message item for a narrowed
          // message read, or a node/turn-item row search bounded by nothing but the thread.
          // Walking only a covering index's ids reads no payloads.
          if (
            (detail.includes("TEMP B-TREE FOR GROUP BY") && query.includes("json_each")) ||
            (/^SEARCH .*(node|turn_item).* \(thread_id=\?\)$/.test(detail) &&
              !detail.includes("USING COVERING INDEX") &&
              // Partial index holding only failed errors, or the full message-ordering pass.
              !detail.includes("failed_error_idx") &&
              !(detail.includes("message_ordinal_idx") && !query.includes("json_each"))) ||
            // Every active run in the environment, not only this thread's.
            /^SEARCH .*runs.* \(status=\?\)$/.test(detail) ||
            // A status-filtered read that fetches every typed row to check its status.
            (/^SEARCH .*turn_items USING INDEX .* \(thread_id=\? AND type=\?\)$/.test(detail) &&
              query.includes("status IN"))
          ) {
            walks.push(`${commandType}: ${detail}\n  in: ${query.replace(/\s+/g, " ").trim()}`);
          }
        }
      }
      return walks;
    });
    const observed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.provideService(Statement.CurrentTransformer, observe));

    yield* observed(dispatch("queued"));
    const walks = yield* historyWalks("message.dispatch");
    const queuedRun = (yield* projections.getThreadProjection(threadId)).runs.at(-1)!;
    assert.equal(queuedRun.status, "queued");
    yield* observed(
      orchestrator.dispatch({
        type: "queued-run.edit",
        commandId: CommandId.make("edit:long-history-reads"),
        threadId,
        runId: queuedRun.id,
        text: "Request queued, edited",
      }),
    );
    walks.push(...(yield* historyWalks("queued-run.edit")));
    yield* observed(
      orchestrator.dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make("promote:long-history-reads"),
        threadId,
        queuedRunId: queuedRun.id,
        targetRunId: activeRun.id,
      }),
    );
    walks.push(...(yield* historyWalks("queued-message.promote-to-steer")));
    yield* dispatch("cancelled");
    const cancelledRun = (yield* projections.getThreadProjection(threadId)).runs.at(-1)!;
    assert.equal(cancelledRun.status, "queued");
    statements.splice(0);
    yield* observed(
      orchestrator.dispatch({
        type: "queued-run.cancel",
        commandId: CommandId.make("cancel:long-history-reads"),
        threadId,
        runId: cancelledRun.id,
      }),
    );
    walks.push(...(yield* historyWalks("queued-run.cancel")));
    stopReads.length = 0;
    const commandId = CommandId.make(`${type}:long-history-reads`);
    const result = yield* observed(
      orchestrator.dispatch(
        type === "thread.stop"
          ? { type, commandId, threadId }
          : { type, commandId, threadId, runId: activeRun.id, holdQueue: true },
      ),
    );
    assert.isTrue(
      result.storedEvents.some(
        ({ event }) =>
          event.type === "turn-item.updated" && event.payload.type === "run_interrupt_request",
      ),
    );
    for (const [query, params] of stopReads) {
      const rows = yield* sql.unsafe<{ payload_json: string }>(query, params);
      for (const row of rows) {
        const payload = JSON.parse(row.payload_json);
        assert.notInclude([oldRun.id, oldRun.userMessageId], payload.id, type);
      }
    }
    walks.push(...(yield* historyWalks(type)));

    const after = yield* projections.getThreadProjection(threadId);
    assert.deepEqual(
      after.messages.filter((message) => message.role === "user").map((message) => message.text),
      [
        "Request 1",
        "Request 2",
        "Request 3",
        "/compact",
        "Request cancelled",
        "Request queued, edited",
      ],
    );
    assert.deepEqual(
      after.providerThreads.map((providerThread) => providerThread.id),
      [providerThreadId],
    );
    assert.deepEqual(walks, [], walks.join("\n"));
  }).pipe(Effect.provide(layerTest));

it.effect.each(["run.interrupt"] as const)(
  "queue commands and %s do not walk a long thread's history",
  checkQueueAndStopReads,
);

it.effect(
  "binding a worktree while a run is active does not detach the run's provider session",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("thread:bind-active");
      const now = yield* DateTime.now;
      const sessionId = ProviderSessionId.make("session:bind-active");
      const providerThreadId = ProviderThreadId.make("provider-thread:bind-active");
      const runId = RunId.make("run:bind-active");
      const nodeId = NodeId.make("node:bind-active");
      const attemptId = RunAttemptId.make("attempt:bind-active");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-bind-active"),
        threadId,
        projectId: ProjectId.make("project:bind-active"),
        title: "Bind active",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "agent",
        creationSource: "mcp",
      });
      yield* projections.apply({
        id: EventId.make("bind-active:session"),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: modelSelection.model,
          capabilities: CodexProviderCapabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      yield* projections.apply({
        id: EventId.make("bind-active:provider-thread"),
        type: "provider-thread.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: providerThreadId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          providerSessionId: sessionId,
          appThreadId: threadId,
          ownerNodeId: null,
          nativeThreadRef: {
            driver: adapter.driver,
            nativeId: "native:bind-active",
            strength: "strong",
          },
          nativeConversationHeadRef: null,
          status: "active",
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make("bind-active:run"),
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: MessageId.make("message:bind-active"),
          rootNodeId: nodeId,
          activeAttemptId: attemptId,
          status: "running",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* projections.apply({
        id: EventId.make("bind-active:turn"),
        type: "provider-turn.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: ProviderTurnId.make("provider-turn:bind-active"),
          providerThreadId,
          nodeId,
          runAttemptId: attemptId,
          nativeTurnRef: { driver: adapter.driver, nativeId: "native:turn", strength: "strong" },
          ordinal: 1,
          status: "running",
          startedAt: now,
          completedAt: null,
        },
      });

      // Launch-time worktree preparation binds the worktree after a message already started run 1.
      const commandId = CommandId.make("bind-active:workspace");
      yield* orchestrator
        .dispatch({
          type: "thread.metadata.update",
          commandId,
          threadId,
          worktreePath: "/repo-worktrees/t3-bind-active",
        })
        .pipe(Effect.result);

      const detaches = (yield* outbox.listByCommandId(commandId)).filter(
        (effect) => effect.request.type === "provider-session.detach",
      );
      assert.deepEqual(
        detaches.map((effect) => effect.request),
        [],
        "the running turn's session must not be unloaded mid-turn; its completion would never arrive",
      );
      const run = (yield* projections.getThreadProjection(threadId)).runs.find(
        (candidate) => candidate.id === runId,
      );
      assert.equal(run?.status, "running");
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a message waits for the worktree a launch is still preparing", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
    const threadId = ThreadId.make("thread:send-before-bind");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-send-before-bind"),
      threadId,
      projectId: ProjectId.make("project:send-before-bind"),
      title: "Send before bind",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "agent",
      creationSource: "mcp",
    });
    const release = yield* tracker.holdWorkspace(threadId);

    const sent = yield* orchestrator
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("send-before-bind"),
        threadId,
        messageId: MessageId.make("message:send-before-bind"),
        text: "Run pwd",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "mcp",
      })
      .pipe(Effect.forkChild);
    yield* Effect.yieldNow;
    assert.deepEqual((yield* projections.getThreadProjection(threadId)).runs, []);

    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("send-before-bind:workspace"),
      threadId,
      worktreePath: "/repo-worktrees/t3-send-before-bind",
    });
    yield* release;
    yield* Fiber.join(sent);

    const projection = yield* projections.getThreadProjection(threadId);
    assert.equal(projection.thread.worktreePath, "/repo-worktrees/t3-send-before-bind");
    assert.lengthOf(projection.runs, 1);
  }).pipe(Effect.provide(Layer.mergeAll(layerTest, WorktreeSetupTracker.layer))),
);

it.effect("queues a send behind a run whose instance was removed", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:removed-instance");
    const providerThreadId = ProviderThreadId.make("provider-thread:removed-instance");
    const removed = ProviderInstanceId.make("removedSeat");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-removed-instance"),
      threadId,
      projectId: ProjectId.make("project:removed-instance"),
      title: "Removed instance",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("removed-instance:provider-thread"),
      type: "provider-thread.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: providerThreadId,
        driver: adapter.driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    });
    for (const [ordinal, status, selection] of [
      [1, "running", modelSelection],
      [2, "queued", { instanceId: removed, model: modelSelection.model }],
    ] as const) {
      yield* projections.apply({
        id: EventId.make(`removed-instance:run:${ordinal}`),
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: {
          id: RunId.make(`run:removed-instance:${ordinal}`),
          threadId,
          ordinal,
          providerInstanceId: selection.instanceId,
          modelSelection: selection,
          providerThreadId,
          userMessageId: MessageId.make(`message:removed-instance:${ordinal}`),
          rootNodeId: NodeId.make(`node:removed-instance:${ordinal}`),
          activeAttemptId: RunAttemptId.make(`attempt:removed-instance:${ordinal}`),
          status,
          queuePosition: status === "queued" ? 1 : null,
          requestedAt: now,
          startedAt: status === "running" ? now : null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
    }

    const messageId = MessageId.make("message:removed-instance:send");
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("send-removed-instance"),
      threadId,
      messageId,
      text: "Report back",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      explicitQueue: true,
      createdBy: "agent",
      creationSource: "mcp",
    });

    const sent = (yield* projections.getThreadProjection(threadId)).runs.find(
      (run) => run.userMessageId === messageId,
    );
    assert.equal(sent?.status, "queued");
    assert.equal(sent?.modelSelection.instanceId, instanceId);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("refuses a live question answer keyed by an unknown question id", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const threadId = ThreadId.make("thread:unknown-answer-key");
    const sessionId = ProviderSessionId.make("session:unknown-answer-key");
    const requestId = RuntimeRequestId.make("request:unknown-answer-key");
    const nodeId = NodeId.make("node:unknown-answer-key");
    const questionId = "To test the fix live, I need to restart Helium. Should I restart Helium?";
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-unknown-answer-key"),
      threadId,
      projectId: ProjectId.make("project:unknown-answer-key"),
      title: "Unknown answer key",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("unknown-answer-key:session"),
      type: "provider-session.attached",
      threadId,
      occurredAt: now,
      payload: {
        id: sessionId,
        driver: adapter.driver,
        providerInstanceId: instanceId,
        status: "ready",
        cwd: "/repo",
        model: modelSelection.model,
        capabilities: CodexProviderCapabilities,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      },
    });
    yield* projections.apply({
      id: EventId.make("unknown-answer-key:request"),
      type: "runtime-request.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: requestId,
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: sessionId },
        createdAt: now,
        resolvedAt: null,
      },
    });
    yield* projections.apply({
      id: EventId.make("unknown-answer-key:node"),
      type: "node.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: nodeId,
        threadId,
        runId: null,
        parentNodeId: null,
        rootNodeId: nodeId,
        kind: "user_input_request",
        status: "waiting",
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: requestId,
        checkpointScopeId: null,
        startedAt: now,
        completedAt: null,
      },
    });
    yield* projections.apply({
      id: EventId.make("unknown-answer-key:item"),
      type: "turn-item.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make("item:unknown-answer-key"),
        threadId,
        runId: null,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "waiting",
        title: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "user_input_request",
        requestId,
        questions: [
          {
            id: questionId,
            header: "Helium",
            question: questionId,
            options: [
              { label: "Continue", description: "Continue" },
              { label: "Stop", description: "Stop" },
            ],
            multiSelect: false,
          },
        ],
      },
    });
    const commandId = CommandId.make("respond-unknown-answer-key");
    const result = yield* orchestrator
      .dispatch({
        type: "runtime-request.respond",
        commandId,
        threadId,
        requestId,
        answers: { [`"${questionId}"`]: "Continue" },
      })
      .pipe(Effect.result);
    assert.isTrue(Result.isFailure(result));
    assert.equal((yield* projections.getRuntimeRequest(threadId, requestId))?.status, "pending");
    assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "persists an Ahrena role independently of model changes and restores Ahrena compatibility",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:ahrena-role");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("ahrena-create"),
        threadId,
        projectId: ProjectId.make("project:ahrena"),
        title: "Role continuity",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      assert.isUndefined((yield* projections.getThread(threadId)).agentSelection);
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("ahrena-select"),
        threadId,
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
      });
      yield* orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("ahrena-model"),
        threadId,
        modelSelection: { ...modelSelection, model: "gpt-6" },
      });
      assert.deepEqual(
        (yield* projections.getThread(threadId)).agentSelection,
        DEFAULT_FRAMEWORK_AGENT,
      );
      assert.deepEqual(
        (yield* projections.getThreadShell(threadId))?.agentSelection,
        DEFAULT_FRAMEWORK_AGENT,
      );
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("ahrena-compatibility"),
        threadId,
        agentSelection: null,
      });
      assert.isNull((yield* projections.getThreadShell(threadId))?.agentSelection);
      assert.equal((yield* projections.getThread(threadId)).title, "Role continuity");
      const now = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make("ahrena-active"),
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: {
          id: RunId.make("ahrena-run"),
          threadId,
          ordinal: 1,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId: ProviderThreadId.make("ahrena-provider"),
          userMessageId: MessageId.make("ahrena-message"),
          rootNodeId: NodeId.make("ahrena-node"),
          activeAttemptId: RunAttemptId.make("ahrena-attempt"),
          status: "running",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      const rejected = yield* Effect.exit(
        orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("ahrena-busy"),
          threadId,
          agentSelection: DEFAULT_FRAMEWORK_AGENT,
        }),
      );
      assert.equal(rejected._tag, "Failure");
      assert.isNull((yield* projections.getThread(threadId)).agentSelection);
      const finishedRun = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
      yield* projections.apply({
        id: EventId.make("ahrena-completed"),
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload: { ...finishedRun, status: "completed", completedAt: now },
      });
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("ahrena-boundary"),
        threadId,
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
      });
      const after = yield* projections.getThreadRecords(threadId, ["runs", "turnItems"]);
      assert.equal(after.runs.length, 1);
      assert.equal(after.runs[0]?.id, finishedRun.id);
      assert.isTrue(
        after.turnItems.some(
          (item) => item.type === "system_notice" && item.message.includes("Ahrena → Ahrena Auto"),
        ),
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "#459/AC-3 names Auto in the agent-selection notice after the configured display name",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:named-auto-selection");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("named-auto-selection:create"),
        threadId,
        projectId: ProjectId.make("project:named-auto"),
        title: "Named Auto",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("named-auto-selection:start"),
        threadId,
        messageId: MessageId.make("named-auto-selection:user"),
        text: "Start a run",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const now = yield* DateTime.now;
      const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
      yield* projections.apply({
        id: EventId.make("named-auto-selection:completed"),
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload: { ...run, status: "completed", completedAt: now },
      });
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("named-auto-selection:select-auto"),
        threadId,
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
      });
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("named-auto-selection:select-athena"),
        threadId,
        agentSelection: ATHENA_FRAMEWORK_AGENT,
      });
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("named-auto-selection:back-to-auto"),
        threadId,
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
      });
      const messages = (yield* projections.getThreadRecords(threadId, ["turnItems"])).turnItems
        .filter((item) => item.type === "system_notice" && item.title === "Agent changed")
        .map((item) => (item.type === "system_notice" ? item.message : ""));
      assert.lengthOf(messages, 3);
      assert.isTrue(messages[0]!.startsWith("Ahrena → Ari."));
      assert.isTrue(messages[1]!.startsWith("Ari → "));
      assert.isTrue(messages[2]!.includes(" → Ari."));
      assert.isFalse(messages.some((message) => message.includes("Ahrena Auto")));
    }).pipe(Effect.provide(layerNamedAutoTest)),
);

it.effect("#459/AC-3 titles a delegation and its notice after the configured display name", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const parentThreadId = ThreadId.make("thread:named-auto-delegation");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("named-auto-delegation:create"),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:named-auto"),
      title: "Named Auto",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      agentSelection: DEFAULT_FRAMEWORK_AGENT,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("named-auto-delegation:start"),
      threadId: parentThreadId,
      messageId: MessageId.make("named-auto-delegation:user"),
      text: "Plan and implement the agreed feature",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const run = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("named-auto-delegation:delegate"),
      parentThreadId,
      parentRunId: run.id,
      parentNodeId: run.rootNodeId!,
      task: "Plan the implementation",
      handoff: "Keep the accepted API and acceptance criteria.",
      agentSelection: ATHENA_FRAMEWORK_AGENT,
      title: "Plan",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const projection = yield* projections.getThreadProjection(parentThreadId);
    // The delegation reads as its work, never "<who> → <role>: ".
    const delegation = projection.turnItems.find((item) => item.type === "subagent");
    assert.equal(delegation?.title, "Plan");
    // the sidebar session is named exactly as the caller titled it.
    assert.equal((yield* projections.getThreadShell(delegation!.childThreadId!))?.title, "Plan");
    assert.isTrue(
      projection.turnItems.some(
        (item) =>
          item.type === "system_notice" &&
          item.title === "Ari · specialist selected" &&
          item.message.startsWith("Ari → "),
      ),
    );
    assert.isFalse(projection.turnItems.some((item) => item.title?.includes("Ahrena Auto")));
  }).pipe(Effect.provide(layerNamedAutoTest)),
);

it.effect(
  "#803/AC-5 #800/AC-1 Ahrena Auto persists canonical handoffs in the parent chat and bounds delegation without changing permissions",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const parentThreadId = ThreadId.make("thread:ahrena-auto");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("auto:create"),
        threadId: parentThreadId,
        projectId: ProjectId.make("project:auto"),
        title: "Auto continuity",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("auto:start"),
        threadId: parentThreadId,
        messageId: MessageId.make("auto:user"),
        text: "Plan and implement the agreed feature",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const run = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;
      const request = {
        type: "delegated_task.request",
        commandId: CommandId.make("auto:delegate"),
        parentThreadId,
        parentRunId: run.id,
        parentNodeId: run.rootNodeId!,
        task: "Plan the implementation",
        handoff: "Keep the accepted API and acceptance criteria.",
        agentSelection: ATHENA_FRAMEWORK_AGENT,
        title: "Plan",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      } as const;
      yield* orchestrator.dispatch(request);
      const first = yield* projections.getThreadProjection(parentThreadId);
      const task = first.subagents[0]!;
      const child = yield* projections.getThreadProjection(task.childThreadId!);
      assert.deepEqual(child.thread.agentSelection, ATHENA_FRAMEWORK_AGENT);
      assert.deepEqual(first.thread.agentSelection, DEFAULT_FRAMEWORK_AGENT);
      const childRun = child.runs[0]!;
      const { title: _untitled, ...untitledRequest } = request;
      yield* orchestrator.dispatch({
        ...untitledRequest,
        commandId: CommandId.make("auto:nested-specialist"),
        parentThreadId: child.thread.id,
        parentRunId: childRun.id,
        parentNodeId: childRun.rootNodeId!,
        agentSelection: {
          id: "ahrena-engineering-frontend:daedalus",
          revision: ATHENA_FRAMEWORK_AGENT.revision,
        },
        task: "Implement the planned interface",
      });
      const coordinator = yield* projections.getThreadProjection(child.thread.id);
      assert.deepEqual(coordinator.thread.agentSelection, ATHENA_FRAMEWORK_AGENT);
      assert.lengthOf(coordinator.subagents, 1);
      const specialist = yield* projections.getThreadProjection(
        coordinator.subagents[0]!.childThreadId!,
      );
      assert.equal(specialist.thread.agentSelection?.id, "ahrena-engineering-frontend:daedalus");
      // With no title, the child is named after its task, not "<who> → <role>: <slug>".
      assert.equal(specialist.thread.title, "Implement the planned interface");
      assert.deepEqual(
        (yield* projections.getThreadProjection(parentThreadId)).thread.agentSelection,
        DEFAULT_FRAMEWORK_AGENT,
      );
      assert.deepEqual(
        (yield* projections.getThreadShell(parentThreadId))?.autoState?.activeAgent,
        ATHENA_FRAMEWORK_AGENT,
      );
      assert.equal(first.thread.autoState?.handoffs, 1);
      assert.isTrue(
        first.turnItems.some(
          (item) =>
            item.type === "system_notice" &&
            item.title === "Ahrena Auto · specialist selected" &&
            item.message.includes("athena"),
        ),
      );
      assert.isTrue(
        child.messages.some(
          (message) =>
            message.text.includes("accepted API") && message.text.includes(parentThreadId),
        ),
      );
      // The child's title says what it does, with no routing prefix or role slug.
      assert.equal(child.thread.title, "Plan");
      assert.equal(first.turnItems.find((item) => item.type === "subagent")?.title, "Plan");
      assert.isFalse(first.turnItems.some((item) => item.title?.includes("→")));
      assert.deepEqual(first.thread.modelSelection, modelSelection);
      yield* orchestrator.dispatch(request);
      const replayed = yield* projections.getThreadProjection(parentThreadId);
      assert.lengthOf(replayed.subagents, 1);
      assert.equal(replayed.thread.autoState?.handoffs, 1);
      const now = yield* DateTime.now;
      for (const status of ["running", "pending", "waiting"] as const) {
        yield* projections.apply({
          id: EventId.make(`auto:active-${status}`),
          type: "subagent.updated",
          threadId: parentThreadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...task, status, updatedAt: now },
        });
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(
              orchestrator.dispatch({
                ...request,
                commandId: CommandId.make(`auto:overlap-${status}`),
              }),
            ),
          ),
        );
      }
      yield* projections.apply({
        id: EventId.make("auto:finished"),
        type: "subagent.updated",
        threadId: parentThreadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          ...task,
          status: "completed",
          result: "Plan approved; preserve the API.",
          completedAt: now,
          updatedAt: now,
        },
      });
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(
            orchestrator.dispatch({
              ...request,
              commandId: CommandId.make("auto:model-change"),
              modelSelection: { ...modelSelection, model: "another-model" },
            }),
          ),
        ),
      );
      const themis = {
        id: "ahrena-engineering-delivery:themis",
        revision: ATHENA_FRAMEWORK_AGENT.revision,
      } as const;
      yield* orchestrator.dispatch({
        ...request,
        commandId: CommandId.make("auto:second"),
        agentSelection: themis,
        task: "Validate acceptance",
        handoff: "Athena approved the plan; preserve the API.",
      });
      const second = yield* projections.getThreadProjection(parentThreadId);
      assert.equal(second.messages.length, first.messages.length);
      assert.equal(second.thread.autoState?.activeAgent?.id, themis.id);
      assert.deepEqual(second.thread.autoState?.coordinatorAgent, ATHENA_FRAMEWORK_AGENT);
      assert.deepEqual(second.thread.agentSelection, DEFAULT_FRAMEWORK_AGENT);
      assert.equal(second.thread.autoState?.handoffs, 2);
      assert.isFalse(second.turnItems.some((item) => item.title?.includes("→")));
      const secondTask = second.subagents.find((item) => item.id !== task.id)!;
      yield* projections.apply({
        id: EventId.make("auto:second-finished"),
        type: "subagent.updated",
        threadId: parentThreadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...secondTask, status: "completed", completedAt: now, updatedAt: now },
      });
      yield* projections.apply({
        id: EventId.make("auto:budget"),
        type: "thread.metadata-updated",
        threadId: parentThreadId,
        occurredAt: now,
        payload: { ...second.thread, autoState: { ...second.thread.autoState!, handoffs: 7 } },
      });
      const { agentSelection: _specialist, ...unselected } = request;
      yield* orchestrator.dispatch({
        ...unselected,
        commandId: CommandId.make("auto:ad-hoc-eighth"),
        task: "Survey prior art",
        noCanonicalFit: NO_CANONICAL_FIT,
      });
      const eighth = yield* projections.getThreadProjection(parentThreadId);
      assert.equal(eighth.thread.autoState?.handoffs, 8);
      assert.equal(eighth.thread.autoState?.activeAgent?.id, themis.id);
      assert.deepEqual(eighth.thread.autoState?.coordinatorAgent, ATHENA_FRAMEWORK_AGENT);
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(
            orchestrator.dispatch({
              ...request,
              commandId: CommandId.make("auto:budget-exceeded"),
            }),
          ),
        ),
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  "followup",
  "status",
  "result",
  "coordination",
  "blocked",
  "stopped",
  "coordination-after-workspace-preparation",
  "coordination-after-provider-command",
  "coordination-after-answer-delegate-here",
  "coordination-after-answer-delegate-elsewhere",
  "coordination-after-answer-delegate-linked",
  "followup-ad-hoc",
  "result-ad-hoc",
] as const)(
  "Ahrena Auto records a durable $0 receipt without duplicating its specialist",
  (scenario) =>
    Effect.gen(function* () {
      const adHoc = scenario === "followup-ad-hoc" || scenario === "result-ad-hoc";
      const answerDelegation =
        scenario === "coordination-after-answer-delegate-here" ||
        scenario === "coordination-after-answer-delegate-elsewhere" ||
        scenario === "coordination-after-answer-delegate-linked";
      const kind =
        answerDelegation ||
        scenario === "coordination-after-workspace-preparation" ||
        scenario === "coordination-after-provider-command"
          ? ("coordination" as const)
          : scenario === "followup-ad-hoc"
            ? ("followup" as const)
            : scenario === "result-ad-hoc"
              ? ("result" as const)
              : scenario;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make(`auto-receipt-${kind}`);
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("receipt:create"),
        threadId,
        projectId: ProjectId.make("project:receipt"),
        title: "Auto continuation",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("receipt:first"),
        threadId,
        messageId: MessageId.make("receipt:first"),
        text: "Investigate the API",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      });
      const first = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("receipt:delegate"),
        parentThreadId: threadId,
        parentRunId: first.id,
        parentNodeId: first.rootNodeId!,
        task: "Investigate the API",
        handoff: "Read only",
        ...(adHoc
          ? { noCanonicalFit: NO_CANONICAL_FIT }
          : { agentSelection: ATHENA_FRAMEWORK_AGENT }),
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const task = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
      yield* projections.apply({
        id: EventId.make("receipt:finish-parent"),
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload: { ...first, status: "completed", completedAt: now },
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("receipt:next"),
        threadId,
        messageId: MessageId.make("receipt:next"),
        text: "Check the existing findings",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      });
      const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
        (run) => run.id !== first.id,
      )!;
      if (kind === "followup") {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("receipt:send"),
          threadId: task.childThreadId!,
          senderThreadId: threadId,
          messageId: MessageId.make("receipt:send"),
          text: "Include the API history",
          attachments: [],
          createdBy: "agent",
          creationSource: "mcp",
          dispatchMode: { type: "queue_after_active" },
        });
      } else {
        if (kind === "result")
          yield* projections.apply({
            id: EventId.make("receipt:finish-child"),
            type: "subagent.updated",
            threadId,
            occurredAt: now,
            payload: { ...task, status: "completed", result: "API checked", completedAt: now },
          });
        if (kind === "blocked")
          yield* orchestrator.dispatch({
            type: "auto.specialist.observe",
            commandId: CommandId.make("receipt:blocked"),
            threadId,
            runId: run.id,
            taskId: task.id,
            workBlocked: true,
          });
        if (
          scenario === "coordination-after-workspace-preparation" ||
          scenario === "coordination-after-provider-command"
        )
          yield* projections.apply({
            id: EventId.make("receipt:item"),
            type: "turn-item.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: {
              id: TurnItemId.make("receipt:item"),
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: run.providerThreadId,
              providerTurnId: null,
              // Only the coordinator's provider stamps a native reference.
              nativeItemRef:
                scenario === "coordination-after-provider-command"
                  ? {
                      driver: ProviderDriverKind.make("codex"),
                      nativeId: "item",
                      strength: "strong",
                    }
                  : null,
              parentItemId: null,
              ordinal: 20,
              status: "completed",
              title: scenario === "coordination-after-provider-command" ? null : "Workspace ready",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "command_execution",
              input: "pnpm test",
              exitCode: 0,
              ...(scenario === "coordination-after-provider-command"
                ? {}
                : { workspacePreparation: "effects_possible" as const }),
            },
          });
        if (scenario === "coordination-after-provider-command") {
          assert.isTrue(
            Exit.isFailure(
              yield* Effect.exit(
                orchestrator.dispatch({
                  type: "auto.specialist.observe",
                  commandId: CommandId.make("receipt:after-command"),
                  threadId,
                  runId: run.id,
                  taskId: task.id,
                  completeCoordination: true,
                }),
              ),
            ),
          );
          return;
        }
        if (scenario === "coordination-after-answer-delegate-linked") {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            INSERT INTO peer_environment_links (
              environment_id, secret_name, label, urls_json, access, linked_at, expires_at, fenced
            ) VALUES (
              ${LINKED_ENVIRONMENT_ID}, ${"linked"}, ${"Workstation"}, ${"[]"}, ${"full-access"},
              ${"1960-01-01T00:00:00.000Z"}, ${"2999-01-01T00:00:00.000Z"}, 1
            )
          `;
        }
        if (answerDelegation) {
          yield* projections.apply({
            id: EventId.make("receipt:answer"),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: {
              ...run,
              autoSpecialistInteraction: {
                taskId: task.id,
                kind: "status",
                runtimeDecision: {
                  requestId: run.userMessageId,
                  action: "answer",
                  context: DIRECT_ANSWER_CONTEXT,
                },
              },
            },
          });
          yield* projections.apply({
            id: EventId.make("receipt:delegate-call"),
            type: "turn-item.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: {
              id: TurnItemId.make("receipt:delegate-call"),
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: run.providerThreadId,
              providerTurnId: null,
              nativeItemRef: {
                driver: ProviderDriverKind.make("claudeAgent"),
                nativeId: "delegate-call",
                strength: "strong",
              },
              parentItemId: null,
              ordinal: 20,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "dynamic_tool",
              toolName: "mcp__ahrena-code__delegate_task",
              input: {
                task: "Investigate the API",
                ...(scenario === "coordination-after-answer-delegate-linked"
                  ? { target: { environmentId: LINKED_ENVIRONMENT_ID } }
                  : {
                      environmentId:
                        scenario === "coordination-after-answer-delegate-here"
                          ? RECEIPT_ENVIRONMENT_ID
                          : "another-environment",
                    }),
              },
            },
          });
          const receipt = orchestrator.dispatch({
            type: "auto.specialist.observe",
            commandId: CommandId.make("receipt:after-delegate"),
            threadId,
            runId: run.id,
            taskId: task.id,
            completeCoordination: true,
          });
          if (scenario === "coordination-after-answer-delegate-elsewhere") {
            const refused = yield* Effect.flip(receipt);
            assert.include(
              String(refused.cause),
              "Specialist actions cannot be completed as coordination",
            );
            return;
          }
          yield* receipt;
          const answered = yield* projections.getRun(threadId, run.id);
          assert.equal(answered?.autoSpecialistInteraction?.resolution, "coordination");
          return;
        }
        if (kind === "stopped") {
          yield* orchestrator.dispatch({
            type: "thread.stop",
            commandId: CommandId.make("receipt:stop"),
            threadId,
            stopDelegatedTasks: false,
          });
          assert.isTrue(
            Exit.isFailure(
              yield* Effect.exit(
                orchestrator.dispatch({
                  type: "auto.specialist.observe",
                  commandId: CommandId.make("receipt:stopped-result"),
                  threadId,
                  runId: run.id,
                  taskId: task.id,
                  completeCoordination: true,
                }),
              ),
            ),
          );
          return;
        }
        yield* orchestrator.dispatch({
          type: "auto.specialist.observe",
          commandId: CommandId.make("receipt:observe"),
          threadId,
          runId: run.id,
          taskId: task.id,
          ...(kind === "coordination" || kind === "blocked" ? { completeCoordination: true } : {}),
        });
      }
      const saved = yield* projections.getThreadRecords(threadId, ["runs", "subagents"]);
      assert.deepEqual(saved.runs.find((item) => item.id === run.id)?.autoSpecialistInteraction, {
        taskId: task.id,
        kind: kind === "coordination" || kind === "blocked" ? "status" : kind,
        ...(kind === "coordination" ? { resolution: "coordination" } : {}),
        ...(kind === "blocked" ? { resolution: "blocked", workPending: true } : {}),
      });
      assert.lengthOf(saved.subagents, 1);
      const tally = saved.thread.autoState ?? saved.thread.adHocAutoTally;
      if (adHoc) assert.isNotOk(saved.thread.autoState);
      else assert.deepEqual(saved.thread.autoState?.activeAgent, ATHENA_FRAMEWORK_AGENT);
      assert.equal(tally?.handoffs, 1);
      assert.equal(tally?.sourceMessageId, first.userMessageId);
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(
            orchestrator.dispatch({
              type: "auto.specialist.observe",
              commandId: CommandId.make("receipt:unrelated"),
              threadId,
              runId: run.id,
              taskId: NodeId.make("unrelated-task"),
            }),
          ),
        ),
      );
    }).pipe(Effect.provide(layerReceiptTest)),
);

it.effect.each([
  "recover",
  "active-specialist",
  "completed-specialist",
  "already-retried",
  "restart-of-recovery",
  "stopped",
  "declined",
  "other-failure",
  "newer-request",
  "manual",
] as const)("Ahrena Auto recovery respects $0", (scenario) =>
  Effect.gen(function* () {
    const read = yield* Deferred.make<void>();
    const settledRead = yield* Deferred.make<void>();
    const layer = makeTestLayer((store) => ({
      ...store,
      getThreadRecords: (...args) =>
        store.getThreadRecords(...args).pipe(
          Effect.tap(() =>
            args[2]?.turnItemTypes?.includes("notification") &&
            args[1].some((key) => key === "messages")
              ? Deferred.succeed(settledRead, undefined)
              : Effect.void,
          ),
          Effect.tap(() =>
            args[2]?.turnItemTypes?.includes("run_interrupt_request") &&
            args[1].some((key) => key === "messages")
              ? Deferred.succeed(read, undefined)
              : Effect.void,
          ),
        ),
    }));
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("auto-recovery");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("recovery:create"),
        threadId,
        projectId: ProjectId.make("project:recovery"),
        title: "Auto recovery",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        agentSelection: scenario === "manual" ? ATHENA_FRAMEWORK_AGENT : DEFAULT_FRAMEWORK_AGENT,
        createdBy: "user",
        creationSource: "web",
      });
      if (scenario === "active-specialist" || scenario === "completed-specialist") {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("recovery:earlier"),
          threadId,
          messageId: MessageId.make("recovery:earlier"),
          text: "Investigate the API",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
        });
        const earlier = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
        yield* orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make("recovery:delegate"),
          parentThreadId: threadId,
          parentRunId: earlier.id,
          parentNodeId: earlier.rootNodeId!,
          task: "Investigate the API",
          handoff: "Read only",
          agentSelection: ATHENA_FRAMEWORK_AGENT,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        });
        if (scenario === "completed-specialist") {
          const task = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
          yield* projections.apply({
            id: EventId.make("recovery:specialist-finished"),
            type: "subagent.updated",
            threadId,
            occurredAt: now,
            payload: { ...task, status: "completed", result: "API checked", completedAt: now },
          });
        }
        yield* projections.apply({
          id: EventId.make("recovery:earlier-finished"),
          type: "run.updated",
          threadId,
          occurredAt: now,
          payload: { ...earlier, status: "completed", completedAt: now },
        });
      }
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("recovery:start"),
        threadId,
        messageId: MessageId.make(
          scenario === "already-retried"
            ? "auto-delegation-recovery:earlier-run"
            : "recovery:request",
        ),
        text: "Explain the existing findings",
        attachments: [],
        createdBy: scenario === "already-retried" ? "agent" : "user",
        creationSource: scenario === "already-retried" ? "server" : "web",
        dispatchMode: { type: "start_immediately" },
      });
      let run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.at(-1)!;
      if (scenario === "restart-of-recovery") {
        const sourceId = RunId.make("recovery:source");
        yield* projections.apply({
          id: EventId.make("recovery:move-run"),
          type: "run.updated",
          threadId,
          occurredAt: now,
          payload: { ...run, ordinal: 2 },
        });
        yield* projections.apply({
          id: EventId.make("recovery:source"),
          type: "run.created",
          threadId,
          occurredAt: now,
          payload: {
            ...run,
            id: sourceId,
            userMessageId: MessageId.make("auto-delegation-recovery:before"),
            status: "failed",
            completedAt: now,
          },
        });
        run = { ...run, ordinal: 2, restartContinuationOfRunId: sourceId };
      }
      if (scenario === "newer-request")
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("recovery:newer"),
          threadId,
          messageId: MessageId.make("recovery:newer"),
          text: "Do this instead",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "queue_after_active" },
        });
      const base = {
        id: TurnItemId.make("recovery:error"),
        threadId,
        runId: run.id,
        nodeId: run.rootNodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 10,
        status: "failed" as const,
        title: "Provider error",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      };
      const events: OrchestrationV2DomainEvent[] = [
        {
          id: EventId.make("recovery:error"),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            ...base,
            type: "error",
            failure: {
              class: "validation_error",
              code:
                scenario === "other-failure"
                  ? "provider_unavailable"
                  : "ahrena_specialist_required",
              message: "Specialist required",
              retryable: false,
            },
          },
        },
      ];
      if (scenario === "declined") {
        const requestId = RuntimeRequestId.make("recovery:approval");
        events.push({
          id: EventId.make("recovery:approval-item"),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            ...base,
            id: TurnItemId.make("recovery:approval"),
            ordinal: 11,
            type: "approval_request",
            requestId,
            requestKind: "command",
          },
        });
        events.push({
          id: EventId.make("recovery:approval"),
          type: "runtime-request.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: requestId,
            nodeId: run.rootNodeId!,
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "command",
            status: "resolved",
            responseCapability: { type: "message" },
            createdAt: now,
            resolvedAt: now,
            decision: "decline",
          },
        });
      }
      if (scenario === "stopped")
        events.push({
          id: EventId.make("recovery:stop"),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            ...base,
            id: TurnItemId.make("recovery:stop"),
            ordinal: 11,
            type: "run_interrupt_request",
            message: "User stopped",
          },
        });
      events.push({
        id: EventId.make("recovery:failed"),
        type: "run.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...run, status: "failed", completedAt: now },
      });
      yield* sink.write({ events });
      yield* Deferred.await(read);
      // This dispatch takes the same thread lock after the recovery decision.
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("recovery:barrier"),
        threadId,
        title: "Checked recovery",
      });
      const saved = yield* projections.getThreadRecords(threadId, [
        "runs",
        "messages",
        "turnItems",
      ]);
      const recovered = saved.messages.filter(
        (message) => message.id === `auto-delegation-recovery:${run.id}`,
      );
      assert.lengthOf(
        recovered,
        scenario === "recover" ||
          scenario === "active-specialist" ||
          scenario === "completed-specialist"
          ? 1
          : 0,
      );
      if (
        scenario === "recover" ||
        scenario === "active-specialist" ||
        scenario === "completed-specialist"
      ) {
        assert.include(recovered[0]!.text, "Explain the existing findings");
        assert.notInclude(
          recovered[0]!.text,
          "routing criteria",
          "#866/AC-1 the system prompt carries the routing",
        );
        assert.notMatch(
          recovered[0]!.text,
          /delegate the request to a canonical specialist/i,
          "#298/AC-4 forces no delegation",
        );
        assert.equal(recovered[0]!.createdBy, "agent");
        assert.equal(recovered[0]!.creationSource, "server");
        assert.equal(recovered[0]!.notification?.source.kind, "system");
        assert.equal(recovered[0]!.notification?.detail, recovered[0]!.text);
        assert.isTrue(
          saved.turnItems.some(
            (item) => item.runId === recovered[0]!.runId && item.type === "notification",
          ),
        );
        assert.isFalse(
          saved.turnItems.some(
            (item) => item.type === "user_message" && item.messageId === recovered[0]!.id,
          ),
        );
        assert.deepEqual(saved.runs.at(-1)?.modelSelection, modelSelection);
        const recovery = saved.runs.at(-1)!;
        const originalNotice = saved.turnItems.find(
          (item) => item.runId === recovery.id && item.type === "notification",
        )!;
        if (originalNotice.type !== "notification")
          throw new Error("Expected recovery notification");
        yield* projections.apply({
          id: EventId.make("recovery:other-notice"),
          type: "turn-item.updated",
          threadId,
          runId: recovery.id,
          occurredAt: now,
          payload: {
            ...originalNotice,
            type: "notification",
            id: TurnItemId.make("other-notice"),
            source: { kind: "system" },
            outcome: "updated",
            summary: "Unrelated system notice",
          },
        });
        if (scenario !== "recover") {
          const task = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
          yield* projections.apply({
            id: EventId.make("recovery:accepted"),
            type: "run.auto-interaction-recorded",
            threadId,
            runId: recovery.id,
            occurredAt: now,
            payload: {
              runId: recovery.id,
              interaction: {
                taskId: task.id,
                kind: scenario === "active-specialist" ? "followup" : "result",
              },
            },
          });
        }
        yield* sink.write({
          events: [
            {
              id: EventId.make("recovery:finished"),
              type: "run.updated",
              threadId,
              runId: recovery.id,
              occurredAt: now,
              payload: { ...recovery, status: "completed", completedAt: now },
            },
          ],
        });
        yield* Deferred.await(settledRead);
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:settle-barrier"),
          threadId,
          title: "Recovery settled",
        });
        const finished = yield* projections.getThreadRecords(threadId, ["turnItems"]);
        const other = finished.turnItems.find((item) => item.id === "other-notice");
        assert.equal(
          other?.type === "notification" ? other.summary : undefined,
          "Unrelated system notice",
        );
        const notice = finished.turnItems.find((item) => item.id === originalNotice.id);
        assert.equal(
          notice?.type === "notification" ? notice.summary : undefined,
          scenario === "active-specialist"
            ? "Auto recovery: request returned to specialist"
            : scenario === "completed-specialist"
              ? "Auto recovery: specialist result received"
              : "Auto recovery: request still unresolved",
        );

        if (scenario === "active-specialist") {
          const { subagents } = yield* projections.getThreadRecords(threadId, ["subagents"]);
          assert.lengthOf(subagents, 1);
          assert.include(recovered[0]!.text, subagents[0]!.id);
          assert.include(
            recovered[0]!.text,
            "unrelated work does not wait for the active task.",
            "#298/AC-4 the recovery prefix lets unrelated work go on",
          );
          assert.notInclude(
            recovered[0]!.text,
            "Do not claim that it was delegated or completed.",
            "#298/AC-4 the recovery prefix does not forbid reporting a successful delegation",
          );
          assert.notInclude(
            recovered[0]!.text,
            "Unrelated work remains unstarted",
            "#298/AC-4 the recovery prefix does not hold unrelated work back",
          );
          assert.notInclude(
            recovered[0]!.text,
            "and no specialist remains active",
            "#298/AC-4 the recovery text does not block on an active specialist",
          );
        }
      }
    }).pipe(Effect.provide(layer));
  }),
);

const startRoleThread = Effect.fn("test.startRoleThread")(function* (input: {
  readonly name: string;
  readonly text: string;
  readonly selection: typeof modelSelection;
}) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make(`${input.name}-parent`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`${input.name}-create`),
    threadId,
    projectId: ProjectId.make(`${input.name}-project`),
    title: "Deliver feature",
    modelSelection: input.selection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    agentSelection: ATHENA_FRAMEWORK_AGENT,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`${input.name}-start`),
    threadId,
    messageId: MessageId.make(`${input.name}-user`),
    text: input.text,
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const parent = yield* orchestrator.getThreadProjection(threadId);
  const run = parent.runs[0]!;
  return {
    threadId,
    request: (commandId: string, task: string) => ({
      type: "delegated_task.request" as const,
      commandId: CommandId.make(`${input.name}-${commandId}`),
      parentThreadId: threadId,
      parentRunId: run.id,
      parentNodeId: run.rootNodeId!,
      task,
      modelSelection: input.selection,
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      createdBy: "agent" as const,
      creationSource: "mcp" as const,
    }),
  };
});

const lane = {
  objective: "Plan follow-up migration",
  reason: "Independent planning while the parent implements",
  expectedOutcome: "Return migration plan and risks",
};

it.effect(
  "#818/AC-1 #818/AC-5 #818/AC-7 refuses same-role delegation, with or without a lane",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, request } = yield* startRoleThread({
        name: "refused",
        text: "Athena, implement the feature",
        selection: modelSelection,
      });
      const attempts = [
        request("inherited", "Plan the follow-up"),
        { ...request("named", "Plan the follow-up"), agentSelection: ATHENA_FRAMEWORK_AGENT },
        { ...request("lane", "Start another athena to plan"), lane },
      ];
      for (const attempt of attempts) {
        const error = yield* orchestrator.dispatch(attempt).pipe(Effect.flip);
        assert.equal(error._tag, "OrchestratorDispatchError");
        assert.include(
          String(error._tag === "OrchestratorDispatchError" ? error.cause : ""),
          "self-delegation: athena never starts another athena; do the work in this thread",
        );
      }
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(after.subagents, 0);
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "#818/AC-3 #818/AC-7 records the operator's order on the child and keeps lanes unique",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const name = "ordered";
      const { threadId, request } = yield* startRoleThread({
        name,
        text: "Implement the feature, then start another athena to plan the follow-up",
        selection: modelSelection,
      });
      const accepted = { ...request("accepted", "Plan the follow-up"), lane };
      yield* orchestrator.dispatch(accepted);
      yield* orchestrator.dispatch(accepted);
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(after.subagents, 1);
      assert.equal(after.subagents[0]!.authorizedByMessageId, MessageId.make(`${name}-user`));
      const childId = after.subagents[0]!.childThreadId!;
      const child = yield* orchestrator.getThreadProjection(childId);
      assert.deepEqual(child.thread.taskLane, lane);
      assert.deepEqual(child.thread.agentSelection, ATHENA_FRAMEWORK_AGENT);
      assert.equal(
        (yield* orchestrator
          .dispatch({ ...accepted, commandId: CommandId.make(`${name}-duplicate`) })
          .pipe(Effect.flip))._tag,
        "OrchestratorDispatchError",
      );
      // The child's first message is its parent's, so it holds no order of its own.
      const childRun = child.runs[0]!;
      const nested = yield* orchestrator
        .dispatch({
          ...accepted,
          commandId: CommandId.make(`${name}-nested`),
          parentThreadId: childId,
          parentRunId: childRun.id,
          parentNodeId: childRun.rootNodeId!,
        })
        .pipe(Effect.flip);
      assert.include(
        String(nested._tag === "OrchestratorDispatchError" ? nested.cause : ""),
        "self-delegation: athena",
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("#818/AC-4 #818/AC-7 a round-mode Athena starts one issue-mode Athena per issue", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { threadId, request } = yield* startRoleThread({
      name: "round",
      text: "/round-tl acme/shop #230",
      selection: modelSelection,
    });
    const parent = yield* orchestrator.getThreadProjection(threadId);
    assert.equal(parent.thread.roleMode, "round");
    yield* orchestrator.dispatch(request("first", "mode: issue\nDeliver #12"));
    const after = yield* orchestrator.getThreadProjection(threadId);
    const child = yield* orchestrator.getThreadProjection(after.subagents[0]!.childThreadId!);
    assert.isUndefined(child.thread.roleMode);
    assert.isUndefined(after.subagents[0]!.authorizedByMessageId);
    for (const [id, task] of [
      ["held", "mode: issue\nDeliver #12 again"],
      ["forwarded", "/round-tl acme/shop #230"],
      ["two", "mode: issue\nDeliver #13 and #14"],
    ] as const)
      assert.equal(
        (yield* orchestrator.dispatch(request(id, task)).pipe(Effect.flip))._tag,
        "OrchestratorDispatchError",
      );
    yield* orchestrator.dispatch(request("second", "mode: issue\nDeliver #13"));
    assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).subagents, 2);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("#818/AC-2 #818/AC-4 a role-less thread an Athena opened acts as no other Athena", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const name = "role-less";
    const { threadId } = yield* startRoleThread({
      name,
      text: "Athena, implement the feature",
      selection: modelSelection,
    });
    const openedBy = Effect.fnUntraced(function* (input: {
      readonly id: string;
      readonly openerId: ThreadId;
      readonly text: string;
      readonly agentSelection?: typeof ATHENA_FRAMEWORK_AGENT;
    }) {
      const childId = ThreadId.make(`${name}-${input.id}`);
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${childId}-create`),
        threadId: childId,
        projectId: ProjectId.make(`${name}-project`),
        title: "Opened by an agent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        ...(input.agentSelection === undefined ? {} : { agentSelection: input.agentSelection }),
        createdBy: "agent",
        creationSource: "mcp",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${childId}-start`),
        threadId: childId,
        messageId: MessageId.make(`${childId}-message`),
        senderThreadId: input.openerId,
        text: input.text,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "mcp",
      });
      return yield* orchestrator.getThreadProjection(childId);
    });
    const child = yield* openedBy({ id: "child", openerId: threadId, text: "Plan it" });
    const grandchild = yield* openedBy({
      id: "grandchild",
      openerId: child.thread.id,
      text: "Plan it",
    });

    for (const { thread, runs } of [child, grandchild]) {
      const error = yield* orchestrator
        .dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make(`${thread.id}-delegate`),
          parentThreadId: thread.id,
          parentRunId: runs[0]!.id,
          parentNodeId: runs[0]!.rootNodeId!,
          task: "Plan the follow-up",
          agentSelection: ATHENA_FRAMEWORK_AGENT,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.flip);
      assert.include(
        String(error._tag === "OrchestratorDispatchError" ? error.cause : ""),
        "self-delegation: athena never starts another athena",
      );
      const round = yield* openedBy({
        id: `${thread.id}-round`,
        openerId: thread.id,
        text: "/round-tl acme/shop #230",
        agentSelection: ATHENA_FRAMEWORK_AGENT,
      });
      assert.isUndefined(round.thread.roleMode);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("cancels an obsolete Auto recovery before draining its queued turn", () =>
  Effect.gen(function* () {
    const checked = yield* Deferred.make<void>();
    const layer = makeTestLayer((store) => ({
      ...store,
      getThreadRecords: (...args) =>
        store
          .getThreadRecords(...args)
          .pipe(
            Effect.tap(() =>
              args[2]?.turnItemRunIds?.length === 2 &&
              args[2]?.turnItemTypes?.includes("approval_request")
                ? Deferred.succeed(checked, undefined)
                : Effect.void,
            ),
          ),
    }));
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("auto-stale-recovery");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("stale:create"),
        threadId,
        projectId: ProjectId.make("project:recovery"),
        title: "Auto recovery",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
        createdBy: "user",
        creationSource: "web",
      });
      const send = (id: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(id),
          threadId,
          messageId: MessageId.make(id),
          text: "Check a fictional API",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
        });
      yield* send("stale:original");
      const source = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
      yield* projections.apply({
        id: EventId.make("stale:failed"),
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload: { ...source, status: "failed", completedAt: now },
      });
      yield* send("stale:new-request");
      const newer = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.at(-1)!;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("stale:queue"),
        threadId,
        messageId: MessageId.make(`auto-delegation-recovery:${source.id}`),
        text: "Recover original request",
        attachments: [],
        notification: {
          source: { kind: "system" },
          outcome: "updated",
          summary: "Auto recovery check",
        },
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "queue_after_active" },
      });
      const recovery = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.at(-1)!;
      assert.equal(recovery.status, "queued");
      yield* sink.write({
        events: [
          {
            id: EventId.make("stale:newer-done"),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...newer, status: "completed", completedAt: now },
          },
        ],
      });
      yield* Deferred.await(checked);
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("stale:barrier"),
        threadId,
        title: "Checked obsolete recovery",
      });
      const saved = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
        (run) => run.id === recovery.id,
      )!;
      assert.equal(saved.status, "cancelled");
      assert.isNull(saved.startedAt);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("recovery blocking is durable and cannot be redispatched by a duplicate command", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("recovery-blocked");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("recovery-create"),
      threadId,
      projectId: ProjectId.make("recovery-project"),
      title: "Recover work",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("recovery-message"),
      threadId,
      messageId: MessageId.make("recovery-message"),
      text: "Preserve this objective",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const before = yield* orchestrator.getThreadProjection(threadId);
    const run = before.runs[0]!;
    const now = yield* DateTime.now;
    const recovery = {
      environmentId: EnvironmentId.make("recovery-test"),
      projectId: before.thread.projectId,
      rootRunId: run.id,
      policyRevision: 1,
      maxSwitches: 2,
      switchCount: 0,
      visitedInstanceIds: [],
      deadlineAtMs: DateTime.toEpochMillis(now) + 60_000,
      status: "pending" as const,
      failure: {
        reason: "transient_failure" as const,
        quotaBucket: null,
        delivery: "not_sent" as const,
      },
    };
    yield* store.apply({
      id: EventId.make("recovery-reserved"),
      type: "run.provider-recovery-updated",
      threadId,
      occurredAt: now,
      payload: { runId: run.id, recovery },
    });
    const command = {
      type: "provider-recovery.block" as const,
      commandId: CommandId.make("recovery-block"),
      threadId,
      sourceRunId: run.id,
      reason: "cancelled",
    };
    yield* orchestrator.dispatch(command);
    yield* orchestrator.dispatch(command);
    yield* orchestrator.dispatch({
      type: "provider-recovery.dispatch",
      commandId: CommandId.make("recovery-late"),
      threadId,
      sourceRunId: run.id,
      modelSelection,
      eligibilityCheckedAtMs: DateTime.toEpochMillis(now),
      eligibilityExpiresAtMs: DateTime.toEpochMillis(now) + 30_000,
      accountId: "synthetic-account",
      quotaBucket: "synthetic",
      transition: "fresh",
    });
    const after = yield* orchestrator.getThreadProjection(threadId);
    assert.lengthOf(after.runs, 1);
    assert.equal(after.runs[0]?.providerRecovery?.status, "blocked");
    assert.equal(after.runs[0]?.providerRecovery?.blockedReason, "cancelled");
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([false, true])(
  "Stop on a dispatched recovery source preserves unrelated work (%s)",
  (unrelated) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("recovery-source-stop");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("source-stop-create"),
        threadId,
        projectId: ProjectId.make("recovery-project"),
        title: "Recover work",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("source-stop-message"),
        threadId,
        messageId: MessageId.make("source-stop-message"),
        text: "Original objective",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const before = yield* orchestrator.getThreadProjection(threadId);
      const source = before.runs[0]!;
      const now = yield* DateTime.now;
      const successorId = RunId.make("recovery-reserved-successor");
      const unrelatedId = RunId.make("later-unrelated-work");
      const recovery = {
        environmentId: EnvironmentId.make("test"),
        projectId: before.thread.projectId,
        rootRunId: source.id,
        policyRevision: 1,
        maxSwitches: 2,
        switchCount: 0,
        visitedInstanceIds: [],
        deadlineAtMs: DateTime.toEpochMillis(now) + 60_000,
        status: "dispatched" as const,
        targetRunId: successorId,
        failure: {
          reason: "transient_failure" as const,
          quotaBucket: null,
          delivery: "not_sent" as const,
        },
      };
      yield* store.apply({
        id: EventId.make("source-stop-failed"),
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload: { ...source, status: "failed", completedAt: now, providerRecovery: recovery },
      });
      yield* store.apply({
        id: EventId.make("source-stop-reserved"),
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: {
          ...source,
          id: successorId,
          ordinal: source.ordinal + 1,
          status: "starting",
          providerRecovery: {
            ...recovery,
            sourceRunId: source.id,
            status: "running",
            switchCount: 1,
          },
        },
      });
      if (unrelated)
        yield* store.apply({
          id: EventId.make("source-stop-unrelated"),
          type: "run.created",
          threadId,
          occurredAt: now,
          payload: { ...source, id: unrelatedId, ordinal: source.ordinal + 2, status: "running" },
        });
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("source-stop"),
        threadId,
        runId: source.id,
      });
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("source-stop-again"),
        threadId,
        runId: source.id,
      });
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        after.runs.find((run) => run.id === source.id)?.providerRecovery?.status,
        "blocked",
      );
      assert.equal(
        after.runs.find((run) => run.id === successorId)?.providerRecovery?.status,
        "blocked",
      );
      assert.isTrue(yield* store.hasRunInterruptRequest(threadId, source.id));
      assert.isTrue(yield* store.hasRunInterruptRequest(threadId, successorId));
      if (unrelated) {
        assert.equal(after.runs.find((run) => run.id === unrelatedId)?.status, "running");
        assert.isFalse(yield* store.hasRunInterruptRequest(threadId, unrelatedId));
      }
    }).pipe(Effect.provide(layerTest)),
);

it.effect("blocks reserved recovery after the builder changes its agent", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("recovery-blocked");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("recovery-create"),
      threadId,
      projectId: ProjectId.make("recovery-project"),
      title: "Recover work",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("recovery-message"),
      threadId,
      messageId: MessageId.make("recovery-message"),
      text: "Preserve this objective",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const before = yield* orchestrator.getThreadProjection(threadId);
    const run = before.runs[0]!;
    const now = yield* DateTime.now;
    const recovery = {
      agentId: before.thread.agentSelection?.id ?? null,
      environmentId: EnvironmentId.make("recovery-test"),
      projectId: before.thread.projectId,
      rootRunId: run.id,
      policyRevision: 1,
      maxSwitches: 2,
      switchCount: 0,
      visitedInstanceIds: [],
      deadlineAtMs: DateTime.toEpochMillis(now) + 60_000,
      status: "pending" as const,
      failure: {
        reason: "transient_failure" as const,
        quotaBucket: null,
        delivery: "not_sent" as const,
      },
    };
    yield* store.apply({
      id: EventId.make("recovery-reserved"),
      type: "run.provider-recovery-updated",
      threadId,
      occurredAt: now,
      payload: { runId: run.id, recovery },
    });
    yield* store.apply({
      id: EventId.make("recovery-agent-change"),
      type: "thread.metadata-updated",
      threadId,
      occurredAt: now,
      payload: {
        ...before.thread,
        agentSelection: { ...ATHENA_FRAMEWORK_AGENT, id: "ahrena-engineering-delivery:themis" },
      },
    });
    yield* orchestrator.dispatch({
      type: "provider-recovery.dispatch",
      commandId: CommandId.make("recovery-late"),
      threadId,
      sourceRunId: run.id,
      modelSelection,
      eligibilityCheckedAtMs: DateTime.toEpochMillis(now),
      eligibilityExpiresAtMs: DateTime.toEpochMillis(now) + 30_000,
      accountId: "synthetic-account",
      quotaBucket: "synthetic",
      transition: "fresh",
    });
    const after = yield* orchestrator.getThreadProjection(threadId);
    assert.lengthOf(after.runs, 1);
    assert.equal(after.runs[0]?.providerRecovery?.status, "blocked");
    assert.equal(after.runs[0]?.providerRecovery?.blockedReason, "agent_changed");
  }).pipe(Effect.provide(layerTest)),
);

// The runs here are on the Codex adapter, which is offered no user files; the Claude run is below.
const ADMINISTRATIVE_CONTEXT = autoRestrictedInstructions({ userFiles: false }).administrative;
const ADMINISTRATIVE_TOPICS_CONTEXT = autoRestrictedInstructions({
  userFiles: false,
}).administrativeTopics;
const APPROVED_DRAFT_REPLY =
  "Final text:\n```draft\nHi Ana, the report is ready.\n```\nOk to send it?";
const APPROVED_SEND_DRAFT = { id: "runtime:draft#1", text: "Hi Ana, the report is ready." };
// The user's approval as a comment on a quote of the draft, from this thread or another one.
const approvingQuote = (threadId: string) =>
  serializeAssistantCitation({
    version: 1,
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make(threadId),
    messageId: MessageId.make("runtime:draft"),
    text: "the report is ready",
    start: 0,
    end: 19,
    prefix: "",
    suffix: "",
    comment: "pode",
  });

const DIRECT_ANSWER_CONTEXT =
  "The runtime recorded a direct answer: no specialist work was accepted. Do the task yourself in this chat with your tools.";

it.effect.each([
  "delegate",
  "consult",
  "continue",
  "continue-topics",
  "parallel",
  "stopped",
  "late-attempt",
  "persistence-failure",
  "planner-codex",
  "planner-claude",
  "planner-stopped",
  "planner-read-failure",
  "planner-no-go-signal",
  "planner-restart",
  "planner-restart-missing",
  "planner-restart-cycle",
  "planner-restart-depth",
  "planner-restart-legacy",
  "planner-manual",
  "planner-compatible",
  "planner-missing-worktree",
  "planner-short-reply",
  "planner-short-reply-ad-hoc",
  "planner-question-hint",
  "planner-lazy",
  "planner-unroutable",
  "planner-disabled",
  "queued-intake",
  "queued-compact",
  "steer-restart",
  "steer-compact",
  "delegate-next",
  "delegate-parallel",
  "delegate-topics",
  "permission-declined",
  "permission-pending",
  "consult-empty",
  "consult-empty-topics",
  "consult-topics",
  "permission-declined-topics",
  "answer-direct",
  "answer-with-topics",
  "answer-approved-send",
  "answer-approved-send-no-reply",
  "answer-approved-send-citation",
  "answer-approved-send-other-thread",
  "answer-approved-send-unknown-draft",
  "answer-requested-thread-send",
  "answer-agent-requested-thread-send",
  "answer-handoff-requested-thread-send",
  "answer-async-answer-requested-thread-send",
  "answer-quoted-requested-thread-send",
  "planner-approved-send",
  "planner-requested-thread-send",
] as const)("Auto runtime persists $0 decisions before a provider can reply", (scenario) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make(`runtime-auto-${scenario}`);
    const now = yield* DateTime.now;
    const attachments = [
      {
        type: "image" as const,
        id: ChatAttachmentId.make("runtime-image"),
        name: "diagram.png",
        mimeType: "image/png",
        sizeBytes: 100,
      },
    ];
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("runtime:create"),
      threadId,
      projectId: ProjectId.make("project:runtime"),
      title: "Auto request",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: scenario === "planner-missing-worktree" ? "/missing-worktree" : null,
      agentSelection:
        scenario === "planner-manual"
          ? ATHENA_FRAMEWORK_AGENT
          : scenario === "planner-compatible"
            ? null
            : DEFAULT_FRAMEWORK_AGENT,
      createdBy: "user",
      creationSource: "web",
    });
    if (
      (scenario.startsWith("answer-approved-send") &&
        scenario !== "answer-approved-send-no-reply") ||
      scenario === "planner-approved-send"
    ) {
      const earlier = DateTime.subtract(now, { seconds: 10 });
      yield* projections.apply({
        id: EventId.make("event:runtime:draft"),
        type: "message.updated",
        threadId,
        occurredAt: earlier,
        payload: {
          id: MessageId.make("runtime:draft"),
          threadId,
          runId: null,
          nodeId: null,
          createdBy: "agent",
          creationSource: "server",
          role: "assistant",
          text: APPROVED_DRAFT_REPLY,
          attachments: [],
          streaming: false,
          createdAt: earlier,
          updatedAt: earlier,
        },
      });
    }
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("runtime:first"),
      threadId,
      messageId: MessageId.make(
        scenario.startsWith("answer-handoff")
          ? "handoff:runtime"
          : scenario.startsWith("answer-async-answer")
            ? "async-answer:runtime"
            : "runtime:first",
      ),
      text:
        scenario === "steer-compact" || scenario === "queued-compact"
          ? "/compact"
          : scenario === "consult-empty-topics"
            ? CONTINUE_TOPICS_MESSAGE
            : scenario === "consult-empty"
              ? "Which agents are available?"
              : scenario === "answer-direct" || scenario === "answer-with-topics"
                ? "What does useMemo do?"
                : scenario === "answer-approved-send-citation"
                  ? approvingQuote(threadId)
                  : scenario === "answer-approved-send-other-thread"
                    ? approvingQuote("another-thread")
                    : scenario === "answer-approved-send" ||
                        scenario === "answer-approved-send-unknown-draft" ||
                        scenario === "answer-approved-send-no-reply" ||
                        scenario === "planner-approved-send"
                      ? "Isso, manda a mensagem completa"
                      : scenario === "answer-quoted-requested-thread-send"
                        ? "> Avisa a thread 'Release' que o pipeline ficou pronto"
                        : scenario.endsWith("requested-thread-send")
                          ? "Avisa a thread 'Release' que o pipeline ficou pronto"
                          : scenario === "delegate-topics"
                            ? AUTO_TOPICS_MESSAGE
                            : scenario === "planner-no-go-signal"
                              ? "Investigate an API failure"
                              : "Investigate an API failure, pode seguir.",
      attachments: scenario === "steer-compact" || scenario === "queued-compact" ? [] : attachments,
      createdBy: scenario === "answer-agent-requested-thread-send" ? "agent" : "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
    });
    const first = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
    const initial = {
      type: "auto.request.resolve" as const,
      commandId: CommandId.make("runtime:route"),
      threadId,
      runId: first.id,
      attemptId: first.activeAttemptId!,
      childThreadId: null,
      proposal: {
        action: "delegate" as const,
        taskId: null,
        agentSelection: ATHENA_FRAMEWORK_AGENT,
        handoff:
          scenario === "delegate-topics"
            ? TOPICS_LEAKING_HANDOFF
            : "Read only; diagnose the failure.",
        ...(scenario === "delegate-topics" ? { topics: AUTO_TOPICS } : {}),
      },
    };
    if (scenario === "consult-empty" || scenario === "consult-empty-topics") {
      yield* orchestrator.dispatch({
        ...initial,
        proposal: {
          action: "consult",
          taskId: null,
          agentSelection: null,
          handoff: "Explain available roles.",
          approvedSend: true,
          requestedThreadSend: true,
          requestedOperationalAction: true,
          ...(scenario === "consult-empty-topics" ? { topics: CONTINUE_TOPICS } : {}),
        },
      });
      const saved = (yield* projections.getRun(threadId, first.id))!.autoSpecialistInteraction!;
      assert.equal(saved.resolution, "coordination");
      assert.equal(saved.runtimeDecision?.action, "consult");
      assert.isUndefined(
        saved.runtimeDecision?.approvedSend,
        "#571/AC-1 a decision that is not an answer never records an approved send",
      );
      assert.isUndefined(
        saved.runtimeDecision?.requestedThreadSend,
        "#606/AC-1 a decision that is not an answer never records a requested thread send",
      );
      assert.isUndefined(
        saved.runtimeDecision?.requestedOperationalAction,
        "#662/AC-3 a decision that is not an answer never records a requested action",
      );
      assert.include(saved.runtimeDecision?.context, "run commands that write");
      assert.include(saved.runtimeDecision?.context, "read-only shell lookups");
      if (scenario === "consult-empty-topics")
        assert.equal(
          saved.runtimeDecision?.context,
          `${ADMINISTRATIVE_TOPICS_CONTEXT}\n${autoSkill("following-up")}${withRemainingTopics("", { first: CONTINUE_TOPICS[0], remaining: [CONTINUE_TOPICS[1]] }, "resolved")}`,
          "#298/AC-2 the remaining topic reaches Auto after a base sentence that does not forbid it",
        );
      else
        assert.equal(
          saved.runtimeDecision?.context,
          `${ADMINISTRATIVE_CONTEXT}\n${autoSkill("following-up")}`,
          "#298/AC-3 no topics, the administrative context as before",
        );
      assert.lengthOf((yield* projections.getThreadRecords(threadId, ["subagents"])).subagents, 0);
      return;
    }
    if (
      scenario === "answer-direct" ||
      scenario === "answer-with-topics" ||
      (scenario.endsWith("requested-thread-send") && scenario.startsWith("answer-")) ||
      scenario.startsWith("answer-approved-send")
    ) {
      yield* orchestrator.dispatch({
        ...initial,
        proposal: {
          action: "answer",
          taskId: null,
          agentSelection: null,
          handoff: "Explain useMemo.",
          ...(scenario === "answer-with-topics" ? { topics: CONTINUE_TOPICS } : {}),
          ...(scenario.endsWith("requested-thread-send")
            ? { requestedThreadSend: true, requestedOperationalAction: true }
            : {}),
          ...(scenario.startsWith("answer-approved-send")
            ? {
                approvedSend: true,
                approvedDraftId:
                  scenario === "answer-approved-send-unknown-draft"
                    ? "runtime:draft#2"
                    : APPROVED_SEND_DRAFT.id,
              }
            : {}),
        },
      });
      const saved = (yield* projections.getRun(threadId, first.id))!.autoSpecialistInteraction!;
      assert.equal(saved.resolution, "coordination");
      assert.equal(saved.runtimeDecision?.action, "answer");
      const bound =
        scenario === "answer-approved-send" || scenario === "answer-approved-send-citation";
      assert.equal(
        saved.runtimeDecision?.approvedSend,
        bound ? true : undefined,
        "#601/AC-5 only an approval bound to a shown draft of this thread is recorded",
      );
      assert.deepEqual(
        saved.runtimeDecision?.sendDraft,
        bound ? APPROVED_SEND_DRAFT : undefined,
        "#601/AC-3 the decision stores the approved draft's id and exact text",
      );
      const asked = scenario === "answer-requested-thread-send";
      assert.equal(
        saved.runtimeDecision?.requestedThreadSend,
        asked ? true : undefined,
        "#606/AC-1 only a person's own request records the requested thread send",
      );
      assert.equal(
        saved.runtimeDecision?.requestedOperationalAction,
        asked ? true : undefined,
        "#662/AC-3 only a person's own request records the requested action",
      );
      if (bound)
        assert.include(
          saved.runtimeDecision?.context,
          `The user approved draft ${APPROVED_SEND_DRAFT.id}`,
        );
      else if (saved.runtimeDecision?.requestedThreadSend === true)
        assert.include(saved.runtimeDecision?.context, "send it with ahrena_thread_send");
      else
        assert.equal(
          saved.runtimeDecision?.context,
          DIRECT_ANSWER_CONTEXT,
          "#298/AC-3 an answer that carries topics gets the plain direct-answer context",
        );
      assert.lengthOf((yield* projections.getThreadRecords(threadId, ["subagents"])).subagents, 0);
      return;
    }
    if (scenario.startsWith("planner")) {
      let proposals = 0;
      let lastPrompt = "";
      const entered = yield* Deferred.make<void>();
      const released = yield* Deferred.make<void>();
      const textGeneration = TextGenerationOperations.fromRunner("AutoTest", (request) =>
        Effect.gen(function* () {
          proposals += 1;
          lastPrompt = request.prompt;
          assert.deepEqual(request.modelSelection, modelSelection);
          assert.equal(request.cwd, "/repo");
          if (scenario === "planner-stopped") {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(released);
          }
          return yield* TextGenerationOperations.decodeJsonReply(
            request,
            "AutoTest",
            JSON.stringify({
              topics: null,
              approvedSend: false,
              approvedDraftId: null,
              requestedThreadSend: false,
              requestedOperationalAction: false,
              noCanonicalFit: null,
              ...(scenario === "planner-requested-thread-send"
                ? {
                    action: "answer",
                    taskId: null,
                    agentSelection: null,
                    handoff: "Send the message to the thread.",
                    requestedThreadSend: true,
                    requestedOperationalAction: true,
                  }
                : scenario === "planner-approved-send"
                  ? {
                      action: "answer",
                      taskId: null,
                      agentSelection: null,
                      handoff: "Send the approved Slack message.",
                      approvedSend: true,
                      approvedDraftId: APPROVED_SEND_DRAFT.id,
                    }
                  : scenario === "planner-no-go-signal"
                    ? {
                        ...initial.proposal,
                        approvedSend: true,
                        requestedThreadSend: true,
                        requestedOperationalAction: true,
                      }
                    : scenario === "planner-short-reply-ad-hoc"
                      ? {
                          ...initial.proposal,
                          agentSelection: null,
                          noCanonicalFit: NO_CANONICAL_FIT,
                        }
                      : initial.proposal),
            }),
          ).pipe(
            Effect.mapError(
              (cause) =>
                new TextGenerationError({
                  operation: request.operation,
                  detail: "Invalid test proposal",
                  cause,
                }),
            ),
          );
        }),
      );
      // Lazily loaded providers (Antigravity, OpenCode, Cursor, ...) wrap their text generation.
      const { generateAutoCoordination: _routing, ...withoutRouting } = textGeneration;
      const lazyTextGeneration =
        scenario === "planner-lazy" || scenario === "planner-unroutable"
          ? yield* makeLazyProviderTextGeneration({
              driver: ProviderDriverKind.make("antigravity"),
              load: Effect.succeed<ProviderTextGeneration>(
                scenario === "planner-lazy" ? textGeneration : withoutRouting,
              ),
            }).pipe(Scope.provide(yield* Scope.make()))
          : textGeneration;
      const instance = {
        instanceId,
        driverKind: ProviderDriverKind.make(
          scenario === "planner-claude" ? "claudeAgent" : "codex",
        ),
        continuationIdentity: {
          driverKind: ProviderDriverKind.make("codex"),
          continuationKey: "test",
        },
        displayName: "Test",
        enabled: scenario !== "planner-disabled",
        snapshot: {} as ProviderInstance["snapshot"],
        orchestrationAdapter: adapter,
        textGeneration: lazyTextGeneration,
      } satisfies ProviderInstance;
      // Fresh: the runtime layer already memoized a real AutoCoordinationService on the real stores.
      const routeLayer = Layer.fresh(AutoCoordinationService.layer).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              ProjectionStore.ProjectionStoreV2,
              scenario === "planner-read-failure"
                ? {
                    ...projections,
                    getThreadRecords: () =>
                      Effect.fail(new ProjectionStore.ProjectionStoreReadError({ threadId })),
                  }
                : projections,
            ),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: (command) => orchestrator.dispatch(command),
            }),
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              getInstance: () => Effect.succeed(instance),
            }),
            ProviderInstallationGate.layer,
            ServerSettings.layerTest(),
            Layer.mock(ProjectStore.ProjectStoreV2)({
              get: () =>
                Effect.succeedSome({
                  projectId: ProjectId.make("project:runtime"),
                  title: "Test",
                  workspaceRoot: "/repo",
                  defaultModelSelection: modelSelection,
                  defaultThreadEnvMode: null,
                  hasCustomTitle: false,
                  autoPull: false,
                  faviconPath: null,
                  projectIcon: null,
                  scripts: [],
                  trackedFolders: [],
                  pinnedAt: null,
                  archivedAt: null,
                  deletedAt: null,
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:00:00.000Z",
                }),
            }),
          ),
        ),
      );
      const prepare = (runId: RunId) =>
        Effect.gen(function* () {
          const coordinator = yield* AutoCoordinationService.AutoCoordinationService;
          yield* coordinator.prepare(threadId, runId);
        }).pipe(Effect.provide(routeLayer));
      if (scenario === "planner-stopped") {
        const fiber = yield* prepare(first.id).pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        yield* orchestrator.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("runtime:stop-planner"),
          threadId,
          stopDelegatedTasks: false,
        });
        yield* Deferred.succeed(released, undefined);
        assert.isTrue(Exit.isFailure(yield* Fiber.await(fiber)));
        assert.lengthOf(
          (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents,
          0,
        );
        return;
      }
      if (scenario === "planner-read-failure") {
        const failure = yield* Effect.exit(prepare(first.id));
        assert.isTrue(Exit.isFailure(failure));
        assert.equal(proposals, 0);
        assert.isUndefined(
          (yield* projections.getRun(threadId, first.id))!.autoSpecialistInteraction,
        );
        return;
      }
      if (scenario === "planner-approved-send") {
        yield* prepare(first.id);
        assert.equal(proposals, 1);
        const decision = (yield* projections.getRun(threadId, first.id))!.autoSpecialistInteraction
          ?.runtimeDecision;
        assert.equal(decision?.action, "answer");
        assert.equal(
          decision?.approvedSend,
          true,
          "#571/AC-1 the router's own answer carries its approval to the recorded decision",
        );
        assert.deepEqual(decision?.sendDraft, APPROVED_SEND_DRAFT);
        assert.include(lastPrompt, `"draftId":"${APPROVED_SEND_DRAFT.id}","inLastReply":true`);
        return;
      }
      if (scenario === "planner-requested-thread-send") {
        yield* prepare(first.id);
        assert.equal(proposals, 1);
        const decision = (yield* projections.getRun(threadId, first.id))!.autoSpecialistInteraction
          ?.runtimeDecision;
        assert.equal(decision?.action, "answer");
        assert.equal(
          decision?.requestedThreadSend,
          true,
          "#606/AC-1 the router's own answer carries the ask to the recorded decision",
        );
        assert.equal(
          decision?.requestedOperationalAction,
          true,
          "#662/AC-3 the router's own answer carries the requested action",
        );
        return;
      }
      if (scenario === "planner-no-go-signal") {
        yield* prepare(first.id);
        assert.equal(proposals, 1);
        const decision = (yield* projections.getRun(threadId, first.id))!.autoSpecialistInteraction
          ?.runtimeDecision;
        assert.equal(
          decision?.action,
          "answer",
          "#482/AC-1 a delegate proposal with no go signal becomes an answer",
        );
        assert.isUndefined(
          decision?.approvedSend,
          "#571/AC-1 an answer made of a delegation never carries an approved send",
        );
        assert.isUndefined(
          decision?.requestedThreadSend,
          "#606/AC-1 an answer made of a delegation never carries a requested thread send",
        );
        assert.isUndefined(
          decision?.requestedOperationalAction,
          "#662/AC-3 an answer made of a delegation never carries a requested action",
        );
        assert.lengthOf(
          (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents,
          0,
        );
        return;
      }
      if (scenario === "planner-unroutable" || scenario === "planner-disabled") {
        const error = yield* Effect.flip(prepare(first.id));
        assert.equal(
          error._tag === "ProviderTurnStartError" ? error.definitiveReason : error._tag,
          "This provider cannot route in Auto; choose another model.",
          "#857/AC-2 a provider that cannot route says so instead of asking for a retry",
        );
        assert.equal(proposals, 0);
        return;
      }
      yield* prepare(first.id);
      yield* prepare(first.id);
      if (scenario === "planner-manual" || scenario === "planner-compatible") {
        assert.equal(proposals, 0);
        assert.lengthOf(
          (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents,
          0,
        );
        return;
      }
      assert.equal(proposals, 1, "#857/AC-1 a lazily loaded provider routes the Auto request");
      assert.equal(
        (yield* projections.getRun(threadId, first.id))!.autoSpecialistInteraction?.runtimeDecision
          ?.action,
        "delegate",
      );
      if (scenario.startsWith("planner-short-reply") || scenario === "planner-question-hint") {
        const asked = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
        yield* projections.apply({
          id: EventId.make("runtime:asked"),
          type: "subagent.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...asked,
            status: "completed",
            result: "Three gaps found.\nQuais destes itens vamos resolver?",
            completedAt: now,
            updatedAt: now,
          },
        });
        yield* projections.apply({
          id: EventId.make("runtime:asked-finish"),
          type: "run.updated",
          threadId,
          occurredAt: now,
          payload: { ...first, status: "completed", completedAt: now },
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("runtime:short-reply"),
          threadId,
          messageId: MessageId.make("runtime:short-reply"),
          text:
            scenario === "planner-question-hint" ? "pode fazer a pesquisa sobre leões" : "todos",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
        });
        const replyRun = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
          (item) => item.id !== first.id,
        )!;
        yield* prepare(replyRun.id);
        const routed = (yield* projections.getRun(threadId, replyRun.id))!
          .autoSpecialistInteraction;
        if (scenario === "planner-question-hint") {
          // Not an answer's shape: the model decides, told which task asked.
          assert.equal(proposals, 2);
          assert.include(
            lastPrompt,
            `The latest finished task ${JSON.stringify(asked.id)} ended with a question to the user.`,
          );
          assert.equal(routed?.runtimeDecision?.action, "delegate");
          return;
        }
        assert.equal(proposals, 1);
        assert.equal(routed?.runtimeDecision?.action, "continue");
        assert.equal(routed?.taskId, asked.id);
        if (scenario === "planner-short-reply-ad-hoc") {
          assert.equal(routed?.kind, "followup", "#803/AC-2 #800/AC-2 the reply reaches the child");
          assert.include(routed?.runtimeDecision?.context, "ad hoc agent");
        }
        assert.isUndefined(
          routed?.runtimeDecision?.approvedSend,
          "#571/AC-1 the short-reply bypass builds its own proposal and never carries an approved send",
        );
        assert.isUndefined(
          routed?.runtimeDecision?.requestedThreadSend,
          "#606/AC-1 the short-reply bypass never carries a requested thread send",
        );
        assert.isUndefined(
          routed?.runtimeDecision?.requestedOperationalAction,
          "#662/AC-3 the short-reply bypass never carries a requested action",
        );
        return;
      }
      if (
        [
          "planner-restart-missing",
          "planner-restart-cycle",
          "planner-restart-depth",
          "planner-restart-legacy",
        ].includes(scenario)
      ) {
        if (scenario === "planner-restart-legacy")
          yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = json_remove(payload_json, '$.autoSpecialistInteraction') WHERE run_id = ${first.id}`;
        let previousId = first.id;
        let resumed = first;
        const depth = scenario === "planner-restart-depth" ? 34 : 1;
        for (let index = 0; index < depth; index += 1) {
          const id = RunId.make(`runtime:history:${index}`);
          resumed = {
            ...first,
            id,
            ordinal: index + 2,
            restartContinuationOfRunId:
              scenario === "planner-restart-missing"
                ? RunId.make("missing-source")
                : scenario === "planner-restart-cycle"
                  ? id
                  : previousId,
          };
          yield* projections.apply({
            id: EventId.make(`runtime:history:${index}`),
            type: "run.created",
            threadId,
            occurredAt: now,
            payload: resumed,
          });
          previousId = id;
        }
        const result = yield* Effect.exit(prepare(resumed.id));
        assert.equal(Exit.isSuccess(result), scenario === "planner-restart-legacy");
        assert.equal(proposals, 1);
        assert.lengthOf(
          (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents,
          1,
        );
        if (scenario === "planner-restart-legacy")
          assert.equal(
            (yield* projections.getRun(threadId, resumed.id))!.autoSpecialistInteraction
              ?.runtimeDecision?.action,
            "consult",
          );
        else
          assert.isUndefined(
            (yield* projections.getRun(threadId, resumed.id))!.autoSpecialistInteraction,
          );
        return;
      }
      if (scenario === "planner-restart") {
        let previous = first;
        for (const ordinal of [2, 3]) {
          const resumed = {
            ...first,
            id: RunId.make(`runtime:restart:${ordinal}`),
            ordinal,
            restartContinuationOfRunId: previous.id,
          };
          yield* projections.apply({
            id: EventId.make(`runtime:restart-created:${ordinal}`),
            type: "run.created",
            threadId,
            occurredAt: now,
            payload: resumed,
          });
          yield* prepare(resumed.id);
          assert.equal(
            (yield* projections.getRun(threadId, resumed.id))!.autoSpecialistInteraction
              ?.runtimeDecision?.action,
            "consult",
          );
          previous = resumed;
        }
        assert.equal(proposals, 1);
      }
      assert.lengthOf((yield* projections.getThreadRecords(threadId, ["subagents"])).subagents, 1);
      return;
    }
    if (scenario === "persistence-failure") {
      yield* sql`CREATE TRIGGER reject_auto_receipt BEFORE INSERT ON orchestration_command_receipts BEGIN SELECT RAISE(ABORT, 'simulated persistence failure'); END`;
      assert.isTrue(Exit.isFailure(yield* Effect.exit(orchestrator.dispatch(initial))));
      const unchanged = yield* projections.getThreadRecords(threadId, ["runs", "subagents"]);
      assert.lengthOf(unchanged.subagents, 0);
      assert.isUndefined(unchanged.runs[0]!.autoSpecialistInteraction);
      yield* sql`DROP TRIGGER reject_auto_receipt`;
    }
    const accepted = yield* Effect.all(
      [
        orchestrator.dispatch(initial),
        orchestrator.dispatch({ ...initial, commandId: CommandId.make("runtime:concurrent") }),
      ],
      { concurrency: "unbounded" },
    );
    const firstReceipt = (yield* projections.getRun(threadId, first.id))!
      .autoSpecialistInteraction!;
    assert.equal(firstReceipt.runtimeDecision?.action, "delegate");
    assert.equal(firstReceipt.runtimeDecision?.requestId, first.userMessageId);
    assert.lengthOf((yield* projections.getThreadRecords(threadId, ["subagents"])).subagents, 1);
    const replayed = yield* orchestrator.dispatch(initial);
    assert.isTrue(replayed.replayed);
    assert.equal(replayed.sequence, accepted[0]!.sequence);
    const delegated = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
    if (scenario === "delegate-topics") {
      assert.include(delegated.prompt, AUTO_TOPICS[0]!, "#298/AC-1 first child has its topic");
      assert.notInclude(delegated.prompt, AUTO_TOPICS_MESSAGE, "#298/AC-1 not the whole message");
      assert.notInclude(delegated.prompt, AUTO_TOPICS[1]!, "#298/AC-1 not the second topic");
      assert.notInclude(delegated.prompt, AUTO_TOPICS[2]!, "#298/AC-1 not the third topic");
      assert.notInclude(
        delegated.prompt,
        "Scope note",
        "#298/AC-1 the router's handoff is not forwarded with topics",
      );
      assert.include(delegated.prompt, TOPIC_DELEGATION_HANDOFF, "#298/AC-1 neutral handoff");
      const context = firstReceipt.runtimeDecision?.context ?? "";
      assert.include(context, AUTO_TOPICS[1]!, "#298/AC-2 second topic reaches Auto");
      assert.include(context, AUTO_TOPICS[2]!, "#298/AC-2 third topic reaches Auto");
      assert.include(
        context,
        `Already routed by the runtime, not to be routed again: ${AUTO_TOPICS[0]}`,
        "#298/AC-2 the already-routed topic is named for Auto",
      );
      assert.lengthOf(
        context.split(AUTO_TOPICS[0]!),
        2,
        "#298/AC-2 the first topic appears only on the already-routed line",
      );
      return;
    }
    if (scenario === "delegate" || scenario === "persistence-failure") {
      assert.include(delegated.prompt, "Investigate an API failure", "#298/AC-3 whole message");
      assert.include(
        delegated.prompt,
        "Read only; diagnose the failure.",
        "#298/AC-3 the handoff is forwarded as before",
      );
      assert.equal(
        firstReceipt.runtimeDecision?.context,
        acceptedDelegationContext(ATHENA_FRAMEWORK_AGENT.id),
        "#298/AC-3 context as before",
      );
      // The router hands over the person's own words as the task, so the child is not named
      // from them: it takes a neutral name until the thread-title generator names its subject.
      const routed = (yield* projections.getThreadRecords(delegated.childThreadId!, ["messages"]))
        .thread;
      const userText = "Investigate an API failure, pode seguir.";
      assert.notInclude(routed.title, "Investigate", "#551/AC-5 not the user's message");
      assert.isFalse(userText.startsWith(routed.title), "#551/AC-5 not a prefix of the message");
      assert.isDefined(
        routed.titleRegeneration,
        "#551/AC-5 the existing title generator is armed for the child",
      );
      return;
    }
    if (scenario === "steer-compact") {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("runtime:steer"),
        threadId,
        messageId: MessageId.make("runtime:steer"),
        text: "A separate request",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "steer_active", targetRunId: first.id },
      });
      const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
      assert.notEqual(
        runs.find((item) => item.id === first.id)!.status,
        "interrupted",
        "#429 a native maintenance command is not stopped by a steer",
      );
      assert.equal(
        runs.find((item) => item.userMessageId === MessageId.make("runtime:steer"))!.status,
        "queued",
        "#429 the send waits behind the maintenance command",
      );
      return;
    }
    if (scenario === "steer-restart") {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("runtime:steer"),
        threadId,
        messageId: MessageId.make("runtime:steer"),
        text: "A separate request",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "steer_active", targetRunId: first.id },
      });
      const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
      const restarted = runs.find((item) => item.userMessageId === MessageId.make("runtime:steer"));
      assert.isDefined(restarted, "#429/AC-1 the steer starts its own run");
      assert.notEqual(restarted!.id, first.id);
      assert.equal(
        runs.find((item) => item.id === first.id)!.status,
        "interrupted",
        "#429/AC-1 the active run is stopped, not steered",
      );
      assert.equal(restarted!.queuePosition, 1, "#429/AC-1 the message goes first");
      assert.isNotTrue(restarted!.queueHeld, "#429/AC-1 nothing holds the message");
      assert.isUndefined(restarted!.steerWhenReadyRunId, "#429/AC-1 the message is not parked");
      assert.isUndefined(
        restarted!.autoSpecialistInteraction,
        "#429/AC-4 the new run has no borrowed coordination receipt",
      );
      return;
    }
    if (scenario === "queued-intake" || scenario === "queued-compact") {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("runtime:steer"),
        threadId,
        messageId: MessageId.make("runtime:steer"),
        text: "A separate request",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "queue_after_active" },
      });
      const queued = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
        (item) => item.id !== first.id,
      )!;
      assert.equal(queued.status, "queued");
      assert.isUndefined(queued.autoSpecialistInteraction);
      const promote = {
        type: "queued-message.promote-to-steer" as const,
        threadId,
        queuedRunId: queued.id,
        targetRunId: first.id,
      };
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(
            orchestrator.dispatch({
              ...promote,
              commandId: CommandId.make("runtime:promote-unattended"),
              unattended: true,
            }),
          ),
        ),
        "#1358/AC-2 a scheduled promotion never stops an Auto run",
      );
      yield* orchestrator.dispatch({
        ...promote,
        commandId: CommandId.make("runtime:promote"),
      });
      const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
      const sent = runs.find((item) => item.id === queued.id)!;
      if (scenario === "queued-compact") {
        assert.notEqual(
          runs.find((item) => item.id === first.id)!.status,
          "interrupted",
          "#1358/AC-2 Send now does not stop a native maintenance command",
        );
        assert.equal(sent.queuePosition, 1, "#1358/AC-2 the message runs next");
        return;
      }
      assert.equal(
        runs.find((item) => item.id === first.id)!.status,
        "interrupted",
        "#1358/AC-1 Send now stops the active run",
      );
      assert.notEqual(sent.status, "cancelled", "#1358/AC-1 the message starts its own run");
      assert.equal(sent.queuePosition, 1, "#1358/AC-1 the message goes first");
      assert.isNotTrue(sent.queueHeld, "#1358/AC-1 nothing holds the message");
      assert.isUndefined(sent.steerWhenReadyRunId, "#1358/AC-1 the message is not parked");
      return;
    }

    const task = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
    if (scenario === "delegate-next" || scenario === "delegate-parallel") {
      if (scenario === "delegate-next")
        yield* projections.apply({
          id: EventId.make("runtime:specialist-completed"),
          type: "subagent.updated",
          threadId,
          occurredAt: now,
          payload: { ...task, status: "completed", completedAt: now, updatedAt: now },
        });
      const next = {
        type: "delegated_task.request" as const,
        commandId: CommandId.make("runtime:next-task"),
        parentThreadId: threadId,
        parentRunId: first.id,
        parentNodeId: first.rootNodeId!,
        task: "Design an independent onboarding flow",
        handoff: "Return the independent design to this coordinator.",
        agentSelection: ATHENA_FRAMEWORK_AGENT,
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        createdBy: "agent" as const,
        creationSource: "mcp" as const,
      };
      yield* orchestrator.dispatch(next);
      assert.isTrue((yield* orchestrator.dispatch(next)).replayed);
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(
            orchestrator.dispatch({
              ...next,
              commandId: CommandId.make("runtime:duplicate-new-id"),
            }),
          ),
        ),
      );
      yield* orchestrator.dispatch({
        ...initial,
        commandId: CommandId.make("runtime:route-again"),
      });
      const after = yield* projections.getThreadRecords(threadId, ["subagents", "runs"]);
      assert.lengthOf(after.subagents, 2);
      assert.lengthOf(after.runs, 1);
      assert.deepEqual(
        after.runs[0]!.autoSpecialistInteraction?.runtimeDecision,
        firstReceipt.runtimeDecision,
      );
      assert.notEqual(after.runs[0]!.autoSpecialistInteraction?.taskId, task.id);
      assert.isUndefined((yield* projections.getThread(threadId)).explicitHandoff);
      return;
    }
    const initialChildMessages = (yield* projections.getThreadRecords(task.childThreadId!, [
      "messages",
    ])).messages;
    assert.deepEqual(initialChildMessages[0]!.attachments, attachments);
    yield* projections.apply({
      id: EventId.make("runtime:finish"),
      type: "run.updated",
      threadId,
      occurredAt: now,
      payload: { ...first, status: "completed", completedAt: now },
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("runtime:second"),
      threadId,
      messageId: MessageId.make("runtime:second"),
      text:
        scenario === "consult"
          ? "Where did we stop?"
          : scenario === "parallel"
            ? "Design an independent onboarding flow"
            : scenario === "continue-topics" ||
                scenario === "consult-topics" ||
                scenario === "permission-declined-topics"
              ? CONTINUE_TOPICS_MESSAGE
              : "Include the API history",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
    });
    const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
      (item) => item.id !== first.id,
    )!;
    const childBefore = yield* projections.getThreadRecords(task.childThreadId!, ["messages"]);
    if (scenario === "stopped")
      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("runtime:stop"),
        threadId,
        stopDelegatedTasks: false,
      });
    const declined =
      scenario === "permission-declined" || scenario === "permission-declined-topics";
    if (declined || scenario === "permission-pending") {
      const childRun = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"]))
        .runs[0]!;
      yield* projections.apply({
        id: EventId.make("runtime:permission"),
        type: "runtime-request.updated",
        threadId: task.childThreadId!,
        occurredAt: now,
        payload: {
          id: RuntimeRequestId.make("runtime:permission"),
          nodeId: childRun.rootNodeId!,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "command",
          status: scenario === "permission-pending" ? "pending" : "resolved",
          responseCapability: { type: "message" },
          createdAt: now,
          resolvedAt: null,
          ...(declined ? { decision: "decline" as const } : {}),
        },
      });
    }
    const blockedByPermission = declined || scenario === "permission-pending";
    const continuesTask = scenario === "continue" || scenario === "continue-topics";
    const decision = {
      ...initial,
      commandId: CommandId.make("runtime:second-route"),
      runId: run.id,
      attemptId: scenario === "late-attempt" ? first.activeAttemptId! : run.activeAttemptId!,
      childThreadId: continuesTask || blockedByPermission ? task.childThreadId : null,
      proposal: {
        action:
          scenario === "parallel"
            ? ("delegate" as const)
            : continuesTask || blockedByPermission
              ? ("continue" as const)
              : ("consult" as const),
        taskId: scenario === "parallel" ? null : task.id,
        agentSelection: scenario === "parallel" ? ATHENA_FRAMEWORK_AGENT : null,
        handoff: "Preserve the existing request and permissions.",
        ...(scenario === "continue-topics" ||
        scenario === "consult-topics" ||
        scenario === "permission-declined-topics"
          ? { topics: CONTINUE_TOPICS }
          : {}),
      },
    };
    if (scenario === "stopped" || scenario === "late-attempt") {
      assert.isTrue(Exit.isFailure(yield* Effect.exit(orchestrator.dispatch(decision))));
      assert.isUndefined((yield* projections.getRun(threadId, run.id))!.autoSpecialistInteraction);
      return;
    }
    yield* orchestrator.dispatch(decision);
    yield* orchestrator.dispatch(decision);
    const saved = (yield* projections.getRun(threadId, run.id))!.autoSpecialistInteraction!;
    assert.equal(
      saved.runtimeDecision?.action,
      blockedByPermission
        ? "blocked"
        : scenario === "parallel"
          ? "delegate"
          : continuesTask
            ? "continue"
            : scenario === "consult-topics"
              ? "consult"
              : scenario,
    );
    if (scenario === "parallel") assert.notEqual(saved.taskId, task.id);
    else assert.equal(saved.taskId, task.id);
    assert.equal(saved.workPending === true, blockedByPermission);
    if (scenario === "consult" || scenario === "consult-topics" || blockedByPermission) {
      const recorded = yield* decodeRecordedCoordinationContext(
        (saved.runtimeDecision?.context ?? "").split("\n")[0],
      );
      assert.equal(recorded.taskId, task.id);
      assert.include(recorded.instruction, "run commands that write");
      assert.include(recorded.instruction, "read-only shell lookups");
      assert.include(recorded.instruction, "delegate_task");
      if (blockedByPermission && scenario !== "permission-declined-topics") {
        assert.notInclude(
          recorded.instruction,
          "ahrena_thread_send",
          "#298/AC-2 a held request is not sent to the specialist, so the blocked instruction does not tell Auto to send it",
        );
        assert.include(
          recorded.instruction,
          "must not send this request to this task's specialist",
          "#298/AC-2 the blocked instruction agrees with the blocker",
        );
      }
      if (scenario === "permission-declined-topics") {
        assert.include(
          recorded.instruction,
          "does not apply to the remaining topics",
          "#298/AC-2 the no-action limit does not forbid routing the remaining topics",
        );
        assert.notInclude(
          recorded.instruction,
          "ahrena_thread_send",
          "#298/AC-2 a held topic is not sent to the specialist, so the instruction does not tell Auto to send it",
        );
        assert.include(
          recorded.instruction,
          "must not send that topic to this task's specialist",
          "#298/AC-2 the held instruction agrees with the block's first line",
        );
      }
      if (scenario === "consult-topics") {
        assert.include(
          recorded.instruction,
          "this is the only routing that topic gets",
          "#298/AC-2 the follow-up is the sole routing of a resolved first topic",
        );
        assert.include(recorded.instruction, "does not apply to the remaining topics");
      }
    }
    assert.lengthOf(
      (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents,
      scenario === "parallel" || scenario === "continue" || scenario === "continue-topics" ? 2 : 1,
    );
    const followup = {
      type: "message.dispatch" as const,
      commandId: CommandId.make("runtime:additional-tool-send"),
      threadId: task.childThreadId!,
      senderThreadId: threadId,
      messageId: MessageId.make("runtime:additional-tool-send"),
      text: "Also cover API timeouts in the investigation",
      attachments: [],
      createdBy: "agent" as const,
      creationSource: "mcp" as const,
      dispatchMode: { type: "queue_after_active" as const },
    };
    const sent = yield* Effect.exit(orchestrator.dispatch(followup));
    assert.equal(Exit.isFailure(sent), blockedByPermission);
    if (!blockedByPermission) {
      assert.isTrue((yield* orchestrator.dispatch(followup)).replayed);
    }
    const childAfter = yield* projections.getThreadRecords(task.childThreadId!, ["messages"]);
    assert.equal(
      childAfter.messages.length - childBefore.messages.length,
      (continuesTask ? 1 : 0) + (blockedByPermission ? 0 : 1),
    );
    if (scenario === "continue-topics") {
      const followupText = childAfter.messages.find((item) =>
        item.id.startsWith("auto-followup:"),
      )?.text;
      assert.equal(followupText, CONTINUE_TOPICS[0], "#298/AC-2 the existing child gets its topic");
      const context = saved.runtimeDecision?.context ?? "";
      assert.include(context, CONTINUE_TOPICS[1]!, "#298/AC-2 the unrelated topic reaches Auto");
      assert.include(
        context,
        `Already routed by the runtime, not to be routed again: ${CONTINUE_TOPICS[0]}`,
        "#298/AC-2 the follow-up path labels its first line as routed",
      );
      assert.lengthOf(
        context.split(CONTINUE_TOPICS[0]!),
        2,
        "#298/AC-2 the first topic appears only on the already-routed line",
      );
    }
    if (scenario === "consult-topics" || scenario === "permission-declined-topics") {
      const context = saved.runtimeDecision?.context ?? "";
      assert.include(
        context,
        withRemainingTopics(
          "",
          { first: CONTINUE_TOPICS[0], remaining: [CONTINUE_TOPICS[1]] },
          blockedByPermission ? "held" : "resolved",
        ),
        "#298/AC-2 the remaining topic reaches Auto in the same block",
      );
      assert.include(
        context,
        blockedByPermission
          ? `Held by the runtime decision above: blocked, no follow-up was sent; report its blocker and do not send it: ${CONTINUE_TOPICS[0]}`
          : `Resolved by the runtime decision above, not to be delegated as a new task: ${CONTINUE_TOPICS[0]}`,
        "#298/AC-2 the first-line label of the path",
      );
      assert.notInclude(context, "Already routed", "#298/AC-2 nothing was routed on this path");
      assert.include(context, "<remaining_topics>", "#298/AC-2 fenced block");
      assert.lengthOf(
        context.split(CONTINUE_TOPICS[0]!),
        2,
        "#298/AC-2 the first topic appears only on the already-routed line",
      );
      assert.include(context, `"workPending":${blockedByPermission}`, "#298/AC-3 context kept");
    }
    if (scenario === "consult" || scenario === "permission-declined")
      assert.notInclude(
        saved.runtimeDecision?.context ?? "",
        "remaining_topics",
        "#298/AC-3 no topics, no block",
      );
    if (scenario === "continue") {
      const followupText = childAfter.messages.find((item) =>
        item.id.startsWith("auto-followup:"),
      )?.text;
      assert.equal(followupText, "Include the API history", "#298/AC-3 the whole message");
    }
    const latestInteraction = (yield* projections.getRun(threadId, run.id))!
      .autoSpecialistInteraction;
    assert.deepEqual(latestInteraction?.runtimeDecision, saved.runtimeDecision);
    assert.equal(autoInteractionAllowsCompletion(latestInteraction, false), !blockedByPermission);
    yield* projections.apply({
      id: EventId.make("runtime:stale-update"),
      type: "run.updated",
      threadId,
      occurredAt: now,
      payload: run,
    });
    assert.deepEqual(
      (yield* projections.getRun(threadId, run.id))!.autoSpecialistInteraction,
      latestInteraction,
    );
    yield* orchestrator.dispatch({
      type: "auto.specialist.observe",
      commandId: CommandId.make("runtime:observe"),
      threadId,
      runId: run.id,
      taskId: task.id,
    });
    assert.deepEqual(
      (yield* projections.getRun(threadId, run.id))!.autoSpecialistInteraction?.runtimeDecision,
      saved.runtimeDecision,
    );
    assert.isTrue(
      autoInteractionAllowsCompletion(
        (yield* projections.getRun(threadId, run.id))!.autoSpecialistInteraction,
      ),
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps a live question's answer after the provider reports it resolved", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:live-answer-kept");
    const sessionId = ProviderSessionId.make("session:live-answer-kept");
    const requestId = RuntimeRequestId.make("request:live-answer-kept");
    const nodeId = NodeId.make("node:live-answer-kept");
    const itemId = TurnItemId.make("item:live-answer-kept");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-live-answer-kept"),
      threadId,
      projectId: ProjectId.make("project:live-answer-kept"),
      title: "Live answer kept",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("live-answer-kept:session"),
      type: "provider-session.attached",
      threadId,
      occurredAt: now,
      payload: {
        id: sessionId,
        driver: adapter.driver,
        providerInstanceId: instanceId,
        status: "ready",
        cwd: "/repo",
        model: modelSelection.model,
        capabilities: CodexProviderCapabilities,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      },
    });
    const pendingRequest = {
      id: requestId,
      nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input" as const,
      status: "pending" as const,
      responseCapability: { type: "live" as const, providerSessionId: sessionId },
      createdAt: now,
      resolvedAt: null,
    };
    const pendingItem = {
      id: itemId,
      threadId,
      runId: null,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "waiting" as const,
      title: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "user_input_request" as const,
      requestId,
      questions: [
        {
          id: "colour",
          header: "Colour",
          question: "Which colour should the button be?",
          options: [
            { label: "Red", description: "Red" },
            { label: "Green", description: "Green" },
          ],
          multiSelect: false,
        },
      ],
    };
    yield* projections.apply({
      id: EventId.make("live-answer-kept:request"),
      type: "runtime-request.updated",
      threadId,
      occurredAt: now,
      payload: pendingRequest,
    });
    yield* projections.apply({
      id: EventId.make("live-answer-kept:node"),
      type: "node.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: nodeId,
        threadId,
        runId: null,
        parentNodeId: null,
        rootNodeId: nodeId,
        kind: "user_input_request",
        status: "waiting",
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: requestId,
        checkpointScopeId: null,
        startedAt: now,
        completedAt: null,
      },
    });
    yield* projections.apply({
      id: EventId.make("live-answer-kept:item"),
      type: "turn-item.updated",
      threadId,
      occurredAt: now,
      payload: pendingItem,
    });
    const answers = { colour: "Green" };
    yield* orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make("respond-live-answer-kept"),
      threadId,
      requestId,
      answers,
      createdBy: "user",
      creationSource: "web",
    });

    // A live adapter (Pi) reports the resolution from its own copy of the request and item.
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("live-answer-kept:provider-request-resolved"),
          type: "runtime-request.updated",
          threadId,
          nodeId,
          occurredAt: now,
          payload: { ...pendingRequest, status: "resolved", resolvedAt: now },
        },
        {
          id: EventId.make("live-answer-kept:provider-item-completed"),
          type: "turn-item.updated",
          threadId,
          nodeId,
          occurredAt: now,
          payload: { ...pendingItem, status: "completed", completedAt: now, updatedAt: now },
        },
      ],
    });

    assert.deepEqual((yield* projections.getRuntimeRequest(threadId, requestId))?.answers, answers);
    const projection = yield* projections.getThreadProjection(threadId);
    const reply = projection.messages.find((message) => message.role === "user");
    assert.equal(reply?.text, "Which colour should the button be?\nGreen");
    assert.equal(reply?.createdBy, "user");
    assert.equal(reply?.creationSource, "web");
    assert.isTrue(
      projection.turnItems.some(
        (candidate) =>
          candidate.type === "user_message" &&
          candidate.messageId === reply?.id &&
          candidate.createdBy === "user",
      ),
    );
    const item = projection.turnItems.find((candidate) => candidate.id === itemId);
    assert.equal(item?.type, "user_input_request");
    if (item?.type === "user_input_request") {
      assert.deepEqual(item.questionAnswer?.answers, answers);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("deletes a thread without reading its finished runs' history", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:delete-long-history");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-delete-long-history"),
      threadId,
      projectId: ProjectId.make("project:delete-long-history"),
      title: "Long history",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    // Rows of a long-finished run; reading them fails, so a bounded delete never does.
    yield* sql`INSERT INTO orchestration_v2_projection_run_attempts
      (attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
        provider_thread_id, status, payload_json)
      VALUES ('obsolete-attempt', ${threadId}, 'old-run', 1, 'old-node', 'codex',
        'old-provider-thread', 'completed', '{"obsolete":true}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_nodes
      (node_id, thread_id, run_id, root_node_id, kind, status, payload_json)
      VALUES ('obsolete-tool-call', ${threadId}, 'old-run', 'old-node', 'tool_call', 'completed',
        '{"obsolete":true}')`;
    yield* orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete-long-history"),
      threadId,
    });
    assert.isNotNull((yield* projections.getThread(threadId)).deletedAt);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("starts an agent pull request watch without reading runs Stop cannot have reached", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:agent-watch-history");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-agent-watch-history"),
      threadId,
      projectId: ProjectId.make("project:agent-watch-history"),
      title: "Agent watch",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    // A run cancelled before it started is never the latest executed run; reading it fails.
    yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json,
        provider_instance_id)
      VALUES ('never-started', ${threadId}, 1, 'codex', 'cancelled', '2026-12-01T00:00:00.000Z',
        '{"obsolete":true}', 'codex')`;
    const exit = yield* Effect.exit(
      orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("agent-watch-history"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 15,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/15", source: "agent" },
      }),
    );
    assert.isTrue(Exit.isSuccess(exit), String(exit));
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "checks steering once per running attempt and tolerates nested subagents without projections",
  () => {
    const warnings: Array<unknown> = [];
    const quiescence = Quiescence.makeController();
    const markerThreadId = ThreadId.make("thread:no-projection-marker");
    const endThreadId = ThreadId.make("thread:after-usage");
    const endRead = Deferred.makeUnsafe<void>();
    let markerReads = 0;
    const layer = makeTestLayer((store) => ({
      ...store,
      getThreadRecords: (threadId, fields, filter) =>
        store.getThreadRecords(threadId, fields, filter).pipe(
          Effect.ensuring(
            threadId === endThreadId
              ? Deferred.succeed(endRead, undefined)
              : Effect.sync(() => {
                  if (threadId === markerThreadId) markerReads++;
                }),
          ),
        ),
    })).pipe(
      Layer.provide(Layer.succeed(Quiescence.Quiescence, quiescence.tracker)),
      Layer.provideMerge(
        Logger.layer(
          [
            Logger.make(({ logLevel, message }) => {
              if (logLevel === "Warn") warnings.push(message);
            }),
          ],
          { mergeWithExisting: false },
        ),
      ),
    );
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-no-projection-marker"),
        threadId: markerThreadId,
        projectId: ProjectId.make("project:no-projection"),
        title: "Marker",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const runningTurn = (threadId: ThreadId, name: string) =>
        ({
          id: EventId.make(`event:no-projection:${name}`),
          type: "provider-turn.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: ProviderTurnId.make(`provider-turn:no-projection:${name}`),
            providerThreadId: ProviderThreadId.make(`provider-thread:no-projection:${name}`),
            nodeId: NodeId.make(`node:no-projection:${name}`),
            runAttemptId: RunAttemptId.make(`attempt:no-projection:${name}`),
            nativeTurnRef: {
              driver: adapter.driver,
              nativeId: `native:${name}`,
              strength: "strong",
            },
            ordinal: 1,
            status: "running",
            startedAt: now,
            completedAt: null,
          },
        }) satisfies OrchestrationV2DomainEvent;
      // Provider-run subagents started by another subagent get no thread projection.
      yield* eventSink.write({
        events: [runningTurn(ThreadId.make("thread:subagent:nested"), "nested")],
      });
      // A running turn checks for parked messages once. Repeated usage does not
      // need another queue read, but a different attempt on the same thread does.
      const marker = runningTurn(markerThreadId, "marker");
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:no-projection:run"),
            type: "run.created",
            threadId: markerThreadId,
            occurredAt: now,
            payload: {
              id: RunId.make("run:marker"),
              threadId: markerThreadId,
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId: marker.payload.providerThreadId,
              userMessageId: MessageId.make("message:marker"),
              rootNodeId: marker.payload.nodeId,
              activeAttemptId: marker.payload.runAttemptId,
              status: "running",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          marker,
          {
            ...marker,
            id: EventId.make("event:usage"),
            payload: {
              ...marker.payload,
              tokenUsage: { usedTokens: 123, maxTokens: 1000, updatedAt: DateTime.formatIso(now) },
            },
          },
          runningTurn(markerThreadId, "replacement"),
          runningTurn(endThreadId, "end"),
        ],
      });
      yield* Deferred.await(endRead);
      yield* quiescence.awaitIdle;
      assert.equal(markerReads, 2);
      assert.deepEqual(warnings, []);
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each([
  "consult-unknown-task",
  "consult-null-while-active",
  "continue-unknown-task",
  "answer-names-task",
  "answer-names-agent",
  "delegate-without-agent",
  "consult-foreign-parent",
] as const)("Auto runtime degrades a proposal it cannot apply to coordination: %s", (scenario) => {
  const warnings: Array<unknown> = [];
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const createAutoRun = (threadId: ThreadId, label: string) =>
      Effect.gen(function* () {
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${label}:create`),
          threadId,
          projectId: ProjectId.make("project:fallback"),
          title: "Auto request",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          agentSelection: DEFAULT_FRAMEWORK_AGENT,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${label}:first`),
          threadId,
          messageId: MessageId.make(`${label}:first`),
          text: "SECRET-REQUEST-TEXT status?",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
        });
        return (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
      });
    const threadId = ThreadId.make(`fallback-${scenario}`);
    const run = yield* createAutoRun(threadId, `fallback-${scenario}`);
    const delegate = (parentThread: ThreadId, parentRun: typeof run, id: string) =>
      orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make(id),
        parentThreadId: parentThread,
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId!,
        task: "Investigate the API",
        handoff: "Read only",
        agentSelection: ATHENA_FRAMEWORK_AGENT,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      });
    let seededTasks = 0;
    let taskId: NodeId | null = NodeId.make("node:delegated-task:does-not-exist");
    if (scenario === "consult-null-while-active") {
      yield* delegate(threadId, run, `fallback-${scenario}:active`);
      seededTasks = 1;
      taskId = null;
    }
    if (scenario === "consult-foreign-parent") {
      const otherThread = ThreadId.make("fallback-other-parent");
      const otherRun = yield* createAutoRun(otherThread, "fallback-other");
      yield* delegate(otherThread, otherRun, "fallback-other:delegate");
      const foreign = (yield* projections.getThreadRecords(otherThread, ["subagents"]))
        .subagents[0]!;
      taskId = NodeId.make("node:delegated-task:foreign");
      yield* projections.apply({
        id: EventId.make("fallback-foreign-task"),
        type: "subagent.updated",
        threadId,
        occurredAt: now,
        payload: {
          ...foreign,
          id: taskId,
          threadId,
          runId: run.id,
          parentNodeId: run.rootNodeId!,
        },
      });
      seededTasks = 1;
    }
    if (scenario === "answer-names-task" || scenario === "delegate-without-agent")
      taskId = scenario === "answer-names-task" ? NodeId.make("node:delegated-task:x") : null;
    const action = scenario.startsWith("answer")
      ? ("answer" as const)
      : scenario.startsWith("continue")
        ? ("continue" as const)
        : scenario.startsWith("delegate")
          ? ("delegate" as const)
          : ("consult" as const);
    yield* orchestrator.dispatch({
      type: "auto.request.resolve",
      commandId: CommandId.make(`auto-route:${run.id}`),
      threadId,
      runId: run.id,
      attemptId: run.activeAttemptId!,
      childThreadId: null,
      proposal: {
        action,
        taskId,
        agentSelection: scenario === "answer-names-agent" ? ATHENA_FRAMEWORK_AGENT : null,
        handoff: "Check the status.",
        approvedSend: true,
        requestedThreadSend: true,
        requestedOperationalAction: true,
      },
    });
    const saved = (yield* projections.getRun(threadId, run.id))!.autoSpecialistInteraction!;
    assert.equal(
      saved.resolution,
      "coordination",
      "#475/AC-1 the unusable proposal is recorded as coordination",
    );
    assert.equal(saved.taskId, run.rootNodeId, "#475/AC-1 no task is selected");
    assert.isUndefined(
      saved.runtimeDecision?.approvedSend,
      "#571/AC-1 the unapplied-proposal fallback never carries an approved send",
    );
    assert.isUndefined(
      saved.runtimeDecision?.requestedThreadSend,
      "#606/AC-1 the unapplied-proposal fallback never carries a requested thread send",
    );
    assert.isUndefined(
      saved.runtimeDecision?.requestedOperationalAction,
      "#662/AC-3 the unapplied-proposal fallback never carries a requested action",
    );
    assert.equal(saved.kind, "status");
    assert.equal(
      saved.runtimeDecision?.action,
      "answer",
      "#475/AC-1 the fallback is recorded as a direct answer",
    );
    assert.include(
      saved.runtimeDecision?.context,
      "could not be applied",
      "#475/AC-1 the coordinator is told the task selection failed",
    );
    assert.include(saved.runtimeDecision?.context, "task_status");
    assert.include(saved.runtimeDecision?.context, "delegate_task");
    assert.lengthOf(
      (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents,
      seededTasks,
      "#475/AC-4 a proposal that failed validation acts on nothing",
    );
    const logged = JSON.stringify(warnings);
    assert.include(logged, action, "#475/AC-3 the warning names the action");
    if (taskId !== null) assert.include(logged, taskId, "#475/AC-3 the warning names the task id");
    assert.notInclude(logged, "SECRET-REQUEST-TEXT", "#475/AC-3 no request text is logged");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        layerTest,
        Logger.layer(
          [
            Logger.make(({ logLevel, message }) => {
              if (logLevel === "Warn") warnings.push(message);
            }),
          ],
          { mergeWithExisting: false },
        ),
      ),
    ),
  );
});

const startAutoRequest = Effect.fnUntraced(function* (
  label: string,
  selection: ModelSelection = modelSelection,
  parent: {
    readonly runtimeMode?: "approval-required";
    readonly interactionMode?: "plan";
    readonly branch?: string;
    readonly worktreePath?: string;
  } = {},
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make(label);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`${label}:create`),
    threadId,
    projectId: ProjectId.make("project:ad-hoc"),
    title: "Auto request",
    modelSelection: selection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    ...parent,
    agentSelection: DEFAULT_FRAMEWORK_AGENT,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`${label}:first`),
    threadId,
    messageId: MessageId.make(`${label}:first`),
    text: "Go ahead and research the tax rules",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
  });
  const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
  const request = {
    type: "delegated_task.request",
    commandId: CommandId.make(`${label}:delegate`),
    parentThreadId: threadId,
    parentRunId: run.id,
    parentNodeId: run.rootNodeId!,
    task: "Research the tax rules",
    handoff: "Only the 2026 rules.",
    role: "research",
    modelSelection: selection,
    runtimeMode: "approval-required",
    interactionMode: "plan",
    completionWake: "always",
    createdBy: "agent",
    creationSource: "mcp",
  } as const;
  return { orchestrator, projections, threadId, run, request };
});

it.effect.each([
  { driver: "codex", selection: modelSelection, canonical: true },
  { driver: "claudeAgent", selection: claudeModelSelection, canonical: true },
  {
    driver: "devReplay",
    selection: { instanceId: replayInstanceId, model: "replay" },
    canonical: false,
  },
])(
  "#803/AC-1 #803/AC-2 #803/AC-4 #800/AC-1 #800/AC-2 #800/AC-4 starts an ad hoc child from Auto on $driver",
  ({ driver, selection, canonical }) =>
    Effect.gen(function* () {
      const { orchestrator, projections, threadId, request } = yield* startAutoRequest(
        `ad-hoc-${driver}`,
        selection,
      );
      const specialist = yield* Effect.exit(
        orchestrator.dispatch({
          ...request,
          commandId: CommandId.make(`ad-hoc-${driver}:canonical`),
          task: "Plan the implementation",
          agentSelection: ATHENA_FRAMEWORK_AGENT,
        }),
      );
      assert.equal(Exit.isSuccess(specialist), canonical, "canonical roles keep their driver gate");

      yield* orchestrator.dispatch({ ...request, noCanonicalFit: NO_CANONICAL_FIT });

      const parent = yield* projections.getThreadProjection(threadId);
      const task = parent.subagents.find((item) => item.noCanonicalFit !== undefined)!;
      assert.deepEqual(task.noCanonicalFit, NO_CANONICAL_FIT);
      assert.equal(task.completionWake, "always");
      assert.equal(task.status, "running");
      const child = yield* projections.getThreadProjection(task.childThreadId!);
      assert.isNull(child.thread.agentSelection);
      assert.equal(child.thread.taskRole, "research");
      assert.equal(child.thread.runtimeMode, "approval-required");
      assert.equal(child.thread.interactionMode, "plan");
      assert.include(child.messages[0]!.text, "Research the tax rules");
      assert.include(child.messages[0]!.text, "Only the 2026 rules.");
      assert.include(child.messages[0]!.text, `Parent conversation: ${threadId}`);
      assert.equal(
        (parent.thread.autoState ?? parent.thread.adHocAutoTally)?.handoffs,
        canonical ? 2 : 1,
      );
      const shell = (yield* projections.getThreadShell(threadId))!;
      for (const autoState of [parent.thread.autoState, shell.autoState])
        yield* decodeBaseAutoState(yield* encodeAutoState(autoState ?? null));
      assert.isTrue(
        parent.turnItems.some(
          (item) =>
            item.type === "system_notice" &&
            item.title === "Ahrena Auto · ad hoc agent selected" &&
            item.message.includes(NO_CANONICAL_FIT.competence),
        ),
      );
    }).pipe(Effect.provide(layerTest)),
);

const encodeAutoState = Schema.encodeUnknownEffect(
  Schema.NullOr(OrchestrationV2AppThread.fields.autoState.schema.members[0]),
);
const decodeBaseAutoState = Schema.decodeUnknownEffect(
  Schema.NullOr(
    Schema.Struct({
      activeAgent: StoredFrameworkSpecialistSelection,
      coordinatorAgent: Schema.optional(StoredFrameworkSpecialistSelection),
      sourceMessageId: MessageId,
      handoffs: NonNegativeInt,
    }),
  ),
);

it.effect("#803/AC-1 #800/AC-1 refuses an Auto delegation that records no one choice", () =>
  Effect.gen(function* () {
    const { orchestrator, projections, threadId, request } =
      yield* startAutoRequest("ad-hoc-refused");
    const refusal = (command: Parameters<typeof orchestrator.dispatch>[0]) =>
      orchestrator.dispatch(command).pipe(
        Effect.flip,
        Effect.map((error) => String((error as { readonly cause?: unknown }).cause)),
      );

    assert.include(yield* refusal(request), "needs an agentSelection or a noCanonicalFit decision");
    assert.include(
      yield* refusal({
        ...request,
        commandId: CommandId.make("ad-hoc-refused:both"),
        agentSelection: ATHENA_FRAMEWORK_AGENT,
        noCanonicalFit: NO_CANONICAL_FIT,
      }),
      "contradict each other",
    );
    const { handoff: _handoff, ...unhanded } = request;
    assert.include(
      yield* refusal({
        ...unhanded,
        commandId: CommandId.make("ad-hoc-refused:no-handoff"),
        noCanonicalFit: NO_CANONICAL_FIT,
      }),
      "a handoff, the same model/account",
    );
    assert.include(
      yield* refusal({
        ...request,
        commandId: CommandId.make("ad-hoc-refused:other-model"),
        modelSelection: { ...modelSelection, model: "another-model" },
        noCanonicalFit: NO_CANONICAL_FIT,
      }),
      "the same model/account",
    );
    assert.lengthOf((yield* projections.getThreadRecords(threadId, ["subagents"])).subagents, 0);

    yield* orchestrator.dispatch({
      ...request,
      commandId: CommandId.make("ad-hoc-refused:accepted"),
      noCanonicalFit: NO_CANONICAL_FIT,
    });
    assert.include(
      yield* refusal({
        ...request,
        commandId: CommandId.make("ad-hoc-refused:again"),
        noCanonicalFit: { ...NO_CANONICAL_FIT, competence: "  TAX   Law " },
      }),
      "This ad hoc task is already active in",
    );
    assert.lengthOf((yield* projections.getThreadRecords(threadId, ["subagents"])).subagents, 1);

    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* projections.apply({
      id: EventId.make("ad-hoc-refused:budget"),
      type: "thread.metadata-updated",
      threadId,
      occurredAt: yield* DateTime.now,
      payload: { ...thread, adHocAutoTally: { ...thread.adHocAutoTally!, handoffs: 8 } },
    });
    assert.include(
      yield* refusal({
        ...request,
        commandId: CommandId.make("ad-hoc-refused:ninth"),
        task: "Survey prior art",
        noCanonicalFit: NO_CANONICAL_FIT,
      }),
      "at most eight handoffs",
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["continue", "consult", "gone"] as const)(
  "#803/AC-2 #800/AC-2 a routed follow-up reaches an ad hoc task: %s",
  (scenario) =>
    Effect.gen(function* () {
      const { orchestrator, projections, threadId, run, request } = yield* startAutoRequest(
        `ad-hoc-followup-${scenario}`,
      );
      yield* orchestrator.dispatch({
        ...request,
        runtimeMode: "full-access",
        interactionMode: "default",
        noCanonicalFit: NO_CANONICAL_FIT,
      });
      const [task] = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents;
      const childThreadId = task!.childThreadId!;
      const now = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make(`ad-hoc-followup-${scenario}:parent-done`),
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload: { ...run, status: "completed", completedAt: now },
      });
      if (scenario === "gone")
        yield* projections.apply({
          id: EventId.make("ad-hoc-followup:gone"),
          type: "thread.metadata-updated",
          threadId: childThreadId,
          occurredAt: now,
          payload: { ...(yield* projections.getThread(childThreadId)), archivedAt: now },
        });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`ad-hoc-followup-${scenario}:second`),
        threadId,
        messageId: MessageId.make(`ad-hoc-followup-${scenario}:second`),
        text: "Add the 2025 rules, go ahead",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      });
      const second = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
        (item) => item.id !== run.id,
      )!;
      const consult = scenario === "consult";
      yield* orchestrator.dispatch({
        type: "auto.request.resolve",
        commandId: CommandId.make(`ad-hoc-followup-${scenario}:route`),
        threadId,
        runId: second.id,
        attemptId: second.activeAttemptId!,
        childThreadId: consult ? null : childThreadId,
        proposal: {
          action: consult ? "consult" : "continue",
          taskId: task!.id,
          agentSelection: null,
          handoff: "Cover 2025 too.",
        },
      });
      const saved = (yield* projections.getRun(threadId, second.id))!.autoSpecialistInteraction!;
      const context = saved.runtimeDecision!.context;
      const { subagents, turnItems } = yield* projections.getThreadRecords(threadId, [
        "subagents",
        "turnItems",
      ]);
      const followups = (yield* projections.getThreadRecords(childThreadId, [
        "messages",
      ])).messages.filter((item) => item.id.startsWith("auto-followup:"));
      assert.include(context, "ad hoc agent");
      assert.include(context, NO_CANONICAL_FIT.competence);
      assert.notInclude(context, '"specialist":');
      if (scenario === "continue") {
        assert.equal(saved.kind, "followup");
        assert.equal(saved.taskId, task!.id);
        assert.lengthOf(followups, 1);
        assert.include(context, "not a specialist");
        return;
      }
      assert.lengthOf(followups, 0);
      if (consult) {
        assert.equal(saved.runtimeDecision?.action, "consult");
        assert.equal(saved.taskId, task!.id);
        assert.lengthOf(subagents, 1);
        return;
      }
      assert.equal(saved.runtimeDecision?.action, "delegate");
      const fresh = subagents.find((item) => item.id !== task!.id)!;
      assert.equal(saved.taskId, fresh.id);
      assert.deepEqual(fresh.noCanonicalFit, NO_CANONICAL_FIT);
      const child = yield* projections.getThread(fresh.childThreadId!);
      assert.isNull(child.agentSelection);
      assert.equal(child.taskRole, "research");
      const notice = turnItems.find((item) => item.id === `auto-followup:${second.id}:notice`);
      assert.equal(notice?.type, "system_notice");
      if (notice?.type !== "system_notice") return;
      assert.include(notice.message, `ad hoc agent for ${JSON.stringify("tax law")}`);
      assert.include(notice.message, "It was delegated as a new task.");
    }).pipe(Effect.provide(layerTest)),
);

it.effect("#803/AC-2 #800/AC-2 switching to Auto leaves a plain child's follow-ups alone", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("pre-auto-plain-child");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("pre-auto:create"),
      threadId,
      projectId: ProjectId.make("project:ad-hoc"),
      title: "Manual thread",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("pre-auto:first"),
      threadId,
      messageId: MessageId.make("pre-auto:first"),
      text: "Delegate the research",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
    });
    const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("pre-auto:delegate"),
      parentThreadId: threadId,
      parentRunId: run.id,
      parentNodeId: run.rootNodeId!,
      task: "Research the tax rules",
      modelSelection: { instanceId, model: "gpt-5.1-codex-mini" },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const [task] = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* projections.apply({
      id: EventId.make("pre-auto:switch"),
      type: "thread.metadata-updated",
      threadId,
      occurredAt: yield* DateTime.now,
      payload: { ...thread, agentSelection: DEFAULT_FRAMEWORK_AGENT },
    });

    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("pre-auto:send"),
      threadId: task!.childThreadId!,
      senderThreadId: threadId,
      messageId: MessageId.make("pre-auto:send"),
      text: "Include 2025",
      attachments: [],
      createdBy: "agent",
      creationSource: "mcp",
      dispatchMode: { type: "queue_after_active" },
    });
    assert.isUndefined((yield* projections.getRun(threadId, run.id))!.autoSpecialistInteraction);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("#803/AC-3 #800/AC-2 a routed delegation with a decision starts an ad hoc child", () =>
  Effect.gen(function* () {
    const parent = {
      runtimeMode: "approval-required",
      interactionMode: "plan",
      branch: "feat/parent",
      worktreePath: "/parent-checkout",
    } as const;
    const { orchestrator, projections, threadId, run } = yield* startAutoRequest(
      "ad-hoc-routed",
      modelSelection,
      parent,
    );

    yield* orchestrator.dispatch({
      type: "auto.request.resolve",
      commandId: CommandId.make(`auto-route:${run.id}`),
      threadId,
      runId: run.id,
      attemptId: run.activeAttemptId!,
      childThreadId: null,
      proposal: {
        action: "delegate",
        taskId: null,
        agentSelection: null,
        noCanonicalFit: NO_CANONICAL_FIT,
        handoff: "Only the 2026 rules.",
      },
    });

    const [task] = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents;
    assert.deepEqual(task?.noCanonicalFit, NO_CANONICAL_FIT);
    const child = yield* projections.getThreadProjection(task!.childThreadId!);
    assert.isNull(child.thread.agentSelection);
    assert.equal(child.thread.taskRole, "general");
    assert.deepInclude(child.thread, { ...parent, projectId: ProjectId.make("project:ad-hoc") });
    assert.include(child.messages[0]!.text, "Only the 2026 rules.");
    const saved = (yield* projections.getRun(threadId, run.id))!.autoSpecialistInteraction!;
    assert.equal(saved.kind, "handoff");
    assert.equal(saved.runtimeDecision?.action, "delegate");
    assert.include(saved.runtimeDecision?.context, "ad hoc agent");
    assert.include(saved.runtimeDecision?.context, NO_CANONICAL_FIT.competence);
    assert.include(saved.runtimeDecision?.context, "not a specialist");
  }).pipe(Effect.provide(layerTest)),
);

const decodeModeMismatchContext = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      action: Schema.String,
      workAccepted: Schema.Boolean,
      blocker: Schema.optional(Schema.String),
      instruction: Schema.String,
    }),
  ),
);

it.effect.each([
  "model-differs",
  "runtime-mode-differs",
  "interaction-mode-differs",
  "modes-match",
] as const)("#480 Auto continue to a child with different modes: %s", (scenario) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make(`mode-mismatch-${scenario}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${scenario}:create`),
      threadId,
      projectId: ProjectId.make("project:mode-mismatch"),
      title: "Auto request",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      agentSelection: DEFAULT_FRAMEWORK_AGENT,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`${scenario}:first`),
      threadId,
      messageId: MessageId.make(`${scenario}:first`),
      text: "Include the API history",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
    });
    const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`${scenario}:delegate`),
      parentThreadId: threadId,
      parentRunId: run.id,
      parentNodeId: run.rootNodeId!,
      task: "Investigate the API",
      handoff: "Read only",
      agentSelection: ATHENA_FRAMEWORK_AGENT,
      modelSelection,
      runtimeMode: scenario === "runtime-mode-differs" ? "approval-required" : "full-access",
      interactionMode: scenario === "interaction-mode-differs" ? "plan" : "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const task = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
    const childBefore = yield* projections.getThreadRecords(task.childThreadId!, ["messages"]);
    if (scenario === "model-differs")
      // The person switched the Auto thread's model after the specialist was delegated.
      yield* projections.apply({
        id: EventId.make(`${scenario}:switch-model`),
        type: "run.updated",
        threadId,
        occurredAt: yield* DateTime.now,
        payload: { ...run, modelSelection: { instanceId, model: "gpt-5.1-codex-mini" } },
      });
    yield* orchestrator.dispatch({
      type: "auto.request.resolve",
      commandId: CommandId.make(`auto-route:${run.id}`),
      threadId,
      runId: run.id,
      attemptId: run.activeAttemptId!,
      childThreadId: task.childThreadId,
      proposal: {
        action: "continue",
        taskId: task.id,
        agentSelection: null,
        handoff: "Preserve the existing request.",
      },
    });
    const saved = (yield* projections.getRun(threadId, run.id))!.autoSpecialistInteraction!;
    const childAfter = yield* projections.getThreadRecords(task.childThreadId!, ["messages"]);
    const followups = childAfter.messages.filter((item) => item.id.startsWith("auto-followup:"));
    if (scenario === "modes-match") {
      assert.equal(saved.runtimeDecision?.action, "continue", "#480/AC-4 matching modes continue");
      assert.equal(saved.kind, "followup");
      assert.lengthOf(followups, 1, "#480/AC-4 the follow-up reaches the child");
      return;
    }
    assert.equal(saved.resolution, "coordination", "#480/AC-1 the turn starts as coordination");
    assert.equal(saved.taskId, task.id, "#480/AC-1 coordination stays on the task");
    assert.lengthOf(followups, 0, "#480/AC-1 no follow-up is dispatched to the child");
    assert.equal(
      childAfter.messages.length,
      childBefore.messages.length,
      "#480/AC-1 the child receives no message",
    );
    assert.notEqual(saved.kind, "followup", "#480/AC-3 the interaction is not a follow-up");
    assert.equal(saved.runtimeDecision?.action, "consult", "#480/AC-3 not a follow-up decision");
    const recorded = yield* decodeModeMismatchContext(
      (saved.runtimeDecision?.context ?? "").split("\n")[0],
    );
    assert.isFalse(recorded.workAccepted, "#480/AC-3 no work is claimed as accepted");
    assert.include(
      recorded.blocker,
      "model or permission modes differ",
      "#480/AC-2 Auto is told why the specialist was not continued",
    );
    assert.include(recorded.blocker, "new delegation", "#480/AC-2 Auto is told what to do next");
    assert.notInclude(
      recorded.instruction,
      "send it to this task's specialist",
      "#480/AC-2 the instruction does not send the request to the mismatched specialist",
    );
    assert.include(
      recorded.instruction,
      "delegate_task",
      "#480/AC-2 the instruction points Auto to a new delegation",
    );
  }).pipe(Effect.provide(layerTest)),
);

// A finished specialist is not a lane for unrelated work: the coordinator may answer itself.
// A follow-up a gone or refusing child cannot take becomes a fresh delegation only when the
// message allows delegating (go signal, or a short approval of a task awaiting the user);
// otherwise Auto answers in chat (conversation mode) and says the follow-up was not delivered.
it.effect.each([
  "consult-finished",
  "consult-finished-held-task",
  "consult-finished-child-run",
  "continue-settled",
  "continue-archived",
  "continue-deleted",
  "continue-archived-topics",
  "continue-archived-approval",
  "continue-archived-no-go",
  "continue-deleted-no-go",
  "consult-archived",
  "consult-archived-failed",
  "consult-settled-failed",
  "continue-send-refused",
  "continue-send-refused-no-go",
] as const)("Auto runtime reroutes requests about a finished specialist (%s)", (scenario) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make(`runtime-auto-reroute-${scenario}`);
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`reroute-${scenario}:create`),
      threadId,
      projectId: ProjectId.make("project:runtime"),
      title: "Auto request",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      agentSelection: DEFAULT_FRAMEWORK_AGENT,
      createdBy: "user",
      creationSource: "web",
    });
    const send = (name: string, text: string) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`reroute-${scenario}:${name}`),
        threadId,
        messageId: MessageId.make(`reroute-${scenario}:${name}`),
        text,
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      });
    yield* send("first", "Research lions");
    const first = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
    yield* orchestrator.dispatch({
      type: "auto.request.resolve",
      commandId: CommandId.make(`reroute-${scenario}:route`),
      threadId,
      runId: first.id,
      attemptId: first.activeAttemptId!,
      childThreadId: null,
      proposal: {
        action: "delegate",
        taskId: null,
        agentSelection: ATHENA_FRAMEWORK_AGENT,
        handoff: "Research lions.",
      },
    });
    const task = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
    const childThreadId = task.childThreadId!;
    const childRun = (yield* projections.getThreadRecords(childThreadId, ["runs"])).runs[0]!;
    const failed = scenario.endsWith("failed");
    const asking = scenario.endsWith("approval");
    const noGo = scenario.endsWith("no-go");
    yield* eventSink.write({
      commandId: CommandId.make(`reroute-${scenario}:first-settled`),
      events: [
        {
          id: EventId.make(`reroute-${scenario}:child-completed`),
          type: "run.updated",
          threadId: childThreadId,
          runId: childRun.id,
          occurredAt: now,
          payload: {
            ...childRun,
            status: failed ? "failed" : "completed",
            startedAt: now,
            completedAt: now,
          },
        },
        {
          id: EventId.make(`reroute-${scenario}:task-completed`),
          type: "subagent.updated",
          threadId,
          nodeId: task.id,
          occurredAt: now,
          payload: {
            ...task,
            status: failed ? "failed" : "completed",
            result: failed ? null : "Lions live in prides.",
            completionDelivery: { state: "delivered", observedByRunId: first.id },
            completedAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make(`reroute-${scenario}:parent-completed`),
          type: "run.updated",
          threadId,
          runId: first.id,
          occurredAt: now,
          payload: { ...first, status: "completed", completedAt: now },
        },
      ],
    });
    const child = yield* projections.getThread(childThreadId);
    if (!failed) {
      // The completion path records its own placeholder result; the scenario sets the real one.
      const completed = (yield* projections.getThreadRecords(threadId, ["subagents"]))
        .subagents[0]!;
      yield* projections.apply({
        id: EventId.make(`reroute-${scenario}:task-result`),
        type: "subagent.updated",
        threadId,
        nodeId: task.id,
        occurredAt: now,
        payload: {
          ...completed,
          result: asking
            ? "Lions live in prides. Should I fix the formatting too?"
            : "Lions live in prides.",
        },
      });
    }
    if (scenario === "consult-finished-held-task")
      // A follow-up held in the child's queue keeps the child busy.
      yield* projections.apply({
        id: EventId.make(`reroute-${scenario}:held`),
        type: "subagent.updated",
        threadId,
        nodeId: NodeId.make(`reroute-${scenario}:held`),
        occurredAt: now,
        payload: {
          ...task,
          id: NodeId.make(`reroute-${scenario}:held`),
          status: "idle",
          result: null,
          completedAt: null,
          updatedAt: now,
        },
      });
    if (scenario === "consult-finished-child-run")
      // A run queued in the child that no parent task tracks, as when the user writes there.
      yield* projections.apply({
        id: EventId.make(`reroute-${scenario}:direct`),
        type: "run.updated",
        threadId: childThreadId,
        runId: RunId.make(`reroute-${scenario}:direct`),
        occurredAt: now,
        payload: {
          ...childRun,
          id: RunId.make(`reroute-${scenario}:direct`),
          ordinal: childRun.ordinal + 1,
          status: "queued",
          activeAttemptId: null,
          startedAt: null,
          completedAt: null,
        },
      });
    if (!scenario.startsWith("consult-finished"))
      yield* projections.apply({
        id: EventId.make(`reroute-${scenario}:child-gone`),
        type: "thread.metadata-updated",
        threadId: childThreadId,
        occurredAt: now,
        payload: scenario.includes("archived")
          ? { ...child, archivedAt: now }
          : scenario.includes("deleted")
            ? { ...child, deletedAt: now }
            : scenario.includes("send-refused")
              ? {
                  ...child,
                  explicitHandoff: {
                    intentId: CommandId.make(`reroute-${scenario}:handoff`),
                    builderSessionId: "builder",
                    expiresAt: "2099-01-01T00:00:00.000Z",
                    sourceRunId: childRun.id,
                    targetThreadId: ThreadId.make(`reroute-${scenario}:elsewhere`),
                    reason: "This task continues in",
                    summary: "This task continues in",
                    status: "committed" as const,
                  },
                }
              : { ...child, settledOverride: "settled" as const, settledAt: now },
      });
    const childBefore = yield* projections.getThreadRecords(childThreadId, ["messages"]);

    const consult = scenario.startsWith("consult");
    const secondText = asking
      ? "sim"
      : consult || noGo || scenario === "continue-settled"
        ? "The output formatting is bad, let's fix it"
        : "The output formatting is bad, go ahead and fix it";
    yield* send("second", secondText);
    const second = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
      (item) => item.id !== first.id,
    )!;
    yield* orchestrator.dispatch({
      type: "auto.request.resolve",
      commandId: CommandId.make(`reroute-${scenario}:second-route`),
      threadId,
      runId: second.id,
      attemptId: second.activeAttemptId!,
      childThreadId: consult ? null : childThreadId,
      proposal: {
        action: consult ? "consult" : "continue",
        taskId: task.id,
        agentSelection: null,
        handoff: "Fix the formatting.",
        ...(scenario === "continue-archived-topics" ? { topics: CONTINUE_TOPICS } : {}),
      },
    });
    const saved = (yield* projections.getRun(threadId, second.id))!.autoSpecialistInteraction!;
    const subagents = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents;
    const childAfter = yield* projections.getThreadRecords(childThreadId, ["messages"]);
    assert.equal(
      childAfter.messages.length,
      childBefore.messages.length + (scenario === "continue-settled" ? 1 : 0),
    );
    if (scenario === "continue-settled") {
      // A settled thread reopens on a message: it is not a gone child.
      assert.equal(saved.runtimeDecision?.action, "continue");
      assert.equal(saved.taskId, task.id);
      assert.isTrue(subagents.every((item) => item.childThreadId === childThreadId));
      return;
    }
    if (
      scenario === "consult-finished-held-task" ||
      scenario === "consult-finished-child-run" ||
      scenario === "consult-settled-failed"
    ) {
      assert.isTrue(subagents.every((item) => item.childThreadId === childThreadId));
      assert.equal(saved.runtimeDecision?.action, "consult");
      assert.isFalse(autoInteractionPermitsCoordinatorWork(saved, second.userMessageId));
      return;
    }
    if (scenario === "consult-archived-failed") {
      assert.lengthOf(subagents, 1);
      assert.equal(saved.runtimeDecision?.action, "consult");
      assert.include(saved.runtimeDecision?.context, "thread is gone");
      assert.include(saved.runtimeDecision?.context, "never send anything to it");
      return;
    }
    if (scenario === "consult-finished" || scenario === "consult-archived") {
      assert.equal(saved.runtimeDecision?.action, "answer");
      // A restart must not mistake the answer for accepted specialist work.
      assert.equal(saved.kind, "status");
      assert.equal(saved.taskId, second.rootNodeId);
      assert.isFalse(autoInteractionAllowsCompletion(saved, false));
      assert.include(saved.runtimeDecision?.context, `"taskId":"${task.id}"`);
      assert.isTrue(autoInteractionPermitsCoordinatorWork(saved, second.userMessageId));
      assert.lengthOf(subagents, 1);
      assert.equal(
        saved.runtimeDecision?.context.includes("do not send anything to it"),
        scenario === "consult-archived",
      );
      return;
    }
    const notices = (yield* projections.getThreadRecords(threadId, ["turnItems"])).turnItems.filter(
      (item) => item.id === `auto-followup:${second.id}:notice`,
    );
    assert.lengthOf(notices, 1);
    const reason = scenario.includes("deleted")
      ? "its thread was deleted"
      : scenario.includes("send-refused")
        ? "This task continues in"
        : "its thread was archived";
    assert.include(JSON.stringify(notices), reason);
    if (noGo) {
      assert.equal(saved.runtimeDecision?.action, "answer");
      assert.lengthOf(subagents, 1);
      assert.include(JSON.stringify(notices), "Auto answers here instead of delegating.");
      assert.notInclude(JSON.stringify(notices), "delegated as a new task");
      assert.equal(saved.kind, "status");
      assert.equal(saved.taskId, second.rootNodeId);
      assert.include(saved.runtimeDecision?.context, `"taskId":"${task.id}"`);
      assert.include(saved.runtimeDecision?.context, "Lions live in prides.");
      assert.isTrue(autoInteractionPermitsCoordinatorWork(saved, second.userMessageId));
      return;
    }
    assert.equal(saved.runtimeDecision?.action, "delegate");
    assert.lengthOf(subagents, 2);
    const fresh = subagents.find((item) => item.id !== task.id)!;
    assert.equal(saved.taskId, fresh.id);
    assert.notEqual(fresh.childThreadId, childThreadId);
    assert.equal(
      (yield* projections.getThread(fresh.childThreadId!)).agentSelection?.id,
      ATHENA_FRAMEWORK_AGENT.id,
    );
    if (scenario !== "continue-archived-topics")
      assert.include(
        (yield* projections.getThreadRecords(fresh.childThreadId!, ["messages"])).messages[0]?.text,
        secondText,
      );
    assert.include(JSON.stringify(notices), "It was delegated as a new task.");
    if (scenario === "continue-archived-topics") {
      const delegatedPrompt = (yield* projections.getThreadRecords(fresh.childThreadId!, [
        "messages",
      ])).messages[0]?.text;
      assert.include(delegatedPrompt, CONTINUE_TOPICS[0]);
      assert.notInclude(delegatedPrompt, CONTINUE_TOPICS[1]);
      assert.include(saved.runtimeDecision?.context, CONTINUE_TOPICS[1]);
    }
  }).pipe(Effect.provide(layerTest)),
);

// The follow-up queues behind the child's running turn, which reads the adapter's capabilities.
// Only the child refusing the follow-up reroutes it; a failed read fails the command for a retry.
it.effect.each(["capabilities-read-fails", "queueing-unsupported"] as const)(
  "Auto follow-up to a running specialist when the %s",
  (scenario) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make(`runtime-auto-followup-${scenario}`);
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`followup-${scenario}:create`),
        threadId,
        projectId: ProjectId.make("project:runtime"),
        title: "Auto request",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
        createdBy: "user",
        creationSource: "web",
      });
      const send = (name: string, text: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`followup-${scenario}:${name}`),
          threadId,
          messageId: MessageId.make(`followup-${scenario}:${name}`),
          text,
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
        });
      yield* send("first", "Investigate an API failure");
      const first = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
      yield* orchestrator.dispatch({
        type: "auto.request.resolve",
        commandId: CommandId.make(`followup-${scenario}:route`),
        threadId,
        runId: first.id,
        attemptId: first.activeAttemptId!,
        childThreadId: null,
        proposal: {
          action: "delegate",
          taskId: null,
          agentSelection: ATHENA_FRAMEWORK_AGENT,
          handoff: "Diagnose the failure.",
        },
      });
      const task = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
      const childThreadId = task.childThreadId!;
      const childRun = (yield* projections.getThreadRecords(childThreadId, ["runs"])).runs[0]!;
      yield* eventSink.write({
        commandId: CommandId.make(`followup-${scenario}:child-running`),
        events: [
          {
            id: EventId.make(`followup-${scenario}:child-running`),
            type: "run.updated",
            threadId: childThreadId,
            runId: childRun.id,
            occurredAt: now,
            payload: { ...childRun, status: "running", startedAt: now },
          },
          {
            id: EventId.make(`followup-${scenario}:parent-completed`),
            type: "run.updated",
            threadId,
            runId: first.id,
            occurredAt: now,
            payload: { ...first, status: "completed", completedAt: now },
          },
        ],
      });
      yield* send("second", "Include the API history");
      const second = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
        (item) => item.id !== first.id,
      )!;
      const childBefore = yield* projections.getThreadRecords(childThreadId, ["messages", "runs"]);
      adapterFault.capabilities =
        scenario === "capabilities-read-fails"
          ? Effect.fail(
              new ProviderAdapter.ProviderAdapterCapabilitiesError({
                driver: ProviderDriverKind.make("codex"),
              }),
            )
          : Effect.succeed({
              ...CodexProviderCapabilities,
              turns: { ...CodexProviderCapabilities.turns, supportsQueuedMessages: false },
            });
      const exit = yield* Effect.exit(
        orchestrator.dispatch({
          type: "auto.request.resolve",
          commandId: CommandId.make(`followup-${scenario}:second-route`),
          threadId,
          runId: second.id,
          attemptId: second.activeAttemptId!,
          childThreadId,
          proposal: {
            action: "continue",
            taskId: task.id,
            agentSelection: null,
            handoff: "Continue the diagnosis.",
          },
        }),
      ).pipe(Effect.ensuring(Effect.sync(() => delete adapterFault.capabilities)));

      const subagents = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents;
      const notices = (yield* projections.getThreadRecords(threadId, [
        "turnItems",
      ])).turnItems.filter((item) => item.id === `auto-followup:${second.id}:notice`);
      const childAfter = yield* projections.getThreadRecords(childThreadId, ["messages", "runs"]);
      assert.lengthOf(subagents, 1);
      assert.lengthOf(childAfter.messages, childBefore.messages.length);
      assert.lengthOf(childAfter.runs, childBefore.runs.length);
      if (scenario === "capabilities-read-fails") {
        assert.isTrue(Exit.isFailure(exit));
        assert.lengthOf(notices, 0);
        return;
      }
      // The child's provider cannot queue a message: a refusal, so Auto answers in chat.
      assert.isTrue(Exit.isSuccess(exit));
      assert.lengthOf(notices, 1);
      assert.include(JSON.stringify(notices), "Follow-up not delivered");
      assert.notInclude(JSON.stringify(notices), "cannot satisfy");
      const saved = (yield* projections.getRun(threadId, second.id))!.autoSpecialistInteraction!;
      assert.equal(saved.runtimeDecision?.action, "answer");
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "Auto follow-ups to a specialist still running its first task settle as their own task",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("runtime-auto-running-followup");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("running-followup:create"),
        threadId,
        projectId: ProjectId.make("project:runtime"),
        title: "Auto request",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
        createdBy: "user",
        creationSource: "web",
      });
      const send = (name: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`running-followup:${name}`),
          threadId,
          messageId: MessageId.make(`running-followup:${name}`),
          text: name === "first" ? "Investigate an API failure" : "Include the API history",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
        });
      yield* send("first");
      const first = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
      yield* orchestrator.dispatch({
        type: "auto.request.resolve",
        commandId: CommandId.make("running-followup:route"),
        threadId,
        runId: first.id,
        attemptId: first.activeAttemptId!,
        childThreadId: null,
        proposal: {
          action: "delegate",
          taskId: null,
          agentSelection: ATHENA_FRAMEWORK_AGENT,
          handoff: "Diagnose the failure.",
        },
      });
      const task = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents[0]!;
      const childThreadId = task.childThreadId!;
      const childRun = (yield* projections.getThreadRecords(childThreadId, ["runs"])).runs[0]!;
      // The first delegation is still running: its task has no result yet.
      yield* eventSink.write({
        commandId: CommandId.make("running-followup:child-running"),
        events: [
          {
            id: EventId.make("running-followup:child-running"),
            type: "run.updated",
            threadId: childThreadId,
            runId: childRun.id,
            occurredAt: now,
            payload: { ...childRun, status: "running", startedAt: now },
          },
          {
            id: EventId.make("running-followup:parent-completed"),
            type: "run.updated",
            threadId,
            runId: first.id,
            occurredAt: now,
            payload: { ...first, status: "completed", completedAt: now },
          },
        ],
      });
      assert.isNull(
        (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents[0]!.result,
      );

      const finishChildRun = (run: OrchestrationV2Run, name: string, text: string) =>
        eventSink.write({
          commandId: CommandId.make(`running-followup:${name}-settled`),
          events: [
            {
              id: EventId.make(`running-followup:${name}-final`),
              type: "message.updated",
              threadId: childThreadId,
              runId: run.id,
              occurredAt: now,
              payload: {
                id: MessageId.make(`running-followup:${name}-final`),
                threadId: childThreadId,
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
              id: EventId.make(`running-followup:${name}-completed`),
              type: "run.updated",
              threadId: childThreadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", startedAt: now, completedAt: now },
            },
          ],
        });
      const childRunFor = (messageId: MessageId) =>
        projections
          .getThreadRecords(childThreadId, ["runs"])
          .pipe(Effect.map(({ runs }) => runs.find((item) => item.userMessageId === messageId)!));

      yield* send("second");
      const second = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
        (item) => item.id !== first.id,
      )!;
      yield* orchestrator.dispatch({
        type: "auto.request.resolve",
        commandId: CommandId.make("running-followup:second-route"),
        threadId,
        runId: second.id,
        attemptId: second.activeAttemptId!,
        childThreadId,
        proposal: {
          action: "continue",
          taskId: task.id,
          agentSelection: null,
          handoff: "Continue the diagnosis.",
        },
      });

      const followupRun = (yield* projections.getThreadRecords(childThreadId, ["runs"])).runs.find(
        (item) => item.userMessageId === MessageId.make(`auto-followup:${second.userMessageId}`),
      )!;
      assert.equal(followupRun.status, "queued");
      assert.isDefined(
        followupRun.delegatedTaskId,
        "a follow-up sent while the first task runs is bound to no task of its own",
      );
      const followupTask = (yield* projections.getThreadRecords(threadId, [
        "subagents",
      ])).subagents.find((item) => item.id === followupRun.delegatedTaskId)!;
      assert.notEqual(followupTask.id, task.id);
      assert.equal(followupTask.runId, second.id);
      assert.equal(followupTask.completionWake, "always");
      assert.include(["pending", "idle"], followupTask.status);

      // The first task settles on its own run's answer, not the follow-up's.
      yield* finishChildRun(
        (yield* projections.getRun(childThreadId, childRun.id))!,
        "original",
        "Diagnosis",
      );
      yield* orchestrator.recoverDelegatedTasks;
      const afterOriginal = (yield* projections.getThreadRecords(threadId, ["subagents"]))
        .subagents;
      assert.isNull(afterOriginal.find((item) => item.id === followupTask.id)!.result);
      // The original task does not wait for the follow-up's queued run.
      assert.equal(afterOriginal.find((item) => item.id === task.id)!.result, "Diagnosis");

      yield* finishChildRun(
        (yield* childRunFor(followupRun.userMessageId))!,
        "followup",
        "History included",
      );
      yield* orchestrator.recoverDelegatedTasks;
      const settled = (yield* projections.getThreadRecords(threadId, ["subagents"])).subagents;
      const original = settled.find((item) => item.id === task.id)!;
      const followup = settled.find((item) => item.id === followupTask.id)!;
      assert.equal(original.result, "Diagnosis");
      assert.equal(followup.result, "History included");
      assert.equal(original.completionDelivery?.state, "claimed");
      assert.equal(followup.completionDelivery?.state, "claimed");
      // Each answer reaches the parent once, from its own run.
      const results = (yield* projections.getThreadRecords(childThreadId, [
        "contextTransfers",
      ])).contextTransfers.filter((transfer) => transfer.type === "subagent_result");
      assert.deepEqual(
        results.map((transfer) => transfer.sourcePoint.runId).toSorted(),
        [childRun.id, followupRun.id].toSorted(),
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  ["codex", modelSelection, false],
  ["claudeAgent", claudeModelSelection, true],
] as const)(
  "#494/AC-7 Auto's restricted text offers user files only on the Claude driver (%s)",
  ([, selection, offersUserFiles]) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make(`runtime-auto-driver-${selection.instanceId}`);
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`driver:create:${selection.instanceId}`),
        threadId,
        projectId: ProjectId.make("project:runtime"),
        title: "Auto request",
        modelSelection: selection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`driver:first:${selection.instanceId}`),
        threadId,
        messageId: MessageId.make(`driver:first:${selection.instanceId}`),
        text: "Which agents are available?",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      });
      const first = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
      yield* orchestrator.dispatch({
        type: "auto.request.resolve",
        commandId: CommandId.make(`driver:route:${selection.instanceId}`),
        threadId,
        runId: first.id,
        attemptId: first.activeAttemptId!,
        childThreadId: null,
        proposal: {
          action: "consult",
          taskId: null,
          agentSelection: null,
          handoff: "Explain available roles.",
        },
      });
      const context = (yield* projections.getRun(threadId, first.id))!.autoSpecialistInteraction!
        .runtimeDecision?.context;
      assert.equal(
        context,
        `${autoRestrictedInstructions({ userFiles: offersUserFiles }).administrative}\n${autoSkill("following-up")}`,
      );
      assert.equal(context?.includes("files for the user"), offersUserFiles);
      assert.include(context, "read-only shell lookups");
    }).pipe(Effect.provide(layerTest)),
);
