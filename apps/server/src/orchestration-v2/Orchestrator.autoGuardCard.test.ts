import { assert, it } from "@effect/vitest";
import { AUTO_GUARD_HOLD_QUESTION_ID, autoGuardHoldQuestion } from "../ahrena/autoGuardHold.ts";
import {
  CommandId,
  DEFAULT_FRAMEWORK_AGENT,
  EventId,
  MessageId,
  NodeId,
  type AutoGuardHold,
  type AutoGuardHoldAnswer,
  type OrchestrationV2Actor,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  type ProviderUserInputAnswers,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import {
  AUTO_ANSWER_ENVIRONMENT_REFUSAL,
  AUTO_ANSWER_REFUSAL,
  AUTO_SEND_REFUSAL,
  hasAutoSpecialistAction,
  autoInteractionAnswer,
} from "../ahrena/autoOutcome.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

// The guard's card end to end: the real session manager, guard and orchestrator, with a provider
// double that raises the card the way a driver whose hook can wait does.

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = { instanceId, model: "test-model" };
const MESSAGE_ID = MessageId.make("message:ask");

const harness = Effect.fn("autoGuardCardHarness")(function* (name: string) {
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
  const started: ProviderAdapter.ProviderAdapterTurnInput[] = [];
  const pending = new Map<string, (answers: ProviderUserInputAnswers) => void>();
  const cards: Array<{ readonly id: RuntimeRequestId; readonly hold: AutoGuardHold }> = [];
  // The calls the guard asked about, each waiting for its card.
  const asked = yield* Queue.unbounded<{
    readonly turn: ProviderAdapter.ProviderAdapterTurnInput;
    readonly toolUseId: string;
    readonly hold: AutoGuardHold;
    readonly resolve: (asked: Awaited<ReturnType<ProviderAdapter.AutoHoldAsk>>) => void;
  }>();
  const capabilities = CodexProviderCapabilities;
  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        return {
          instanceId,
          driver,
          enforcesAutoAnswerGuard: true as const,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: modelSelection.model,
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
              nativeThreadRef: { driver, nativeId: `native:${threadId}`, strength: "strong" },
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
          startTurn: (turn) =>
            Effect.gen(function* () {
              started.push(turn);
              yield* Queue.offer(events, {
                type: "provider_turn.updated",
                driver,
                providerTurn: {
                  id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                  providerThreadId: turn.providerThread.id,
                  nodeId: turn.rootNodeId,
                  runAttemptId: turn.attemptId,
                  nativeTurnRef: {
                    driver,
                    nativeId: `native:${turn.attemptId}`,
                    strength: "strong",
                  },
                  ordinal: turn.providerTurnOrdinal,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              });
            }),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: (response) =>
            Effect.sync(() => pending.get(response.requestId)?.(response.answers ?? {})),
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

  // What the Claude adapter does for a held call: publish the card, then wait for its answer.
  const nextCard = Effect.gen(function* () {
    const { turn, toolUseId, hold, resolve } = yield* Queue.take(asked);
    const now = yield* DateTime.now;
    const id = RuntimeRequestId.make(`hold:${toolUseId}`);
    const nodeId = NodeId.make(`node:${id}`);
    const held = { ...hold, nativeItemId: toolUseId };
    const nativeItemRef = { driver, nativeId: toolUseId, strength: "strong" as const };
    const node: OrchestrationV2ExecutionNode = {
      id: nodeId,
      threadId: turn.threadId,
      runId: turn.runId,
      parentNodeId: turn.rootNodeId,
      rootNodeId: turn.rootNodeId,
      kind: "user_input_request",
      status: "waiting",
      countsForRun: false,
      providerThreadId: turn.providerThread.id,
      providerTurnId: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
      nativeItemRef,
      runtimeRequestId: id,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: null,
    };
    const request: OrchestrationV2RuntimeRequest = {
      id,
      nodeId,
      providerTurnId: node.providerTurnId,
      nativeRequestRef: nativeItemRef,
      kind: "user_input",
      status: "pending",
      responseCapability: {
        type: "live",
        providerSessionId: turn.providerThread.providerSessionId!,
      },
      createdAt: now,
      resolvedAt: null,
      autoGuardHold: held,
    };
    const turnItem: OrchestrationV2TurnItem = {
      id: TurnItemId.make(`item:${id}`),
      threadId: turn.threadId,
      runId: turn.runId,
      nodeId,
      providerThreadId: turn.providerThread.id,
      providerTurnId: node.providerTurnId,
      nativeItemRef,
      parentItemId: null,
      ordinal: 500 + cards.length,
      status: "waiting",
      title: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "user_input_request",
      requestId: id,
      questions: [autoGuardHoldQuestion(held)],
      autoGuardHold: held,
    };
    pending.set(id, (answers) => resolve({ nativeItemId: toolUseId, answers }));
    yield* Queue.offer(events, { type: "node.updated", driver, node });
    yield* Queue.offer(events, {
      type: "runtime_request.updated",
      driver,
      runtimeRequest: request,
    });
    yield* Queue.offer(events, { type: "turn_item.updated", driver, turnItem });
    const card = { id, hold: held };
    cards.push(card);
    return card;
  });

  const startAnswerTurn = (text: string) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const sink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make(`thread:${name}`);
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make(`project:${name}`),
        title: "Guard card",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: "user",
        creationSource: "web",
      });
      const { thread } = yield* orchestrator.getThreadProjection(threadId);
      yield* sink.write({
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
      // A slash command skips the router, so the run's decision is written here.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("ask"),
        threadId,
        messageId: MESSAGE_ID,
        text,
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      yield* sink.write({
        events: [
          {
            id: EventId.make("event:answer-decision"),
            type: "run.auto-interaction-recorded",
            threadId,
            runId: run.id,
            occurredAt: yield* DateTime.now,
            payload: {
              runId: run.id,
              interaction: {
                taskId: run.rootNodeId!,
                kind: "status",
                resolution: "coordination",
                runtimeDecision: {
                  requestId: MESSAGE_ID,
                  action: "answer",
                  context: "Answer directly.",
                },
              },
            },
          },
        ],
      });
      yield* worker.drain();
      return { threadId, turn: started[0]! };
    });

  // Makes a tool call as the provider would.
  const call = (
    turn: ProviderAdapter.ProviderAdapterTurnInput,
    toolUseId: string,
    toolName: string,
    toolInput: unknown,
  ) =>
    Effect.promise(() =>
      turn.autoAnswerGuard!(
        toolName,
        toolInput,
        (hold) =>
          new Promise((resolve) => {
            Queue.offerUnsafe(asked, { turn, toolUseId, hold, resolve });
          }),
      ),
    );

  const answer = (
    threadId: ThreadId,
    card: { readonly id: RuntimeRequestId },
    value: AutoGuardHoldAnswer | string,
    createdBy: OrchestrationV2Actor = "user",
  ) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      // The card is stored before a person can answer it.
      yield* orchestrator.getThreadProjection(threadId).pipe(
        Effect.flatMap(({ turnItems }) =>
          turnItems.some((item) => item.type === "user_input_request" && item.requestId === card.id)
            ? Effect.void
            : Effect.fail("not stored" as const),
        ),
        Effect.eventually,
      );
      yield* orchestrator.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make(`answer:${createdBy}:${card.id}`),
        threadId,
        requestId: card.id,
        answers: { [AUTO_GUARD_HOLD_QUESTION_ID]: value },
        createdBy,
        creationSource: createdBy === "user" ? "web" : "mcp",
      });
      yield* worker.drain();
    });

  const complete = (turn: ProviderAdapter.ProviderAdapterTurnInput) =>
    Effect.gen(function* () {
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const done = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === turn.runId &&
            event.payload.status === "completed",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* Queue.offer(events, {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThread.id,
        providerTurnId: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
        runOrdinal: turn.runOrdinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Fiber.join(done);
      yield* worker.drain();
    });

  return { layer, started, cards, complete, nextCard, startAnswerTurn, call, answer };
});

