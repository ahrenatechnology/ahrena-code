/**
 * The self-delegation rule for a provider's native subagent spawn, asked by the adapter before
 * the child starts.
 */
import { FRAMEWORK_AGENTS, FRAMEWORK_REVISION, type ThreadId } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import { latestActiveRun } from "./activeRun.ts";
import type * as ProjectionStore from "./ProjectionStore.ts";
import {
  ahrenaRole,
  guardSelfDelegation,
  type RoundChild,
  rolesOfThread,
  roundChildren,
  selfDelegationRefusal,
} from "./selfDelegation.ts";

/** Claude's agent type for a child that is the caller again, with its conversation and role. */
const FORK_AGENT_TYPE = "fork";

const frameworkAgent = (role: string | undefined) =>
  FRAMEWORK_AGENTS.find((agent) => agent.name === role);

const frameworkRole = (agentType: string) => frameworkAgent(ahrenaRole({ id: agentType }))?.name;

/** One guard per turn: it remembers the issue sessions it allowed before they are projected. */
export function makeNativeSpawnGuard(
  store: Pick<
    ProjectionStore.ProjectionStoreV2["Service"],
    "getThread" | "getThreadRecords" | "findThread"
  >,
  threadId: ThreadId,
): (
  spawn: ProviderAdapter.NativeSubagentSpawn,
) => Effect.Effect<
  ProviderAdapter.NativeSubagentSpawnDecision,
  ProjectionStore.ProjectionStoreV2Error
> {
  const granted: Array<RoundChild> = [];
  // Parallel spawns are asked one at a time, or two could hold the same issue.
  const permit = Semaphore.makeUnsafe(1);

  const turnMessage = Effect.gen(function* () {
    const { runs } = yield* store.getThreadRecords(threadId, ["runs"]);
    const run = latestActiveRun({ runs });
    if (run === undefined) return undefined;
    const { messages } = yield* store.getThreadRecords(threadId, ["messages"], {
      messageIds: [run.userMessageId],
    });
    return messages[0];
  });
  const children = Effect.gen(function* () {
    const { subagents } = yield* store.getThreadRecords(threadId, ["subagents"]);
    const projected = yield* roundChildren({ tasks: subagents, findThread: store.findThread });
    return [...projected, ...granted];
  });

  return Effect.fn("selfDelegation.nativeSpawn")(function* (
    spawn: ProviderAdapter.NativeSubagentSpawn,
  ) {
    const thread = yield* store.getThread(threadId);
    const nested = spawn.callerAgentType !== undefined;
    const callerRole = nested ? frameworkRole(spawn.callerAgentType!) : undefined;
    const fork = spawn.agentType === FORK_AGENT_TYPE;
    const target = fork
      ? nested
        ? callerRole
        : ahrenaRole(thread.agentSelection)
      : spawn.agentType === undefined
        ? undefined
        : ahrenaRole({ id: spawn.agentType });
    const agent = frameworkAgent(target);
    const allowed: ProviderAdapter.NativeSubagentSpawnDecision = {
      allowed: true,
      ...(agent === undefined
        ? {}
        : { agentSelection: { id: agent.id, revision: FRAMEWORK_REVISION } }),
    };
    if (target === undefined) return allowed;
    if (target === callerRole)
      return { allowed: false as const, reason: selfDelegationRefusal(target) };
    const decision = yield* guardSelfDelegation({
      caller: thread,
      target: { id: target },
      task: spawn.task,
      // The order and the round are the thread's own; a native subagent inherits neither.
      turnMessage: nested ? Effect.undefined : turnMessage,
      inheritedRoles: rolesOfThread(threadId, store),
      roundChildren: nested || fork ? undefined : children,
    });
    if (decision.allowed && target === ahrenaRole(thread.agentSelection))
      granted.push({ agentSelection: { id: target }, task: spawn.task, held: true });
    return decision.allowed ? { ...allowed, ...decision } : decision;
  }, permit.withPermit);
}
