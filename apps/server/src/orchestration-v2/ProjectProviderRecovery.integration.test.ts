import { assert, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_FRAMEWORK_AGENT,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProviderSession,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Option from "effect/Option";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as Harness from "../../testkit/ProviderReplayHarness.ts";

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
): ProviderAdapter.ProviderAdapter["Service"] {
  return {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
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
          capabilities: CodexProviderCapabilities,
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
          ensureThread: (thread: ProviderAdapter.ProviderAdapterEnsureThreadInput) =>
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
          }: Parameters<ProviderAdapter.ProviderAdapterSessionRuntime["resumeThread"]>[0]) =>
            Effect.succeed(providerThread),
          startTurn: (
            turn: Parameters<ProviderAdapter.ProviderAdapterSessionRuntime["startTurn"]>[0],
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
        } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime;
      }),
  };
}

const projectProviderRecoveryPipelineScenarios = [
  "budget",
  "auto_receipt",
  "process_loss",
  "stop",
  "accepted",
  "background",
  "workspace_ready",
  "workspace_legacy",
  "workspace_running",
  "workspace_native",
  "workspace_provider_turn",
  "workspace_command",
  "workspace_setup_retry",
] as const;

it.effect.each(projectProviderRecoveryPipelineScenarios)(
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
    const serverSettings = {
      projectProviderRecoveryEnabled: true,
      frameworkAgentCatalogEnabled: true,
      frameworkAutoEnabled: true,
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
    } satisfies NonNullable<Harness.ProviderReplayLayerOptions["settings"]>;
    const runtime = Harness.layerWithRegistry(
      { name: "project-provider-recovery-pipeline" },
      ProviderAdapterRegistry.layerFromAdapters(adapters),
      {
        runEffectWorker: false,
        configureMcp: scenario === "auto_receipt",
        settings: serverSettings,
        projectProviderRecovery: { environmentId, workspaceRoot: "/fixture" },
        providerInstances: {
          getInstance: (id: ProviderInstanceId) =>
            Effect.succeed(instances.find((instance) => instance.instanceId === id)),
        },
      },
    );
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("recovery-pipeline-thread");
      // Turn start reads the workspace root from the project store.
      const at = "2026-03-24T00:00:00.000Z";
      yield* (yield* ProjectStore.ProjectStoreV2).apply({
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: at,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        sequence: 1,
        eventId: EventId.make("recovery-project-created"),
        type: "project.created",
        payload: {
          projectId,
          title: "Recovery fixture",
          workspaceRoot: "/fixture",
          defaultModelSelection: null,
          scripts: [],
          createdAt: at,
          updatedAt: at,
        },
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("recovery-create"),
        threadId,
        projectId,
        title: "Recovery fixture",
        ...(scenario === "auto_receipt" ? { agentSelection: DEFAULT_FRAMEWORK_AGENT } : {}),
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
        dispatchMode: scenario.startsWith("workspace_")
          ? { type: "defer_start", workspaceStrategy: { type: "root" } }
          : { type: "start_immediately" },
      });
      if (scenario === "auto_receipt") {
        const before = yield* orchestrator.getThreadProjection(threadId);
        const source = before.runs[0]!;
        yield* orchestrator.dispatch({
          type: "auto.request.resolve",
          commandId: CommandId.make("auto-before-refusal"),
          threadId,
          runId: source.id,
          attemptId: source.activeAttemptId!,
          childThreadId: null,
          proposal: {
            action: "consult",
            taskId: null,
            agentSelection: null,
            handoff: "Administrative request only.",
          },
        });
        yield* worker.drain();
        const after = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          sent,
          [ids[0]!],
          JSON.stringify({
            runs: after.runs,
            errors: after.turnItems.filter((item) => item.type === "error"),
          }),
        );
        assert.lengthOf(after.runs, 1);
        assert.equal(after.runs[0]?.autoSpecialistInteraction?.runtimeDecision?.action, "consult");
        assert.equal(after.runs[0]?.providerRecovery?.blockedReason, "unsupported_message");
        yield* worker.drain();
        assert.deepEqual(sent, [ids[0]!]);
        return;
      }
      if (scenario.startsWith("workspace_")) {
        const preparing = yield* orchestrator.getThreadProjection(threadId);
        const run = preparing.runs[0]!;
        assert.equal(run.status, "preparing");
        assert.isEmpty(sent);
        if (scenario === "workspace_setup_retry") {
          yield* orchestrator.dispatch({
            type: "prepared-run.progress",
            commandId: CommandId.make("setup-progress"),
            threadId,
            runId: run.id,
            phase: "setup",
          });
          yield* orchestrator.dispatch({
            type: "prepared-run.fail",
            commandId: CommandId.make("setup-failed"),
            threadId,
            runId: run.id,
            failure: {
              class: "validation_error",
              message: "Setup failed after an effect",
              code: null,
              retryable: false,
            },
          });
          yield* orchestrator.dispatch({
            type: "prepared-run.retry",
            commandId: CommandId.make("setup-retry"),
            threadId,
            runId: run.id,
          });
        }
        yield* orchestrator.dispatch({
          type: "prepared-run.release",
          commandId: CommandId.make("workspace-released"),
          threadId,
          runId: run.id,
        });
        const prepared = yield* orchestrator.getThreadProjection(threadId);
        const item = prepared.turnItems.find(
          (candidate) => candidate.type === "command_execution",
        )!;
        assert.equal(item.type, "command_execution");
        if (item.type !== "command_execution") return;
        assert.equal(
          item.workspacePreparation,
          scenario === "workspace_setup_retry" ? "effects_possible" : "local_ready",
        );
        if (scenario !== "workspace_ready" && scenario !== "workspace_setup_retry") {
          const now = yield* DateTime.now;
          const { workspacePreparation: _evidence, ...legacy } = item;
          const changed =
            scenario === "workspace_legacy"
              ? legacy
              : {
                  ...item,
                  ...(scenario === "workspace_running"
                    ? { status: "running" as const, completedAt: null }
                    : {}),
                  ...(scenario === "workspace_native"
                    ? {
                        nativeItemRef: {
                          driver,
                          nativeId: "provider-command",
                          strength: "strong" as const,
                        },
                      }
                    : {}),
                  ...(scenario === "workspace_provider_turn"
                    ? { providerTurnId: ProviderTurnId.make("provider-turn") }
                    : {}),
                  ...(scenario === "workspace_command"
                    ? { id: TurnItemId.make("real-command-same-label") }
                    : {}),
                };
          const events = yield* EventSink.EventSinkV2;
          yield* events.write({
            events: [
              {
                id: EventId.make(`workspace-evidence:${scenario}`),
                type: "turn-item.updated",
                threadId,
                runId: run.id,
                occurredAt: now,
                payload: changed,
              },
            ],
          });
        }
        if (scenario !== "workspace_ready") {
          yield* worker.drain();
          const blocked = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(sent, [ids[0]!]);
          assert.lengthOf(blocked.runs, 1);
          assert.equal(blocked.runs[0]?.providerRecovery?.blockedReason, "delivery_uncertain");
          return;
        }
      }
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
      if (scenario === "stop" || scenario === "accepted" || scenario === "background") {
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
      if (scenario === "workspace_ready") {
        // Successors start directly; the already settled workspace is never bootstrapped again.
        assert.lengthOf(
          projection.turnItems.filter((item) => item.type === "command_execution"),
          1,
        );
      }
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
