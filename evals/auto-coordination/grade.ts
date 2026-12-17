import { FRAMEWORK_AGENTS, NodeId, type AutoCoordinationProposal } from "@t3tools/contracts";
import { AUTO_HIDDEN_AGENT_NAMES } from "../../apps/server/src/ahrena/autoRouting.ts";

type FrameworkAgent = (typeof FRAMEWORK_AGENTS)[number];

/** The task a single-task case expects when it pins none. */
export const DEFAULT_TASK_ID = NodeId.make("task-api");

export interface RouterCaseExpectation {
  readonly action: string | ReadonlyArray<string>;
  readonly tasks: ReadonlyArray<{ readonly id: NodeId }>;
  readonly agentType?: string;
  readonly agentName?: string;
  readonly taskId?: string;
  readonly handoffIncludes?: string;
  readonly handoffExcludes?: string;
}

/**
 * Grades one router decision against its case. A delegation never passes when it picks an
 * executor the router must not see; an answer names neither a task nor a specialist.
 */
export const casePassed = (
  test: RouterCaseExpectation,
  decision: AutoCoordinationProposal,
  chosen: FrameworkAgent | undefined,
): boolean => {
  const expectedTaskId = test.taskId ?? (test.tasks.length === 0 ? null : DEFAULT_TASK_ID);
  const accepted = typeof test.action === "string" ? [test.action] : test.action;
  const consultTaskIds = [null, ...test.tasks.map((item) => item.id)];
  return (
    accepted.includes(decision.action) &&
    (test.agentType === undefined || chosen?.type.id === test.agentType) &&
    (test.agentName === undefined || chosen?.name === test.agentName) &&
    (test.handoffIncludes === undefined || decision.handoff.includes(test.handoffIncludes)) &&
    (test.handoffExcludes === undefined || !decision.handoff.includes(test.handoffExcludes)) &&
    (decision.action === "delegate"
      ? chosen !== undefined && !AUTO_HIDDEN_AGENT_NAMES.has(chosen.name)
      : decision.action === "answer"
        ? decision.taskId === null && decision.agentSelection === null
        : accepted.length > 1
          ? consultTaskIds.includes(decision.taskId)
          : decision.taskId === expectedTaskId)
  );
};

export type AutoRouteKind = "answer" | "delegate" | "continue" | "consult" | "check_pending";

export interface AutoRoute {
  readonly route: AutoRouteKind;
  readonly agentId: string | null;
  readonly taskId: string | null;
  readonly firstStep: string;
}

export interface AutoCaseExpectation {
  readonly route: AutoRouteKind;
  readonly agentType?: string;
  readonly agentName?: string;
  readonly taskId?: string;
}

/**
 * Grades the first route Auto takes against its case. A delegation needs a specialist Auto may
 * see, never an executor; an answer names neither a task nor a specialist; any other route
 * names no specialist, and the task it names when the case pins one.
 */
export const autoRoutePassed = (
  test: AutoCaseExpectation,
  decision: AutoRoute,
  chosen: FrameworkAgent | undefined,
): boolean =>
  decision.route === test.route &&
  (test.agentType === undefined || chosen?.type.id === test.agentType) &&
  (test.agentName === undefined || chosen?.name === test.agentName) &&
  (test.taskId === undefined || decision.taskId === test.taskId) &&
  (decision.route === "delegate"
    ? chosen !== undefined && !AUTO_HIDDEN_AGENT_NAMES.has(chosen.name)
    : decision.agentId === null) &&
  (decision.route !== "answer" || decision.taskId === null);
