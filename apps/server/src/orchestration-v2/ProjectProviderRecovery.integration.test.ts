import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  ProviderThreadId,
  ThreadId,
  type OrchestrationV2ProviderSession,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Option from "effect/Option";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as Harness from "./testkit/ProviderReplayHarness.ts";

const environmentId = EnvironmentId.make("recovery-pipeline-environment");
const projectId = ProjectId.make("recovery-pipeline-project");
const driver = ProviderDriverKind.make("codex");
const ids = ["codex", "recovery-second", "recovery-third"].map((id) => ProviderInstanceId.make(id));
const selection = (instanceId: ProviderInstanceId) => ({ instanceId, model: "gpt-5.4" });

// This adapter substitutes only the external provider boundary. Finalization, SQLite
// outbox, policy evaluation, internal command, and successor dispatch are the real services.
function refusingAdapter(
  instanceId: ProviderInstanceId,
  sent: string[],
): ProviderAdapter.ProviderAdapterV2["Service"] {
  return {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const providerSession: OrchestrationV2ProviderSession = {
          id: input.providerSessionId,
          driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: input.runtimePolicy.cwd ?? "/fixture",
          model: input.modelSelection.model,
          capabilities: CodexProviderCapabilitiesV2,
          extensionStatuses: [],
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession,
          events: Stream.never,
          ensureThread: (thread: ProviderAdapter.ProviderAdapterV2EnsureThreadInput) =>
            Effect.succeed({
              id: ProviderThreadId.make(`fixture:${instanceId}:${thread.threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: thread.threadId,
              ownerNodeId: null,
              nativeThreadRef: {
                driver,
                nativeId: `native:${instanceId}`,
                strength: "strong" as const,
              },
              nativeConversationHeadRef: null,
              status: "idle" as const,
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              pendingBackgroundTasks: [],
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({
            providerThread,
          }: Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["resumeThread"]>[0]) =>
            Effect.succeed(providerThread),
          startTurn: (
            turn: Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>[0],
          ) =>
            Effect.gen(function* () {
              sent.push(instanceId);
              return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
                driver,
                threadId: turn.threadId,
                providerThreadId: turn.providerThread.id,
                runId: turn.runId,
                cause: "Deterministic fixture: external server rejected before work",
                refusedBeforePrompt: true,
                recoveryFailure: {
                  reason: "transient_failure",
                  quotaBucket: `${instanceId}-bucket`,
                },
              });
            }),
        } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
      }),
  };
}

it.effect.each(["budget", "process_loss", "stop", "accepted", "background"] as const)(
  "durable recovery pipeline: %s",
  (scenario) => {
    const sent: string[] = [];
    const adapters = ids.map((id) => refusingAdapter(id, sent));
    const instances = adapters.map((adapter): ProviderInstance => ({
      instanceId: adapter.instanceId,
      driverKind: driver,
      enabled: true,
      displayName: undefined,
      continuationIdentity: { driverKind: driver, continuationKey: adapter.instanceId },
      orchestrationAdapter: adapter,
      snapshot: {
        getSnapshot: Effect.succeed({ enabled: true, models: [{ slug: "gpt-5.4" }] } as never),
      } as never,
      textGeneration: {} as never,
      verifyRecoveryEligibility: ({ selection: target }) =>
        Effect.succeed({
          status: "confirmed",
          source: "synthetic_fixture",
          ...target,
          billingMode: "subscription_only",
          accountId: target.instanceId,
          quotaBucket: `${target.instanceId}-bucket`,
          expiresAtMs: 60_000,
        }),
    }));
    const serverSettings = ServerSettings.layerTest({
      projectProviderRecoveryEnabled: true,
      providerInstances: Object.fromEntries(ids.map((id) => [id, { driver, enabled: true }])),
      projectProviderPolicies: {
        [projectId]: {
          environmentId,
          projectId,
          revision: 1,
          enabled: true,
          targets: ids.map(selection),
          triggers: ["transient_failure"],
          maxSwitches: 2,
          billingMode: "subscription_only",
        },
      },
    });
    const runtime = Harness.layerWithRegistry(
      { name: "project-provider-recovery-pipeline" },
      ProviderAdapterRegistry.layerFromAdapters(adapters),
      {
        runEffectWorker: false,
        serverSettings: serverSettings.pipe(Layer.orDie),
        projectProviderRecovery: { environmentId, workspaceRoot: "/fixture" },
        providerInstances: {
          getInstance: (id) =>
            Effect.succeed(instances.find((instance) => instance.instanceId === id)),
        },
      },
    );
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("recovery-pipeline-thread");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("recovery-create"),
        threadId,
        projectId,
        title: "Recovery fixture",
        modelSelection: selection(ids[0]!),
        runtimeMode: "approval-required",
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
        text: "Keep this objective",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      });
      if (scenario === "process_loss") {
        for (let count = 0; count < 10 && sent.length === 0; count++) yield* worker.runOnce();
        const before = yield* orchestrator.getThreadProjection(threadId);
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const claimed = yield* outbox.claimNext({ workerId: "lost-process-worker" });
        assert.isTrue(Option.isSome(claimed));
        if (Option.isNone(claimed)) return;
        assert.equal(claimed.value.request.type, "provider-recovery.evaluate");
        const reconciled = yield* outbox.reconcileAfterProcessLoss;
        assert.isAtLeast(reconciled.requeued, 1);
        const restored = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(restored.runs[0]?.providerRecovery, before.runs[0]?.providerRecovery);
      }
      if (scenario !== "budget" && scenario !== "process_loss") {
        // Advance actual durable work until the first provider refusal is finalized, then race
        // the pending recovery reservation with a user Stop or contradictory provider evidence.
        for (let count = 0; count < 10 && sent.length === 0; count++) yield* worker.runOnce();
        const before = yield* orchestrator.getThreadProjection(threadId);
        const source = before.runs[0]!;
        assert.equal(source.providerRecovery?.status, "pending");
        if (scenario === "stop") {
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("stop-reservation"),
            threadId,
            runId: source.id,
          });
        } else {
          const now = yield* DateTime.now;
          const events = yield* EventSink.EventSinkV2;
          yield* events.write({
            events: [
              {
                id: EventId.make(`contradictory-${scenario}`),
                type: "provider-turn.updated",
                threadId,
                runId: source.id,
                occurredAt: now,
                payload: {
                  id: ProviderTurnId.make("accepted-provider-turn"),
                  providerThreadId: source.providerThreadId!,
                  nodeId: source.rootNodeId!,
                  runAttemptId: source.activeAttemptId!,
                  nativeTurnRef: { driver, nativeId: "accepted", strength: "strong" },
                  ordinal: 1,
                  status: scenario === "accepted" ? "completed" : "running",
                  startedAt: now,
                  completedAt: scenario === "accepted" ? now : null,
                },
              },
            ],
          });
        }
        yield* worker.drain();
        const after = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(sent, [ids[0]!]);
        assert.lengthOf(after.runs, 1);
        if (scenario !== "stop")
          assert.equal(
            after.runs[0]?.providerRecovery?.blockedReason,
            scenario === "accepted" ? "delivery_uncertain" : "background_work_active",
          );
        return;
      }
      yield* worker.drain();
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        sent,
        ids,
        JSON.stringify({
          runs: projection.runs,
          errors: projection.turnItems.filter((x) => x.type === "error"),
        }),
      );
      assert.lengthOf(projection.runs, 3);
      const [root, second, third] = projection.runs;
      assert.equal(root?.providerRecovery?.status, "dispatched");
      assert.equal(second?.providerRecovery?.switchCount, 1);
      assert.equal(third?.providerRecovery?.switchCount, 2);
      assert.equal(third?.providerRecovery?.blockedReason, "budget_exhausted");
      assert.equal(third?.providerRecovery?.rootRunId, root?.id);
      assert.equal(third?.providerRecovery?.deadlineAtMs, root?.providerRecovery?.deadlineAtMs);
      assert.deepEqual(third?.providerRecovery?.visitedInstanceIds, ids.slice(0, 2));
      assert.isTrue(projection.messages.every((message) => message.text === "Keep this objective"));
      yield* worker.drain();
      assert.deepEqual(sent, ids);
    }).pipe(Effect.provide(runtime));
  },
);
