import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import { projectionOf } from "../testkit/story/ThreadCommands.ts";

const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const altModel = { instanceId: ProviderInstanceId.make("codex_alt"), model: "gpt-5.5" };
const claudeModel = { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4-6" };

describe("Spec: Queue and Holds", () => {
  it.effect.each(["provider_error", "usage_limit"] as const)(
    "holds a queued message after a %s failure until resumed or reset passes",
    (failureClass) => {
      const story = Story.make({ name: `queue-hold-${failureClass}` });
      const t1 = Thread.ref(`queue-hold-${failureClass}`);
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "queued")),
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Provider failed",
            class: failureClass,
            code: "provider_failed",
            ...(failureClass === "usage_limit" ? { resetInMs: 60 * 60_000 } : {}),
          }),
        ),
        ...(failureClass === "provider_error"
          ? [
              Story.runs(t1, ["failed", "queued:held"]),
              Story.when(Thread.resumeQueue(t1)),
              Story.turnStarts(t1, "queued"),
              Story.emit(Provider.turnCompleted(t1)),
              Story.runs(t1, ["failed", "completed"]),
            ]
          : [
              Story.resumeQueuedRuns(),
              Story.runs(t1, ["failed", "queued"]),
              Story.projection(t1, (p) => {
                assert.isFalse(p.turnItems.some((item) => item.runId === p.runs[1]?.id));
              }),
              Story.when(Thread.resumeQueue(t1)),
              Story.rejected("OrchestratorDispatchError", /Continue the limited thread/),
              Story.runs(t1, ["failed", "queued"]),
            ]),
      );
    },
  );

  it.effect("releases held agent messages once a later run completes, not the user's", () => {
    const story = Story.make({ name: "queue-release-held-agent" });
    const t1 = Thread.ref("held-agent");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(
        Thread.queue(t1, "agent-issue", { createdBy: "agent", creationSource: "server" }),
        Thread.queue(t1, "user-follow-up"),
      ),
      Story.emit(Provider.turnFailed(t1, { message: "transient 502" })),
      Story.runs(t1, ["failed", "queued:held", "queued:held"]),

      // A new turn completing releases the held agent message while leaving the user's held.
      Story.when(Thread.send(t1, "tick", { createdBy: "agent", creationSource: "server" })),
      Story.turnStarts(t1, "tick"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "agent-issue"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["failed", "queued:held", "completed", "completed"]),
    );
  });

  it.effect.each(["the reset passes", "the user resumes"] as const)(
    "holds a limited provider's queue through another provider's turn until %s",
    (release) => {
      const story = Story.make({
        name: `queue-limit-switch-${release}`,
        defaultModel: codexModel,
        providers: {
          codex: { driver: "codex" },
          codex_alt: { driver: "codex" },
        },
      });
      const t1 = Thread.ref(`limit-switch-${release}`);
      return story(
        Story.when(Thread.create(t1, { modelSelection: codexModel })),
        Story.when(Thread.send(t1, "limited")),
        Story.turnStarts(t1, "limited"),
        Story.when(Thread.queue(t1, "queued-codex", { modelSelection: codexModel })),
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Usage limit reached",
            class: "usage_limit",
            code: "usage_limit",
            resetInMs: 60 * 60_000,
          }),
        ),

        // A turn on another provider unloads codex and completes while codex remains limited.
        Story.when(Thread.send(t1, "alt-turn", { modelSelection: altModel })),
        Story.call(story.providers.codex.unloadThread, { threadId: t1 }),
        Story.succeed(story.providers.codex.unloadThread),
        Story.call(story.providers.codex_alt.startTurn, { threadId: t1, text: /alt-turn/ }),
        Story.succeed(story.providers.codex_alt.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.resumeQueuedRuns(),
        Story.runs(t1, ["failed", "queued", "completed"]),

        ...(release === "the reset passes"
          ? [Story.advance("61 minutes"), Story.resumeQueuedRuns()]
          : [
              Story.when(Thread.resumeQueue(t1)),
              Story.call(story.providers.codex_alt.unloadThread, { threadId: t1 }),
              Story.succeed(story.providers.codex_alt.unloadThread),
            ]),
        Story.call(story.providers.codex.startTurn, { threadId: t1, text: /queued-codex/ }),
        Story.succeed(story.providers.codex.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["failed", "completed", "completed"]),
      );
    },
  );

  it.effect(
    "starts queued agent and scheduled deliveries on a model selection set while they waited",
    () => {
      const picked = { ...codexModel, model: "gpt-5.5" };
      const story = Story.make({
        name: "queue-later-model-pick",
        defaultModel: codexModel,
        providers: {
          codex: { driver: "codex" },
          codex_alt: { driver: "codex" },
        },
      });
      const t1 = Thread.ref("later-pick-agent");
      const t2 = Thread.ref("later-pick-scheduled");
      return story(
        // Agent message with no explicit model inherits the selection picked while waiting.
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "agent msg", { createdBy: "agent", creationSource: "mcp" })),
        Story.when(Thread.setModel(t1, picked)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.call(story.providers.codex.applyModelSelection, { threadId: t1 }),
        Story.succeed(story.providers.codex.applyModelSelection),
        Story.call(story.providers.codex.startTurn, { threadId: t1, text: /agent msg/ }),
        Story.succeed(story.providers.codex.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.projection(t1, (p) => {
          assert.deepEqual(p.runs[1]?.modelSelection, picked);
          assert.deepEqual(p.thread.modelSelection, picked);
        }),

        // Scheduled task delivery follows a provider/model change made while the queue was held.
        Story.runningTurn(t2, "busy"),
        Story.when(
          Thread.queue(t2, "scheduled prompt", {
            scheduledTaskId: ScheduledTaskId.make("task:later-pick"),
          }),
        ),
        Story.when(Thread.stop(t2)),
        Story.call(story.providers.codex.interruptTurn, { threadId: t2 }),
        Story.succeed(story.providers.codex.interruptTurn),
        Story.emit(Provider.turnInterrupted(t2)),
        Story.when(Thread.setModel(t2, altModel)),
        Story.when(Thread.resumeQueue(t2)),
        Story.call(story.providers.codex.unloadThread, { threadId: t2 }),
        Story.succeed(story.providers.codex.unloadThread),
        Story.call(story.providers.codex_alt.startTurn, {
          threadId: t2,
          text: /scheduled prompt/,
        }),
        Story.succeed(story.providers.codex_alt.startTurn),
        Story.emit(Provider.turnRunning(t2)),
        Story.emit(Provider.turnCompleted(t2)),
        Story.projection(t2, (p) => {
          assert.deepEqual(p.runs[1]?.modelSelection, altModel);
          assert.equal(p.thread.providerInstanceId, altModel.instanceId);
        }),
      );
    },
  );

  it.effect("places held queued messages after a continuation that started first", () => {
    const story = Story.make({ name: "queue-continuation-order" });
    const t1 = Thread.ref("continuation-order");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "first-queued"), Thread.queue(t1, "second-queued")),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1)),
      Story.runs(t1, ["interrupted", "queued:held", "queued:held"]),

      Story.when(Thread.send(t1, "continue")),
      Story.turnStarts(t1, "continue"),
      Story.when(Thread.resumeQueue(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "first-queued"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "second-queued"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.projection(t1, (p) => {
        const texts = p.runs.map(
          (run) => p.messages.find((msg) => msg.id === run.userMessageId)?.text,
        );
        assert.deepEqual(texts, ["active", "continue", "first-queued", "second-queued"]);
        const ordinals = p.runs.map((run) => run.ordinal);
        assert.deepEqual(
          ordinals,
          ordinals.toSorted((a, b) => a - b),
        );
      }),
    );
  });

  it.effect(
    "rejects moving a queued message ahead of a wake notification and starts wakes behind a failure",
    () => {
      const story = Story.make({ name: "queue-wake-ordering" });
      const t1 = Thread.ref("wake-ordering");
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(
          Thread.queue(t1, "provider-wake", {
            createdBy: "agent",
            creationSource: "provider",
            notification: {
              source: { kind: "background_task" },
              outcome: "updated",
              summary: "Background activity updated",
            },
          }),
          Thread.queue(t1, "queued-user"),
        ),
        // Wake notifications stay ahead of user-queued messages.
        Story.when(Thread.reorderQueued(t1, 1, 0)),
        Story.rejected("OrchestratorDispatchError", /cannot be reordered ahead/),

        // When the active run fails, the provider wake still starts while the user's message is held.
        Story.emit(Provider.turnFailed(t1, { message: "HTTP 502" })),
        Story.turnStarts(t1, "provider-wake"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["failed", "completed", "queued:held"]),
      );
    },
  );

  it.effect("edits, re-targets provider/model, and removes queued runs", () => {
    const story = Story.make({
      name: "queue-edit-remove",
      defaultModel: claudeModel,
      providers: {
        claude: { driver: "claudeAgent" },
        codex: { driver: "codex" },
        codex_alt: { driver: "codex" },
      },
    });
    const t1 = Thread.ref("queue-edit");
    const editedSelection = {
      ...altModel,
      options: [
        { id: "reasoningEffort", value: "medium" },
        { id: "fastMode", value: true },
      ],
    };
    return story(
      Story.when(Thread.create(t1, { modelSelection: claudeModel })),
      Story.when(Thread.send(t1, "active")),
      Story.call(story.providers.claude.startTurn, { threadId: t1, text: "active" }),
      Story.succeed(story.providers.claude.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.when(
        Thread.queue(t1, "original", { modelSelection: codexModel }),
        Thread.queue(t1, "to-remove", { modelSelection: codexModel }),
      ),

      Story.when(
        Thread.editQueued(t1, 0, {
          text: "edited prompt",
          modelSelection: editedSelection,
        }),
      ),
      Story.when(Thread.cancelQueued(t1, 1)),
      Story.projection(t1, (p) => {
        const edited = p.runs[1]!;
        const cancelled = p.runs[2]!;
        assert.deepEqual(edited.modelSelection, editedSelection);
        assert.equal(cancelled.status, "cancelled");
        assert.isFalse(
          p.visibleTurnItems.some(
            (row) => row.item.type === "user_message" && row.item.runId === cancelled.id,
          ),
        );
      }),

      Story.emit(Provider.turnCompleted(t1)),
      Story.call(story.providers.claude.unloadThread, { threadId: t1 }),
      Story.succeed(story.providers.claude.unloadThread),
      Story.call(story.providers.codex_alt.startTurn, {
        threadId: t1,
        text: /edited prompt/,
      }),
      Story.succeed(story.providers.codex_alt.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed", "cancelled"]),
    );
  });
});