const CREATE_PROFILE = { command: "aws configure set region us-east-1 --profile coris" };

// The card a running call raises; a call that settles without one fails the test.
const raised = (h: Effect.Success<ReturnType<typeof harness>>, verdict: Fiber.Fiber<unknown>) =>
  Effect.raceFirst(
    h.nextCard,
    Fiber.join(verdict).pipe(
      Effect.flatMap((settled) => Effect.die(`no card was raised: ${String(settled)}`)),
    ),
  );

// Starts the call, waits for its card and answers it; the call's verdict is returned.
const heldCall = Effect.fnUntraced(function* (
  h: Effect.Success<ReturnType<typeof harness>>,
  threadId: ThreadId,
  turn: ProviderAdapter.ProviderAdapterTurnInput,
  toolUseId: string,
  [toolName, toolInput]: readonly [string, unknown],
  value: AutoGuardHoldAnswer | string,
) {
  const verdict = yield* h.call(turn, toolUseId, toolName, toolInput).pipe(Effect.forkScoped);
  const card = yield* raised(h, verdict);
  yield* h.answer(threadId, card, value);
  return { card, verdict: yield* Fiber.join(verdict) };
});

it.effect.each([
  {
    name: "#845/AC-1 case 1: the edit of ~/.aws/config",
    call: ["Bash", CREATE_PROFILE] as const,
  },
  {
    name: "#845/AC-1 case 5: create_issue on a connector",
    call: ["mcp__claude_ai_GitHub__create_issue", { title: "Guard card" }] as const,
  },
  {
    name: "#845/AC-3 case 3: opening a new thread with the handoff",
    call: [
      "mcp__ahrena-code__ahrena_thread_send",
      { threadId: "thread:someone-else", message: "Handoff: run the plan." },
    ] as const,
  },
])("$name raises the card and Do it runs it in the same turn", ({ call }) =>
  Effect.gen(function* () {
    const h = yield* harness(`card-${call[0].slice(-12).toLowerCase()}`);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, turn } = yield* h.startAnswerTurn("/go");
      const { card, verdict } = yield* heldCall(h, threadId, turn, "toolu_1", call, "do-it");

      assert.isNull(verdict);
      assert.include(card.hold.description, Object.values(call[1])[0] as string);
      assert.lengthOf(h.started, 1, "no message is resent and no second turn starts");
      // The card quotes model text, so only the click is recorded as the person's words.
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const reply = projection.messages.find((message) => message.id === `async-answer:${card.id}`);
      assert.equal(reply?.text, "Do it");
      const interaction = projection.runs[0]!.autoSpecialistInteraction!;
      assert.equal(interaction.guardHold?.answer, "do-it");
      assert.deepEqual(interaction.runtimeDecision?.approvedCall, {
        fingerprint: card.hold.fingerprint,
        nativeItemId: "toolu_1",
      });
      assert.deepEqual(interaction.runtimeDecision?.approvedItemIds, ["toolu_1"]);
    }).pipe(Effect.provide(h.layer));
  }),
);

