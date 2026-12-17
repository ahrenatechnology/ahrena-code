import * as Schema from "effect/Schema";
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
  readonly handoffExcludes?: string | ReadonlyArray<string>;
  readonly topicCount?: number;
  readonly firstTopicIncludes?: string | ReadonlyArray<string>;
  readonly firstTopicExcludes?: string | ReadonlyArray<string>;
}

/** A specialist receives topics[0] and never the router's handoff, so a case that pins it grades that text. */
const firstTopicPassed = (test: RouterCaseExpectation, first: string | undefined): boolean =>
  (test.firstTopicIncludes === undefined && test.firstTopicExcludes === undefined) ||
  (first !== undefined &&
    [test.firstTopicIncludes ?? []].flat().every((text) => first.includes(text)) &&
    [test.firstTopicExcludes ?? []].flat().every((text) => !first.includes(text)));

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
    (test.handoffExcludes === undefined ||
      [test.handoffExcludes].flat().every((text) => !decision.handoff.includes(text))) &&
    (test.topicCount === undefined || decision.topics?.length === test.topicCount) &&
    firstTopicPassed(test, decision.topics?.[0]) &&
    (decision.action === "delegate"
      ? chosen !== undefined && !AUTO_HIDDEN_AGENT_NAMES.has(chosen.name)
      : decision.action === "answer"
        ? decision.taskId === null && decision.agentSelection === null
        : accepted.length > 1
          ? consultTaskIds.includes(decision.taskId)
          : decision.taskId === expectedTaskId)
  );
};

/** What the Auto target asks the model to report: the first route it takes. It parses CLI output, a boundary. */
export const AutoRouteSchema = Schema.Struct({
  route: Schema.Literals(["answer", "delegate", "continue", "consult", "check_pending", "reply"]),
  agentId: Schema.NullOr(Schema.String),
  taskId: Schema.NullOr(Schema.String),
  deliverable: Schema.NullOr(Schema.String),
  firstStep: Schema.String,
});

export type AutoRoute = typeof AutoRouteSchema.Type;
export type AutoRouteKind = AutoRoute["route"];

export interface AutoCaseExpectation {
  readonly route: AutoRouteKind;
  readonly agentType?: string;
  readonly agentName?: string;
  /** The task the route must name; a list accepts any task in it. */
  readonly taskId?: string | ReadonlyArray<string>;
  /** Text the deliverable the route acts on must not contain, compared without case; a route that reports no deliverable fails. */
  readonly deliverableExcludes?: string | ReadonlyArray<string>;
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
  (test.taskId === undefined ||
    (decision.taskId !== null && [test.taskId].flat().includes(decision.taskId))) &&
  (decision.route === "delegate"
    ? chosen !== undefined && !AUTO_HIDDEN_AGENT_NAMES.has(chosen.name)
    : decision.agentId === null) &&
  (decision.route !== "answer" || decision.taskId === null) &&
  (test.deliverableExcludes === undefined ||
    (decision.deliverable !== null &&
      [test.deliverableExcludes]
        .flat()
        .every((text) => !decision.deliverable!.toLowerCase().includes(text.toLowerCase()))));
