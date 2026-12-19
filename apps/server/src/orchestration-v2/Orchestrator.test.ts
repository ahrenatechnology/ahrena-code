import { assert, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_FRAMEWORK_AGENT,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

// Fork-only coverage: upstream pruned the steering integration file this lived in.

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const runSelection = {
  instanceId,
  model: "test-model",
  options: [{ id: "effort", value: "xhigh" }],
};

const autoSteerHarness = Effect.fn("autoSteerHarness")(function* (name: string) {
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
  const steered: string[] = [];
  const interrupted: ProviderTurnId[] = [];
  const capabilities = {
    ...CodexProviderCapabilitiesV2,
    turns: {
      ...CodexProviderCapabilitiesV2.turns,
      supportsActiveSteering: true,
      supportsSteeringByInterruptRestart: true,
    },
  };
  const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const turnUpdated = (
          turn: ProviderAdapter.ProviderAdapterV2TurnInput,
          status: "running" | "interrupted",
        ) =>
          Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: {
              id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
              providerThreadId: turn.providerThread.id,
              nodeId: turn.rootNodeId,
              runAttemptId: turn.attemptId,
              nativeTurnRef: { driver, nativeId: `native:${turn.attemptId}`, strength: "strong" },
              ordinal: turn.providerTurnOrdinal,
              status,
              startedAt: now,
              completedAt: status === "running" ? null : now,
            },
          });
        const startTurn = (turn: ProviderAdapter.ProviderAdapterV2TurnInput) =>
          Effect.gen(function* () {
            started.push(turn);
            yield* turnUpdated(turn, "running");
          });
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: runSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn,
          compactThread: startTurn,
          steerTurn: (turn) => Effect.sync(() => void steered.push(turn.message.text)),
          interruptTurn: ({ providerTurnId }) =>
            Effect.sync(() => void interrupted.push(providerTurnId)).pipe(
              Effect.andThen(
                Effect.forEach(
                  started.filter(
                    (turn) =>
                      ProviderTurnId.make(`provider-turn:${turn.attemptId}`) === providerTurnId,
                  ),
                  (turn) =>
                    turnUpdated(turn, "interrupted").pipe(
                      Effect.andThen(
                        Queue.offer(events, {
                          type: "turn.terminal",
                          driver,
                          providerThreadId: turn.providerThread.id,
                          providerTurnId,
                          runOrdinal: turn.runOrdinal,
                          status: "interrupted",
                          failure: null,
                          threadDisposition: "reusable",
                        }),
                      ),
                    ),
                  { discard: true },
                ),
              ),
            ),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { runEffectWorker: false },
  );
  // Starts a first run on an Auto thread and returns once its provider turn is running.
  const startAutoThread = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make(`project:${name}`),
      title: "Auto steer",
      modelSelection: runSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    const running = yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("first"),
      threadId,
      messageId: MessageId.make("message:first"),
      text: "first",
      attachments: [],
      modelSelection: runSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    yield* Fiber.join(running);
    // Ingestion checks turn ownership under this lock after committing the running turn.
    yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);
    const { thread } = yield* orchestrator.getThreadProjection(threadId);
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make("event:auto-selection"),
          type: "thread.model-selection-updated",
          threadId,
          providerInstanceId: instanceId,
          occurredAt: yield* DateTime.now,
          payload: { ...thread, agentSelection: DEFAULT_FRAMEWORK_AGENT },
        },
      ],
    });
    return threadId;
  });
  return { started, steered, interrupted, layer, startAutoThread };
});

it.effect.each([
  { mode: "steer_active", text: "a new request" },
  { mode: "queue_after_active", text: "a new request" },
  { mode: "steer_active", text: "/status" },
] as const)(
  "#429/AC-1 #429/AC-2 an Auto thread handles a user's $mode send of $text",
  ({ mode, text }) =>
    Effect.gen(function* () {
      const { started, steered, interrupted, layer, startAutoThread } = yield* autoSteerHarness(
        `auto-${mode}-${text.startsWith("/") ? "slash" : "text"}`,
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startAutoThread;
        const first = started[0]!;
        const firstRunId = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!.id;
        const sentId = MessageId.make("message:auto-send");
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("auto-send"),
          threadId,
          messageId: sentId,
          text,
          attachments: [],
          modelSelection: runSelection,
          dispatchMode:
            mode === "steer_active"
              ? { type: "steer_active", targetRunId: firstRunId }
              : { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        const sent = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.userMessageId === sentId,
        )!;
        const stopsRun = mode === "steer_active" && !text.startsWith("/");
        if (!stopsRun) {
          assert.equal(sent.status, "queued", "#429/AC-2 the send waits behind the active run");
          assert.deepEqual(interrupted, []);
          assert.deepEqual(
            started.map((turn) => turn.message.text),
            ["first"],
          );
          return;
        }
        yield* worker.drain();

        assert.deepEqual(steered, [], "#429/AC-4 the message is not steered into another request");
        assert.deepEqual(
          interrupted,
          [ProviderTurnId.make(`provider-turn:${first.attemptId}`)],
          "#429/AC-1 the active run is stopped",
        );
        // This harness has no Auto planner, so the run's own coordination ends its start in a
        // failure; the message got that far only by leaving the queue as its own run.
        const runs = (yield* orchestrator.getThreadProjection(threadId)).runs;
        assert.equal(runs.find((run) => run.id === firstRunId)!.status, "interrupted");
        const own = runs.find((run) => run.userMessageId === sentId)!;
        assert.notEqual(own.id, firstRunId, "#429/AC-4 the message is not the stopped run");
        assert.notEqual(own.status, "queued", "#429/AC-1 the message is not left in the queue");
      }).pipe(Effect.provide(layer));
    }),
);