it.effect("#845/AC-4 a second call raises a new card and no approval runs twice", () =>
  Effect.gen(function* () {
    const h = yield* harness("card-twice");
    yield* Effect.gen(function* () {
      const { threadId, turn } = yield* h.startAnswerTurn("/go");
      const first = ["Bash", CREATE_PROFILE] as const;
      const other = ["Bash", { command: "aws s3 rb s3://bucket" }] as const;
      assert.isNull((yield* heldCall(h, threadId, turn, "toolu_1", first, "do-it")).verdict);
      const second = yield* heldCall(h, threadId, turn, "toolu_2", other, "dont-do-it");
      assert.include(second.verdict as string, "must not do it");
      const repeat = yield* heldCall(h, threadId, turn, "toolu_3", first, "dont-do-it");
      assert.include(repeat.verdict as string, "must not do it");
      // A click on a new card for the same call is a new approval.
      assert.isNull((yield* heldCall(h, threadId, turn, "toolu_4", first, "do-it")).verdict);
      assert.lengthOf(h.cards, 4);
    }).pipe(Effect.provide(h.layer));
  }),
);

it.effect("#845/AC-6 the other answers refuse the call with their own outcome", () =>
  Effect.gen(function* () {
    const h = yield* harness("card-others");
    yield* Effect.gen(function* () {
      const { threadId, turn } = yield* h.startAnswerTurn("/go");
      const held = ["Bash", CREATE_PROFILE] as const;
      const handed = yield* heldCall(h, threadId, turn, "toolu_1", held, "hand-to-specialist");
      assert.include(handed.verdict as string, "delegate_task");
      const replied = yield* heldCall(h, threadId, turn, "toolu_2", held, "Use sa-east-1.");
      assert.include(replied.verdict as string, "Use sa-east-1.");
    }).pipe(Effect.provide(h.layer));
  }),
);

it.effect("#845/AC-5 refuses with no card what the person's ask cannot lift", () =>
  Effect.gen(function* () {
    const h = yield* harness("card-none");
    yield* Effect.gen(function* () {
      const { turn } = yield* h.startAnswerTurn("/go");
      const refused = [
        ["mcp__claude_ai_Slack__slack_send_message", { message: "hi" }, AUTO_SEND_REFUSAL],
        [
          "mcp__ahrena-code__ahrena_thread_read",
          { threadId: "t", environmentId: "elsewhere" },
          AUTO_ANSWER_ENVIRONMENT_REFUSAL,
        ],
        ["mcp__ahrena-code__memory_query", { query: "x" }, AUTO_ANSWER_REFUSAL],
        ["Bash", { command: `gh secret set T --body ghp_${"a1".repeat(18)}` }, AUTO_ANSWER_REFUSAL],
      ] as const;
      for (const [index, [toolName, toolInput, refusal]] of refused.entries())
        assert.equal(yield* h.call(turn, `toolu_${index}`, toolName, toolInput), refusal);
      assert.deepEqual(h.cards, []);
    }).pipe(Effect.provide(h.layer));
  }),
);

