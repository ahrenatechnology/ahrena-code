/**
 * The self-delegation rule for a tool that gives a role to a thread other than its caller's: a
 * launch, a role change, a fork. None of them records a child task, so a round's
 * one-session-per-issue rule cannot be kept here and grants nothing.
 */
import { type MessageId, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { guardSelfDelegation, rolesOfThread } from "../orchestration-v2/selfDelegation.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { loadCaller, unavailable } from "./threadAccess.ts";

/** Refuses the caller's own role without the operator's order; returns the order's message id. */
export const guardCallerSelfDelegation = Effect.fn("mcp.guardCallerSelfDelegation")(
  function* (input: {
    readonly agentSelection?: { readonly id: string } | null | undefined;
    readonly task?: string | undefined;
  }) {
    if (input.agentSelection == null) return undefined;
    const { threads, caller } = yield* loadCaller();
    if (caller === undefined) return undefined;
    const decision = yield* guardSelfDelegation({
      caller,
      target: input.agentSelection,
      task: input.task ?? "",
      inheritedRoles: rolesOfThread(caller.id, {
        findThread: threads.getThreadShell,
        getThreadRecords: threads.getThreadRecords,
      }).pipe(Effect.mapError(unavailable)),
      turnMessage: Effect.gen(function* () {
        const { runs } = yield* threads.getThreadRecords(caller.id, ["runs"]);
        const run = ThreadManagement.latestActiveRun({ runs });
        if (run === undefined) return undefined;
        const { messages } = yield* threads.getThreadRecords(caller.id, ["messages"], {
          messageIds: [run.userMessageId],
        });
        return messages[0];
      }).pipe(Effect.mapError(unavailable)),
    });
    if (!decision.allowed)
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: decision.reason,
      });
    return decision.authorizedByMessageId;
  },
);

/**
 * What goes to a linked environment in place of `params`: the order's id as this server decided
 * it, never as the agent claimed it, and only to an environment that takes the argument.
 */
export function forwardedWithOrder<
  P extends { readonly authorizedByMessageId?: MessageId | undefined },
>(
  params: P,
  authorizedByMessageId: MessageId | undefined,
  features: { readonly recordsSelfDelegationOrder?: boolean | undefined } | undefined,
): Omit<P, "authorizedByMessageId"> & { readonly authorizedByMessageId?: MessageId } {
  const { authorizedByMessageId: _claimed, ...sent } = params;
  return authorizedByMessageId === undefined || features?.recordsSelfDelegationOrder !== true
    ? sent
    : { ...sent, authorizedByMessageId };
}