/** The parent's delegated tasks, in the order delegated, as their place in the slot queue. */
const slotQueue =
  (expected: ReadonlyArray<number | undefined>) => (projection: OrchestrationV2ThreadProjection) =>
    assert.deepEqual(
      projection.subagents.map((task) => task.slotQueuePosition),
      expected,
    );

describe("Spec: Heavy Run Limit", () => {
  const limited = (name: string, maxHeavyAgentRuns: number) =>
    Story.make({ name, settings: { maxHeavyAgentRuns } });
  const setup = (name: string) => {
    const parent = Thread.ref(`${name}-parent`);
    const [a, b, c, d] = [
      Thread.ref(`${name}-a`),
      Thread.ref(`${name}-b`),
      Thread.ref(`${name}-c`),
      Thread.ref(`${name}-d`),
    ] as const;
    const delegate = (
      child: typeof a,
      role: "implementation" | "test" | "review" = "implementation",
    ) =>
      Story.when(
        Thread.delegate(parent, child, { as: child, role, completionWake: "settled_only" }),
      );
    return { parent, a, b, c, d, delegate };
  };

  it.effect.each(["completed", "failed", "interrupted"] as const)(
    "#610/AC-1 #611/AC-2 holds the run past the limit and starts it when a running one is %s",
    (ending) => {
      const name = `heavy-limit-${ending}`;
      const story = limited(name, 2);
      const { parent, a, b, c, delegate } = setup(name);
      return story(
        Story.runningTurn(parent, "delegate"),
        delegate(a),
        Story.turnStarts(a),
        delegate(b, "review"),
        Story.turnStarts(b),
        delegate(c, "test"),
        Story.runs(c, ["queued"]),
        Story.projection(parent, slotQueue([undefined, undefined, 1])),

        ...(ending === "completed"
          ? [Story.emit(Provider.turnCompleted(a))]
          : ending === "failed"
            ? [Story.emit(Provider.turnFailed(a, { message: "boom" }))]
            : [Story.when(Thread.stop(a)), ...Story.turnInterrupts(a)]),
        Story.turnStarts(c),
        Story.runs(a, [ending]),
        Story.runs(c, ["running"]),
        Story.projection(parent, slotQueue([undefined, undefined, undefined])),
      );
    },
  );

  it.effect("#610/AC-1 #611/AC-1 starts waiting runs in arrival order", () => {
    const story = limited("heavy-fifo", 1);
    const { parent, a, b, c, delegate } = setup("heavy-fifo");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      delegate(b),
      delegate(c),
      Story.projection(parent, slotQueue([undefined, 1, 2])),
      Story.emit(Provider.turnCompleted(a)),
      Story.turnStarts(b),
      Story.runs(c, ["queued"]),
      Story.projection(parent, slotQueue([undefined, undefined, 1])),
      Story.emit(Provider.turnCompleted(b)),
      Story.turnStarts(c),
    );
  });

  it.effect.each(["cancels it", "stops its thread"] as const)(
    "#610/AC-5 #611/AC-1 never starts a waiting run once the user %s, and the next keeps its place",
    (action) => {
      const name = `heavy-stop-${action}`;
      const story = limited(name, 1);
      const { parent, a, b, c, delegate } = setup(name);
      return story(
        Story.runningTurn(parent, "delegate"),
        delegate(a),
        Story.turnStarts(a),
        delegate(b),
        delegate(c),
        Story.when(action === "cancels it" ? Thread.cancelQueued(b) : Thread.stop(b)),
        Story.projection(parent, slotQueue([undefined, undefined, 1])),
        Story.emit(Provider.turnCompleted(a)),
        Story.turnStarts(c),
        Story.runs(b, [action === "cancels it" ? "cancelled" : "queued:held"]),
      );
    },
  );

  it.effect(
    "#610/AC-2 #611/AC-1 neither holds nor counts light roles and threads the user starts",
    () => {
      const story = limited("heavy-light", 1);
      const { parent, a, b, c, d } = setup("heavy-light");
      const own = Thread.ref("heavy-light-own");
      const light = (child: typeof a, role: "research" | "design" | "general") =>
        Story.when(
          Thread.delegate(parent, child, { as: child, role, completionWake: "settled_only" }),
        );
      return story(
        Story.runningTurn(parent, "delegate"),
        light(a, "research"),
        Story.turnStarts(a),
        light(b, "design"),
        Story.turnStarts(b),
        light(c, "general"),
        Story.turnStarts(c),
        // Light runs and the user's own took no slot, so the first heavy run starts.
        Story.when(
          Thread.delegate(parent, d, { as: d, role: "test", completionWake: "settled_only" }),
        ),
        Story.turnStarts(d),
        // At the limit, the user's thread still starts.
        Story.runningTurn(own, "mine"),
      );
    },
  );

  it.effect(
    "#610/AC-4 #611/AC-1 keeps active runs when the limit is lowered and waits until below it",
    () => {
      const story = limited("heavy-lower", 3);
      const { parent, a, b, c, d, delegate } = setup("heavy-lower");
      return story(
        Story.runningTurn(parent, "delegate"),
        delegate(a),
        Story.turnStarts(a),
        delegate(b),
        Story.turnStarts(b),
        delegate(c),
        Story.turnStarts(c),
        Story.updateSettings({ maxHeavyAgentRuns: 2 }),
        delegate(d),
        Story.runs(a, ["running"]),
        Story.runs(b, ["running"]),
        Story.runs(c, ["running"]),
        Story.emit(Provider.turnCompleted(a)),
        Story.runs(d, ["queued"]),
        Story.emit(Provider.turnCompleted(b)),
        Story.turnStarts(d),
      );
    },
  );

  it.effect("#610/AC-4 #611/AC-1 starts a waiting run when the limit is raised", () => {
    const story = limited("heavy-raise", 1);
    const { parent, a, b, delegate } = setup("heavy-raise");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      delegate(b),
      Story.updateSettings({ maxHeavyAgentRuns: 2 }),
      Story.turnStarts(b),
    );
  });

  it.effect("#610/AC-3 #611/AC-1 takes no slot for a task that runs on another machine", () => {
    const story = limited("heavy-remote", 1);
    const { parent, a, delegate } = setup("heavy-remote");
    return story(
      Story.runningTurn(parent, "delegate"),
      Story.when({
        _tag: "CommandBuilder",
        label: "delegated_task.remote.request",
        threadId: parent,
        build: Effect.fn("Story.remoteTask")(function* (ctx, tid) {
          const run = (yield* projectionOf(ctx.orchestrator, tid)).runs.at(-1)!;
          return {
            type: "delegated_task.remote.request" as const,
            commandId: ctx.nextCommandId("remote"),
            parentThreadId: tid,
            parentRunId: run.id,
            parentNodeId: run.rootNodeId!,
            task: "over there",
            driver: ProviderDriverKind.make("codex"),
            modelSelection: ctx.defaultModel,
            remoteChild: {
              environmentId: EnvironmentId.make("other-machine"),
              threadId: ThreadId.make("thread:over-there"),
              label: "Other machine",
            },
          };
        }),
      }),
      delegate(a),
      Story.turnStarts(a),
    );
  });

  it.effect("#610/AC-1 #611/AC-1 still starts a waiting run after the server restarts", () => {
    const story = limited("heavy-restart", 1);
    const { parent, a, b, delegate } = setup("heavy-restart");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      delegate(b),
      Story.emit(Provider.turnCompleted(parent)),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      // `b` arrived before the continuation of the interrupted `a`, so it goes first.
      Story.turnStarts(b),
      Story.projection(parent, slotQueue([1, undefined])),
      Story.emit(Provider.turnCompleted(b)),
      Story.turnStarts(a),
      // The parent is told `b` ended.
      Story.turnStarts(parent),
    );
  });

  it.effect(
    "#610/AC-1 #611/AC-1 holds a run whose workspace was prepared while the limit was reached",
    () => {
      const story = limited("heavy-prepared", 1);
      const { parent, a, b, delegate } = setup("heavy-prepared");
      return story(
        Story.runningTurn(parent, "delegate"),
        Story.when(
          Thread.delegate(parent, "b", {
            as: b,
            role: "implementation",
            completionWake: "settled_only",
            workspaceStrategy: { type: "root" },
          }),
        ),
        delegate(a),
        Story.turnStarts(a),
        Story.when(Thread.releasePrepared(b)),
        Story.runs(b, ["queued"]),
        Story.emit(Provider.turnCompleted(a)),
        Story.turnStarts(b),
      );
    },
  );

  it.effect("#610/AC-1 starts the child of a run that only waits on it, at the limit", () => {
    const story = limited("heavy-nested", 1);
    const { parent, a, b, c, delegate } = setup("heavy-nested");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      // `settled_only` is how a blocking delegate_task records its child.
      Story.when(Thread.delegate(a, b, { as: b, role: "test", completionWake: "settled_only" })),
      Story.turnStarts(b),
      delegate(c),
      Story.runs(c, ["queued"]),
      Story.emit(Provider.turnCompleted(b)),
      // `a` resumes its turn without queueing again, so it still holds the only slot.
      Story.runs(a, ["running"]),
      Story.runs(c, ["queued"]),
      Story.emit(Provider.turnCompleted(a)),
      Story.turnStarts(c),
    );
  });

  it.effect("#622/AC-1 keeps a waiting run's slot until it cancels its queued child", () => {
    const story = limited("heavy-cancel-waited", 1);
    const { parent, a, b, c, d, delegate } = setup("heavy-cancel-waited");
    const blocking = (child: typeof a) =>
      Story.when(
        Thread.delegate(a, child, { as: child, role: "test", completionWake: "settled_only" }),
      );
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      delegate(c),
      Story.runs(c, ["queued"]),
      // The child `a` waits on takes its slot, ahead of the run that arrived first.
      blocking(b),
      Story.turnStarts(b),
      Story.runs(c, ["queued"]),
      blocking(d),
      Story.when(Thread.stop(d)),
      Story.runs(d, ["queued:held"]),
      Story.emit(Provider.turnCompleted(b)),
      Story.runs(c, ["queued"]),
      Story.when(Thread.cancelQueued(d)),
      Story.runs(d, ["cancelled:held"]),
      Story.runs(a, ["running"]),
      Story.runs(c, ["queued"]),
      Story.emit(Provider.turnCompleted(a)),
      Story.turnStarts(c),
    );
  });

  it.effect("#610/AC-1 starts the grandchild of a waiting run after the child's turn ends", () => {
    const story = limited("heavy-grandchild", 1);
    const { parent, a, b, c, delegate } = setup("heavy-grandchild");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      Story.when(Thread.delegate(a, b, { as: b, role: "test", completionWake: "settled_only" })),
      Story.turnStarts(b),
      Story.when(Thread.delegate(b, c, { as: c, role: "review" })),
      Story.runs(c, ["queued"]),
      Story.emit(Provider.turnCompleted(b)),
      // `a` is still waiting: the task it gave `b` is not answered until `c` is.
      Story.turnStarts(c),
    );
  });

  it.effect("#610/AC-1 keeps the slot of a run that goes on beside its own child", () => {
    const story = limited("heavy-beside", 1);
    const { parent, a, b, delegate } = setup("heavy-beside");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      Story.when(Thread.delegate(a, b, { as: b, role: "test", completionWake: "always" })),
      Story.runs(b, ["queued"]),
      Story.emit(Provider.turnCompleted(a)),
      Story.turnStarts(b),
    );
  });

  it.effect("#610/AC-1 does not let a queued run started by name pass the limit", () => {
    const story = limited("heavy-by-name", 1);
    const { parent, a, b, delegate } = setup("heavy-by-name");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      delegate(b),
      Story.when(Thread.stop(b)),
      Story.runs(b, ["queued:held"]),
      Story.when(Thread.startQueued(b)),
      Story.runs(b, ["queued"]),
      Story.projection(parent, slotQueue([undefined, 1])),
      Story.emit(Provider.turnCompleted(a)),
      Story.turnStarts(b),
    );
  });

  it.effect("#610/AC-1 keeps the slot of a run that waits on a child in a linked machine", () => {
    const story = limited("heavy-remote-wait", 1);
    const { parent, a, b, delegate } = setup("heavy-remote-wait");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      delegate(b),
      Story.runs(b, ["queued"]),
      Story.when({
        _tag: "CommandBuilder",
        label: "delegated_task.remote.request",
        threadId: a,
        build: Effect.fn(function* (ctx, tid) {
          const run = (yield* projectionOf(ctx.orchestrator, tid)).runs.at(-1)!;
          return {
            type: "delegated_task.remote.request" as const,
            commandId: ctx.nextCommandId("remote"),
            parentThreadId: tid,
            parentRunId: run.id,
            parentNodeId: run.rootNodeId!,
            task: "check the other machine",
            driver: ProviderDriverKind.make("remote"),
            modelSelection: ctx.defaultModel,
            remoteChild: {
              environmentId: EnvironmentId.make("environment:other"),
              threadId: ThreadId.make("thread:other"),
              label: "Other",
              title: "Check",
            },
            completionWake: "settled_only" as const,
          };
        }),
      }),
      Story.runs(b, ["queued"]),
      Story.emit(Provider.turnCompleted(a)),
      Story.turnStarts(b),
    );
  });

  it.effect("#610/AC-1 keeps the slot of a run that waits on a light child", () => {
    const story = limited("heavy-light-wait", 1);
    const { parent, a, b, c, delegate } = setup("heavy-light-wait");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      delegate(b),
      Story.when(
        Thread.delegate(a, c, { as: c, role: "research", completionWake: "settled_only" }),
      ),
      Story.turnStarts(c),
      Story.runs(b, ["queued"]),
      Story.emit(Provider.turnCompleted(a)),
      Story.turnStarts(b),
    );
  });

  it.effect("#610/AC-2 ignores a role on a thread no link delegated", () => {
    const story = limited("heavy-forged", 1);
    const { parent, a, delegate } = setup("heavy-forged");
    const forged = Thread.ref("heavy-forged-own");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      Story.when({
        _tag: "CommandBuilder",
        label: "thread.create with a role",
        threadId: forged,
        build: (ctx, tid) =>
          Effect.succeed({
            type: "thread.create" as const,
            commandId: ctx.nextCommandId("forged"),
            threadId: tid,
            projectId: ProjectId.make("project:heavy-forged"),
            title: "Forged role",
            modelSelection: ctx.defaultModel,
            runtimeMode: "full-access" as const,
            interactionMode: "default" as const,
            branch: null,
            worktreePath: null,
            taskRole: "test" as const,
            createdBy: "agent" as const,
            creationSource: "mcp" as const,
          }),
      }),
      Story.projection(forged, ({ thread }) => assert.isUndefined(thread.taskRole)),
      Story.when(Thread.send(forged, "go", { createdBy: "agent", creationSource: "mcp" })),
      Story.turnStarts(forged),
    );
  });

  it.effect("#610/AC-2 does not limit a fork of a heavy run", () => {
    const story = limited("heavy-fork", 1);
    const { parent, a, b, delegate } = setup("heavy-fork");
    const fork = Thread.ref("heavy-fork-copy");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      Story.emit(Provider.turnCompleted(a)),
      Story.when(Thread.fork(a, fork)),
      Story.projection(fork, ({ thread }) => assert.isUndefined(thread.taskRole)),
      delegate(b),
      Story.turnStarts(b),
      Story.when(Thread.send(fork, "go", { createdBy: "agent", creationSource: "mcp" })),
      // A fork's first turn asks the provider to copy the conversation before it starts.
      Story.call(Provider.forkThread, { threadId: fork }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(fork),
    );
  });

  it.effect("#610/AC-1 keeps a waiting run in the queue across a restart", () => {
    const story = limited("heavy-restart-order", 1);
    const { parent, a, b, delegate } = setup("heavy-restart-order");
    return story(
      Story.runningTurn(parent, "delegate"),
      delegate(a),
      Story.turnStarts(a),
      delegate(b),
      // Recovery goes through threads oldest change first, so `b` is read while `a` holds the slot.
      Story.advance("1 second"),
      Story.emit(Provider.assistantMessage(a, "still working")),
      Story.emit(Provider.turnCompleted(parent)),
      Story.reconcile("shutdown", { abortInFlightCalls: true }),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.turnStarts(b),
      // The parent hears that `a` was interrupted.
      Story.turnStarts(parent),
    );
  });
});