it.effect("#845/AC-1 only the person's click approves a held call", () =>
  Effect.gen(function* () {
    const h = yield* harness("card-agent-answer");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, turn } = yield* h.startAnswerTurn("/go");
      const verdict = yield* h
        .call(turn, "toolu_1", "Bash", CREATE_PROFILE)
        .pipe(Effect.forkScoped);
      const card = yield* raised(h, verdict);
      const byAgent = yield* Effect.exit(h.answer(threadId, card, "do-it", "agent"));
      assert.equal(byAgent._tag, "Failure");
      const [run] = (yield* orchestrator.getThreadProjection(threadId)).runs;
      assert.isUndefined(run!.autoSpecialistInteraction?.runtimeDecision?.approvedCall);
      yield* h.answer(threadId, card, "do-it");
      assert.isNull(yield* Fiber.join(verdict));
    }).pipe(Effect.provide(h.layer));
  }),
);

it.effect("#845/AC-1 the post-turn check accepts exactly the approved call", () =>
  Effect.gen(function* () {
    const h = yield* harness("card-post-turn");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, turn } = yield* h.startAnswerTurn("/go");
      yield* heldCall(h, threadId, turn, "toolu_1", ["Bash", CREATE_PROFILE], "do-it");
      const [run] = (yield* orchestrator.getThreadProjection(threadId)).runs;
      const answer = autoInteractionAnswer(run!.autoSpecialistInteraction, MESSAGE_ID);
      const now = yield* DateTime.now;
      const connector = (nativeId: string): OrchestrationV2TurnItem => ({
        id: TurnItemId.make(`item:${nativeId}`),
        threadId,
        runId: run!.id,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: { driver, nativeId, strength: "strong" },
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "dynamic_tool",
        toolName: "mcp__claude_ai_GitHub__create_issue",
        input: {},
      });
      assert.isFalse(hasAutoSpecialistAction([connector("toolu_1")], { answer }));
      assert.isTrue(hasAutoSpecialistAction([connector("toolu_9")], { answer }));
    }).pipe(Effect.provide(h.layer));
  }),
);

it.effect(
  "#845/AC-2 Do it on a refused Agent call starts an ad hoc child that wakes the chat",
  () =>
    Effect.gen(function* () {
      const h = yield* harness("card-agent");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { threadId, turn } = yield* h.startAnswerTurn("/research the Coris market");
        const agent = [
          "Agent",
          {
            subagent_type: "general-purpose",
            description: "market research",
            prompt: "Research the Coris market.",
          },
        ] as const;
        const { verdict } = yield* heldCall(h, threadId, turn, "toolu_1", agent, "do-it");

        assert.include(verdict as string, "ad hoc agent");
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const [task] = projection.subagents;
        assert.deepEqual(task?.noCanonicalFit?.competence, "market research");
        assert.include(task?.noCanonicalFit?.reason, "Do it");
        assert.equal(task?.completionWake, "always");
        assert.include(task?.prompt, "Research the Coris market.");
        assert.include(task?.prompt, "/research the Coris market");
        const interaction = projection.runs[0]!.autoSpecialistInteraction!;
        assert.equal(interaction.guardHold?.startedTaskId, task?.id);
        assert.isUndefined(interaction.runtimeDecision?.approvedCall);
        const child = yield* orchestrator.getThreadProjection(task!.childThreadId!);
        assert.isNull(child.thread.agentSelection ?? null);
        assert.lengthOf(h.started, 2, "the child's turn started");

        yield* h.complete(h.started[1]!);
        yield* h.complete(turn);
        const woken = (yield* orchestrator.getThreadProjection(threadId)).messages.filter(
          (message) => message.delegatedCompletion !== undefined,
        );
        assert.lengthOf(woken, 1, "the child's result reaches the chat through the wake");
      }).pipe(Effect.provide(h.layer));
    }),
);

it.effect("#845/AC-2 a child the runtime refuses to start leaves the call refused", () =>
  Effect.gen(function* () {
    const h = yield* harness("card-agent-refused");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, turn } = yield* h.startAnswerTurn("/research twice");
      const agent = ["Agent", { description: "market research", prompt: "Research." }] as const;
      yield* heldCall(h, threadId, turn, "toolu_1", agent, "do-it");
      // The same competence is already running.
      const second = yield* heldCall(h, threadId, turn, "toolu_2", agent, "do-it");

      assert.include(second.verdict as string, "no child could be started");
      assert.include(second.verdict as string, "correlation id");
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(projection.subagents, 1);
      assert.isUndefined(projection.runs[0]!.autoSpecialistInteraction?.guardHold?.startedTaskId);
    }).pipe(Effect.provide(h.layer));
  }),
);
