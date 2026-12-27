import { describe, expect, it } from "@effect/vitest";
import {
  AHRENA_AUTO_ID,
  ATHENA_FRAMEWORK_AGENT,
  FRAMEWORK_REVISION,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  RunId,
  type OrchestrationV2Subagent,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { makeNativeSpawnGuard } from "./nativeSpawnGuard.ts";

const ATHENA_TYPE = "ahrena-engineering-development:athena";
const APOLLO_TYPE = "ahrena-engineering-backend:apollo";
const THREAD_ID = ThreadId.make("parent");
const refused = {
  allowed: false,
  reason: "self-delegation: athena never starts another athena; do the work in this thread",
};

interface World {
  readonly role?: { readonly id: string } | undefined;
  readonly roleMode?: "round";
  /** An Athena thread opened this one. */
  readonly openedByAthena?: true;
  /** An Apollo thread opened this one. */
  readonly openedByApollo?: true;
  /** An Athena thread sent to this one after the operator opened it. */
  readonly sentByAthena?: "as the run's message" | "steered into the run";
  /** The operator's message of the thread's active run; absent when no run is active. */
  readonly order?: string;
  /** Tasks of native children already projected, each holding its issue. */
  readonly children?: ReadonlyArray<string>;
}

// The guard reads only three store calls, and only these fields of what they return.
const partial = <T>(fields: object) => fields as T;

function guardFor(world: World) {
  const thread = partial<OrchestrationV2AppThread>({
    id: THREAD_ID,
    agentSelection: "role" in world ? world.role : ATHENA_FRAMEWORK_AGENT,
    roleMode: world.roleMode,
    deletedAt: null,
    archivedAt: null,
    settledAt: null,
    settledOverride: null,
    lineage: partial({
      parentThreadId: world.openedByAthena
        ? ThreadId.make("opener")
        : world.openedByApollo
          ? ThreadId.make("apollo-opener")
          : null,
    }),
  });
  const message = partial<OrchestrationV2ConversationMessage>({
    id: MessageId.make("message:operator"),
    createdBy: "user",
    creationSource: "web",
    text: world.order ?? "",
    runId: RunId.make("run:active"),
  });
  const run = partial<OrchestrationV2Run>({
    id: RunId.make("run:active"),
    ordinal: 1,
    status: "running",
    userMessageId: message.id,
  });
  // The operator opened the thread; the run now active came after that opening run.
  const opening = partial<OrchestrationV2Run>({
    id: RunId.make("run:opening"),
    ordinal: 0,
    status: "completed",
    userMessageId: MessageId.make("message:opening"),
  });
  const openingMessage = { ...message, id: opening.userMessageId, runId: opening.id };
  const sent = partial<OrchestrationV2ConversationMessage>({
    id: MessageId.make(
      world.sentByAthena === "steered into the run" ? "message:steer" : message.id,
    ),
    runId: run.id,
    createdBy: "agent",
    creationSource: "mcp",
    text: "Plan it",
    senderThreadId: ThreadId.make("opener"),
  });
  const messages =
    world.sentByAthena === undefined
      ? [message]
      : world.sentByAthena === "as the run's message"
        ? [openingMessage, sent]
        : [openingMessage, message, sent];
  const subagents = (world.children ?? []).map((prompt) =>
    partial<OrchestrationV2Subagent>({
      origin: "provider_native",
      agentSelection: ATHENA_FRAMEWORK_AGENT,
      childThreadId: ThreadId.make("child"),
      prompt,
      status: "running",
    }),
  );
  const store: Parameters<typeof makeNativeSpawnGuard>[0] = {
    getThread: () => Effect.succeed(thread),
    // A native child's thread names no role of its own when its task recorded it.
    findThread: (threadId) =>
      Effect.succeed(
        threadId === THREAD_ID
          ? thread
          : threadId === "opener"
            ? { ...thread, agentSelection: ATHENA_FRAMEWORK_AGENT }
            : threadId === "apollo-opener"
              ? { ...thread, agentSelection: { id: APOLLO_TYPE, revision: FRAMEWORK_REVISION } }
              : { ...thread, agentSelection: null },
      ),
    getThreadRecords: ((
      id: ThreadId,
      _fields: unknown,
      filter?: { messageIds?: ReadonlyArray<string>; messageRunIds?: ReadonlyArray<string> },
    ) =>
      Effect.succeed({
        runs:
          world.sentByAthena !== undefined
            ? id === THREAD_ID
              ? [opening, run]
              : []
            : world.order === undefined
              ? []
              : [run],
        messages: messages.filter(
          (each) =>
            (filter?.messageIds?.includes(each.id) ?? true) &&
            (filter?.messageRunIds?.includes(each.runId!) ?? true),
        ),
        subagents,
      })) as Parameters<typeof makeNativeSpawnGuard>[0]["getThreadRecords"],
  };
  return makeNativeSpawnGuard(store, THREAD_ID);
}

describe("native spawn guard", () => {
  it.effect.each([
    ["the plugin's type", ATHENA_TYPE],
    ["a fork, which is the caller again", "fork"],
  ])("#818/AC-8 #818/AC-7 refuses the thread's own role asked as %s", ([, agentType]) =>
    Effect.gen(function* () {
      expect(yield* guardFor({})({ agentType, task: "Plan it" })).toEqual(refused);
    }),
  );

  it.effect.each([
    ["the provider's default agent", {}, undefined],
    ["a thread with no role", { role: undefined }, ATHENA_TYPE],
    ["Auto starting Athena", { role: { id: AHRENA_AUTO_ID } }, ATHENA_TYPE],
  ] as const)("#818/AC-8 #818/AC-6 leaves %s unaffected", ([, world, agentType]) =>
    Effect.gen(function* () {
      expect(yield* guardFor(world)({ agentType, task: "Plan it" })).toMatchObject({
        allowed: true,
      });
    }),
  );

  it.effect(
    "#818/AC-6 #818/AC-7 names the framework agent an allowed spawn runs as, and only that",
    () =>
      Effect.gen(function* () {
        expect(yield* guardFor({})({ agentType: APOLLO_TYPE, task: "Plan it" })).toEqual({
          allowed: true,
          agentSelection: { id: APOLLO_TYPE, revision: FRAMEWORK_REVISION },
        });
        expect(yield* guardFor({})({ agentType: "general-purpose", task: "Plan it" })).toEqual({
          allowed: true,
        });
      }),
  );

  it.effect.each(["as the run's message", "steered into the run"] as const)(
    "#818/AC-8 refuses a role-less thread the role of the thread that sent to it, %s",
    (sentByAthena) =>
      Effect.gen(function* () {
        const guard = guardFor({ role: undefined, sentByAthena });
        expect(yield* guard({ agentType: ATHENA_TYPE, task: "Plan it" })).toEqual(refused);
        expect(yield* guard({ agentType: APOLLO_TYPE, task: "Plan it" })).toMatchObject({
          allowed: true,
        });
      }),
  );

  it.effect("#818/AC-8 holds a role-less thread to its opener's role and its sender's", () =>
    Effect.gen(function* () {
      const guard = guardFor({
        role: undefined,
        openedByApollo: true,
        sentByAthena: "as the run's message",
      });
      expect(yield* guard({ agentType: ATHENA_TYPE, task: "Plan it" })).toEqual(refused);
      expect(yield* guard({ agentType: APOLLO_TYPE, task: "Plan it" })).toMatchObject({
        allowed: false,
      });
    }),
  );

  it.effect("#818/AC-8 refuses the opener's role to a thread with no role of its own", () =>
    Effect.gen(function* () {
      const guard = guardFor({ role: undefined, openedByAthena: true });
      expect(yield* guard({ agentType: ATHENA_TYPE, task: "Plan it" })).toEqual(refused);
    }),
  );

  it.effect("#818/AC-8 refuses a native subagent starting its own role, whatever the thread", () =>
    Effect.gen(function* () {
      const guard = guardFor({ role: { id: AHRENA_AUTO_ID }, order: "Start another athena" });
      expect(
        yield* guard({ agentType: ATHENA_TYPE, task: "Plan it", callerAgentType: ATHENA_TYPE }),
      ).toEqual(refused);
    }),
  );

  it.effect("#818/AC-8 gives a native subagent neither the order nor the round exception", () =>
    Effect.gen(function* () {
      const guard = guardFor({ roleMode: "round", order: "Start another athena" });
      expect(
        yield* guard({
          agentType: ATHENA_TYPE,
          task: "mode: issue\nDeliver #12",
          callerAgentType: "general-purpose",
        }),
      ).toEqual(refused);
    }),
  );

  it.effect("#818/AC-8 #818/AC-3 allows the operator's order and names the message", () =>
    Effect.gen(function* () {
      const spawn = { agentType: ATHENA_TYPE, task: "Plan it" };
      expect(yield* guardFor({ order: "Start another athena" })(spawn)).toEqual({
        allowed: true,
        agentSelection: { id: ATHENA_TYPE, revision: FRAMEWORK_REVISION },
        authorizedByMessageId: "message:operator",
      });
      expect(yield* guardFor({})(spawn)).toEqual(refused);
    }),
  );

  it.effect("#818/AC-8 #818/AC-4 gives a round one native child per issue, even in parallel", () =>
    Effect.gen(function* () {
      const guard = guardFor({ roleMode: "round", order: "/round-tl acme/shop" });
      const issue = (task: string) => guard({ agentType: ATHENA_TYPE, task });
      const both = yield* Effect.all(
        [issue("mode: issue\nDeliver #12"), issue("mode: issue\nDeliver #12 again")],
        { concurrency: 2 },
      );
      expect(both).toMatchObject([{ allowed: true }, refused]);
      expect(yield* issue("mode: issue\nDeliver #13")).toMatchObject({ allowed: true });
      expect(yield* issue("/round-tl acme/shop #230")).toEqual(refused);
      expect(yield* guard({ agentType: "fork", task: "mode: issue\nDeliver #14" })).toEqual(
        refused,
      );
    }),
  );

  it.effect("#818/AC-8 #818/AC-4 refuses a second native child for a projected issue", () =>
    Effect.gen(function* () {
      const guard = guardFor({ roleMode: "round", children: ["mode: issue\nDeliver #12"] });
      expect(yield* guard({ agentType: ATHENA_TYPE, task: "mode: issue\nDeliver #12" })).toEqual(
        refused,
      );
    }),
  );
});
