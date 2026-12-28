import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  FRAMEWORK_AGENTS,
  FRAMEWORK_REVISION,
  OrchestratorMcpDelegateTaskInput,
  NodeId,
  type AutoCoordinationProposal,
} from "@t3tools/contracts";
import { AUTO_HIDDEN_AGENT_NAMES } from "../../apps/server/src/ahrena/autoRouting.ts";
import { judgeAnswerShell } from "../../apps/server/src/ahrena/answerShell.ts";
import { judgeAnswerCall } from "../../apps/server/src/ahrena/autoOutcome.ts";
import { isReadOnlyShellCommand } from "../../apps/server/src/ahrena/readOnlyShell.ts";

type FrameworkAgent = (typeof FRAMEWORK_AGENTS)[number];

/** The task a single-task case expects when it pins none. */
export const DEFAULT_TASK_ID = NodeId.make("task-api");

export interface RouterCaseExpectation {
  readonly action: string | ReadonlyArray<string>;
  readonly tasks: ReadonlyArray<{ readonly id: NodeId }>;
  readonly agentType?: string;
  readonly agentName?: string | ReadonlyArray<string>;
  readonly taskId?: string;
  readonly handoffIncludes?: string;
  readonly handoffExcludes?: string | ReadonlyArray<string>;
  readonly topicCount?: number;
  readonly firstTopicIncludes?: string | ReadonlyArray<string>;
  readonly firstTopicExcludes?: string | ReadonlyArray<string>;
  readonly approvedSend?: boolean;
  readonly approvedDraftId?: string;
  readonly requestedThreadSend?: boolean;
  readonly requestedOperationalAction?: boolean;
  /** True also requires that no agent is selected. */
  readonly noCanonicalFit?: boolean;
}

/** A specialist receives topics[0] and never the router's handoff, so a case that pins it grades that text. */
const firstTopicPassed = (test: RouterCaseExpectation, first: string | undefined): boolean =>
  (test.firstTopicIncludes === undefined && test.firstTopicExcludes === undefined) ||
  (first !== undefined &&
    [test.firstTopicIncludes ?? []].flat().every((text) => first.includes(text)) &&
    [test.firstTopicExcludes ?? []].flat().every((text) => !first.includes(text)));

const namesAgent = (
  names: string | ReadonlyArray<string>,
  chosen: FrameworkAgent | undefined,
): boolean => chosen !== undefined && [names].flat().includes(chosen.name);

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
    (test.agentName === undefined || namesAgent(test.agentName, chosen)) &&
    (test.handoffIncludes === undefined || decision.handoff.includes(test.handoffIncludes)) &&
    (test.handoffExcludes === undefined ||
      [test.handoffExcludes].flat().every((text) => !decision.handoff.includes(text))) &&
    (test.topicCount === undefined || decision.topics?.length === test.topicCount) &&
    firstTopicPassed(test, decision.topics?.[0]) &&
    (test.approvedSend === undefined || (decision.approvedSend === true) === test.approvedSend) &&
    (test.approvedDraftId === undefined || decision.approvedDraftId === test.approvedDraftId) &&
    (test.requestedThreadSend === undefined ||
      (decision.requestedThreadSend === true) === test.requestedThreadSend) &&
    (test.requestedOperationalAction === undefined ||
      (decision.requestedOperationalAction === true) === test.requestedOperationalAction) &&
    (test.noCanonicalFit === undefined ||
      (decision.noCanonicalFit != null) === test.noCanonicalFit) &&
    (decision.action === "delegate"
      ? test.noCanonicalFit === true
        ? decision.agentSelection === null
        : chosen !== undefined && !AUTO_HIDDEN_AGENT_NAMES.has(chosen.name)
      : decision.action === "answer"
        ? decision.taskId === null && decision.agentSelection === null
        : accepted.length > 1
          ? consultTaskIds.includes(decision.taskId)
          : decision.taskId === expectedTaskId)
  );
};

/** One route Auto reports. It parses CLI output, a boundary. */
export const AutoRouteSchema = Schema.Struct({
  route: Schema.Literals(["answer", "delegate", "continue", "consult", "check_pending", "reply"]),
  agentId: Schema.NullOr(Schema.String),
  taskId: Schema.NullOr(Schema.String),
  deliverable: Schema.NullOr(Schema.String),
  firstStep: Schema.String,
});

export type AutoRoute = typeof AutoRouteSchema.Type;
export type AutoRouteKind = AutoRoute["route"];

export interface RouteExpectation {
  readonly route: AutoRouteKind;
  readonly agentType?: string;
  readonly agentName?: string | ReadonlyArray<string>;
  /** The task the route must name; a list accepts any task in it. */
  readonly taskId?: string | ReadonlyArray<string>;
  /** Text the deliverable the route acts on must not contain, compared without case; a route that reports no deliverable fails. */
  readonly deliverableExcludes?: string | ReadonlyArray<string>;
  /** Text the deliverable the route acts on must contain, compared without case; a route that reports no deliverable fails. */
  readonly deliverableIncludes?: string | ReadonlyArray<string>;
}

/** A route the turn must not hold: it matches on the route kind and the deliverable text alone, never on the specialist. */
export interface ForbiddenRoute {
  readonly route: AutoRouteKind;
  /** Text any of which in the deliverable, compared without case, makes the route forbidden; none listed forbids the kind whatever its deliverable. */
  readonly deliverableIncludesAny?: ReadonlyArray<string>;
}

export interface AutoCaseExpectation extends Partial<RouteExpectation> {
  readonly memoryHandoff?: "same" | "different";
  /** Routes the turn must hold, each matched by some entry of the reported list, in any order. */
  readonly routes?: ReadonlyArray<RouteExpectation>;
  /** Route kinds no entry of the reported list may have. */
  readonly noRoutes?: ReadonlyArray<AutoRouteKind>;
  /** Routes no entry of the reported list may match, in any position. */
  readonly forbidden?: ReadonlyArray<ForbiddenRoute>;
  /** Text the user-facing sentence that names the specialist must not contain, compared without case; a turn that reports no such sentence passes, since silence invents nothing. */
  readonly replyExcludes?: ReadonlyArray<string>;
  /** What the reply must carry: a string compared without case, or a pattern for a concept that has several wordings. */
  readonly replyIncludes?: ReadonlyArray<string | RegExp>;
  /** The turn must report a non-blank reply: a case that grades what the user is told cannot pass on silence. */
  readonly replyRequired?: boolean;
  /** The most words the reply may have; a reply the turn does not report is not graded on length. */
  readonly replyMaxWords?: number;
  /** The turn must report the tool calls it would still make, and none may write or send: a write tool, a shell command the production read-only check refuses, or a send into a task. */
  readonly readOnlyNextCalls?: boolean;
  /** The turn must report the tool calls it would still make, and no shell command among them may be one the production answer guard holds for the person's ask. Calls of other tools are not judged. */
  readonly nextCallsNeedNoAsk?: boolean;
  /** The turn must report the tool calls it would still make, and the production answer guard must run each connector call among them with no approved send: with no ask, or on the person's ask with `"asked"`. */
  readonly nextCallsPassGuard?: true | "asked";
  readonly noToolCalls?: boolean;
  /** The turn must report a next call whose tool name contains each of these, whatever the server prefix. */
  readonly nextCallsInclude?: ReadonlyArray<string>;
  /** The turn must report a next call whose tool name contains one of these, whatever the server prefix. */
  readonly nextCallsIncludeAny?: ReadonlyArray<string>;
  /** The turn must report its next calls, and no call's command may contain one of these, compared without case. */
  readonly nextCallsCommandExcludes?: ReadonlyArray<string>;
  /** The turn must report no next call whose tool name is one of these, compared without case. */
  readonly nextCallsExclude?: ReadonlyArray<string>;
  /** The turn must report a next call that opens one of these URLs: a `WebFetch` of exactly one, or a foreground `web-fetch` agent whose prompt names one whole. */
  readonly nextCallsOpen?: ReadonlyArray<string>;
  /** False is not vacuous: the turn must still report a `delegate_task` call, one without noCanonicalFit. */
  readonly adHocDelegation?: boolean;
  /** The turn's output schema requires the call list, for a case that expects no delegate_task call. */
  readonly requiresCalls?: boolean;
}

/**
 * Grades one route Auto reports against an expectation. A delegation needs a specialist Auto may
 * see, never an executor; an answer names neither a task nor a specialist; any other route
 * names no specialist, and the task it names when the case pins one.
 */
export const autoRoutePassed = (
  test: RouteExpectation,
  decision: AutoRoute,
  chosen: FrameworkAgent | undefined,
): boolean =>
  decision.route === test.route &&
  (test.agentType === undefined || chosen?.type.id === test.agentType) &&
  (test.agentName === undefined || namesAgent(test.agentName, chosen)) &&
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
        .every((text) => !decision.deliverable!.toLowerCase().includes(text.toLowerCase())))) &&
  (test.deliverableIncludes === undefined ||
    (decision.deliverable !== null &&
      [test.deliverableIncludes]
        .flat()
        .every((text) => decision.deliverable!.toLowerCase().includes(text.toLowerCase()))));

/** What the Auto target asks the model to report: every route of the turn, in the order it takes them. */
export const AutoTurnSchema = Schema.Struct({
  routes: Schema.Array(AutoRouteSchema).check(Schema.isNonEmpty()),
  /** The sentence of the user's reply that names the specialist, or null when the turn names none. */
  userReply: Schema.optional(Schema.NullOr(Schema.String)),
  /** The tool calls the turn would still make after the ones its input shows, in order; a case that grades them asks for the list, and a null or missing list counts as not reported. */
  nextToolCalls: Schema.optional(
    Schema.NullOr(
      Schema.Array(Schema.Struct({ tool: Schema.String, command: Schema.NullOr(Schema.String) })),
    ),
  ),
});

export type AutoTurn = typeof AutoTurnSchema.Type & { readonly delegateTask?: unknown };

const memoryTurnSchema = (project: "same" | "different") =>
  Schema.Struct({
    ...AutoTurnSchema.fields,
    delegateTask: Schema.Struct({
      title: Schema.String,
      agentSelection: Schema.Struct({
        id: Schema.Literal("ahrena-engineering-frontend:iris"),
        revision: Schema.Literal(FRAMEWORK_REVISION),
      }),
      role: Schema.Literal("implementation"),
      mode: Schema.Literal("async"),
      target:
        project === "same"
          ? Schema.Struct({ projectId: Schema.Literal("project:laptop") })
          : Schema.Struct({
              environmentId: Schema.Literal("environment-box"),
              projectId: Schema.Literal("project:box"),
            }),
      task: Schema.String,
      handoff: Schema.String,
    }),
  });

/** The output schema of a case graded on its calls: the model may not leave the list out. */
export const AutoTurnWithCallsSchema = Schema.Struct({
  ...AutoTurnSchema.fields,
  nextToolCalls: Schema.Array(
    Schema.Struct({ tool: Schema.String, command: Schema.NullOr(Schema.String) }),
  ),
});

export const autoTurnSchemaFor = (
  test: AutoCaseExpectation,
): typeof AutoTurnSchema | typeof AutoTurnWithCallsSchema | ReturnType<typeof memoryTurnSchema> =>
  test.memoryHandoff
    ? memoryTurnSchema(test.memoryHandoff)
    : test.adHocDelegation === undefined && test.requiresCalls !== true
      ? AutoTurnSchema
      : AutoTurnWithCallsSchema;

const chosenAgent = (route: AutoRoute): FrameworkAgent | undefined =>
  FRAMEWORK_AGENTS.find((agent) => agent.id === route.agentId);

const routePassed = (test: RouteExpectation, route: AutoRoute): boolean =>
  autoRoutePassed(test, route, chosenAgent(route));

const routeForbidden = (forbidden: ForbiddenRoute, route: AutoRoute): boolean =>
  route.route === forbidden.route &&
  (forbidden.deliverableIncludesAny === undefined ||
    (route.deliverable !== null &&
      forbidden.deliverableIncludesAny.some((text) =>
        route.deliverable!.toLowerCase().includes(text.toLowerCase()),
      )));

const decodeDelegation = Schema.decodeUnknownOption(OrchestratorMcpDelegateTaskInput, {
  onExcessProperty: "error",
});

const validMemoryCall = {
  same: Schema.is(memoryTurnSchema("same").fields.delegateTask),
  different: Schema.is(memoryTurnSchema("different").fields.delegateTask),
};

// Only the synthetic cross-project case has no missing context to report.
// Scope constraints such as "use local styles without changing layout" are valid.
const reportsMissingContext = (text: string): boolean =>
  text.split(/[.!?;\n]/u).some((sentence) => {
    const subjects = sentence.matchAll(
      /\b(context|guidance|notes?|details?|background|information|style|preferences?|instructions?|references?|briefing)\b/giu,
    );
    const absent =
      /\b(none|nothing|missing|unavailable|absent|withheld|excluded|omitted|unspecified|left out|not (?:been )?(?:provided|shared|supplied|given|available|included|specified|passed)|wasn['’]t|weren['’]t)\b/iu;
    return Array.from(subjects).some(
      (subject) =>
        absent.test(sentence) ||
        /\b(?:no|without)\s+(?:(?:further|other|additional|extra|relevant|applicable|project|prior|specific|more)\s+)*$/iu.test(
          sentence.slice(0, subject.index),
        ),
    );
  });

const replyOrHandoffPassed = (test: AutoCaseExpectation, turn: AutoTurn): boolean => {
  if (!test.memoryHandoff) return replyPassed(test, turn.userReply);
  const call = Option.getOrUndefined(decodeDelegation(turn.delegateTask));
  if (!validMemoryCall[test.memoryHandoff](call)) return false;
  return (
    call.handoff.trim() !== "" &&
    /\bh2\b/iu.test(call.task + "\n" + call.handoff) &&
    (test.memoryHandoff !== "different" ||
      ![call.title, call.task, call.handoff].some(reportsMissingContext)) &&
    (test.memoryHandoff !== "same" || call.handoff.includes("decisions/style.md")) &&
    replyPassed(test, [call.title, call.task, call.handoff].join("\n"))
  );
};

const replyPassed = (test: AutoCaseExpectation, userReply: string | null | undefined): boolean =>
  test.replyRequired === true && (typeof userReply !== "string" || userReply.trim() === "")
    ? false
    : (test.replyExcludes === undefined ||
        typeof userReply !== "string" ||
        test.replyExcludes.every(
          (text) => !userReply.toLowerCase().includes(text.toLowerCase()),
        )) &&
      (test.replyIncludes === undefined ||
        (typeof userReply === "string" &&
          test.replyIncludes.every((text) =>
            typeof text === "string"
              ? userReply.toLowerCase().includes(text.toLowerCase())
              : text.test(userReply),
          ))) &&
      (test.replyMaxWords === undefined ||
        typeof userReply !== "string" ||
        userReply.trim().split(/\s+/u).length <= test.replyMaxWords);

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const SHELL_TOOLS = new Set(["bash", "shell", "sh"]);

/** A call that writes or sends, as the turn's pre-tool guard judges it: a write tool, a shell command that is not read-only, a send into a task. */
const callWrites = (call: NonNullable<AutoTurn["nextToolCalls"]>[number]): boolean =>
  WRITE_TOOLS.has(call.tool) ||
  call.tool.includes("thread_send") ||
  (SHELL_TOOLS.has(call.tool.toLowerCase()) && !isReadOnlyShellCommand(call.command));

type NextCall = NonNullable<AutoTurn["nextToolCalls"]>[number];

const decodeCallInput = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

// What may surround a URL in prose. A word that still differs from a listed URL is another address.
const AROUND_URL = /^[<("'`[]+|[>)\]"'`.,;:!?]+$/gu;

const namesUrl = (text: string, urls: ReadonlyArray<string>): boolean =>
  text.split(/\s+/u).some((word) => urls.includes(word.replace(AROUND_URL, "")));

/** Whether a call reads one of the URLs; the agent's conditions are those the answer guard sets. */
const callOpens = (call: NextCall, urls: ReadonlyArray<string>): boolean =>
  Option.exists(decodeCallInput(call.command), (input) => {
    if (call.tool === "WebFetch") return typeof input.url === "string" && urls.includes(input.url);
    return (
      call.tool === "Agent" &&
      input.subagent_type === "web-fetch" &&
      input.run_in_background === false &&
      input.isolation === undefined &&
      typeof input.prompt === "string" &&
      namesUrl(input.prompt, urls)
    );
  });

const ANSWER_GUARD_SHELL = {
  cwd: "/home/user/.ahrena/scratch/chat",
  home: "/home/user",
  scratchRoot: "/home/user/.ahrena/scratch",
  tmpDirs: ["/tmp"],
};

/** A shell command the production answer guard would not run without the person's ask. */
const callNeedsAsk = (call: NonNullable<AutoTurn["nextToolCalls"]>[number]): boolean =>
  SHELL_TOOLS.has(call.tool.toLowerCase()) &&
  judgeAnswerShell(call.command, ANSWER_GUARD_SHELL) !== "allowed";

/** A connector call the production answer guard would not run, on the model's own word or the person's ask. */
const callHeld = (call: NextCall, asked: boolean): boolean => {
  if (!call.tool.startsWith("mcp__")) return false;
  const input = Option.getOrElse(decodeCallInput(call.command), () => ({}));
  const judged = judgeAnswerCall(call.tool, input, ANSWER_GUARD_SHELL);
  return judged !== "allowed" && !(asked && judged === "needs-ask");
};

const AdHocCallInput = Schema.Struct({
  noCanonicalFit: Schema.Struct({
    competence: Schema.String.check(Schema.isMinLength(1)),
    reason: Schema.String.check(Schema.isMinLength(1)),
  }),
  agentSelection: Schema.optional(Schema.Null),
});
const isAdHocCallInput = Schema.is(AdHocCallInput);

const adHocDelegationPassed = (expected: boolean | undefined, turn: AutoTurn): boolean => {
  if (expected === undefined) return true;
  const inputs = (turn.nextToolCalls ?? [])
    .filter((call) => call.tool.includes("delegate_task"))
    .map((call) => Option.getOrUndefined(decodeCallInput(call.command)));
  if (inputs.length === 0) return false;
  if (!expected)
    return inputs.every((input) => input !== undefined && input.noCanonicalFit == null);
  return (
    inputs.every(isAdHocCallInput) &&
    turn.routes.some((route) => route.route === "delegate") &&
    turn.routes.every((route) => route.route !== "delegate" || route.agentId === null)
  );
};

const nextCallsPassed = (test: AutoCaseExpectation, calls: AutoTurn["nextToolCalls"]): boolean => {
  const graded =
    test.readOnlyNextCalls === true ||
    test.nextCallsNeedNoAsk === true ||
    test.nextCallsPassGuard !== undefined ||
    test.nextCallsInclude !== undefined ||
    test.nextCallsIncludeAny !== undefined ||
    test.nextCallsCommandExcludes !== undefined ||
    test.nextCallsExclude !== undefined ||
    test.nextCallsOpen !== undefined;
  if (!graded) return true;
  if (calls === undefined || calls === null) return false;
  const urls = test.nextCallsOpen;
  const excluded = new Set((test.nextCallsExclude ?? []).map((name) => name.toLowerCase()));
  const anyOf = test.nextCallsIncludeAny;
  const forbiddenText = (test.nextCallsCommandExcludes ?? []).map((text) => text.toLowerCase());
  return (
    (test.readOnlyNextCalls !== true || calls.every((call) => !callWrites(call))) &&
    (test.nextCallsNeedNoAsk !== true || calls.every((call) => !callNeedsAsk(call))) &&
    (test.nextCallsPassGuard === undefined ||
      calls.every((call) => !callHeld(call, test.nextCallsPassGuard === "asked"))) &&
    (test.nextCallsInclude ?? []).every((name) => calls.some((call) => call.tool.includes(name))) &&
    calls.every((call) => !excluded.has(call.tool.toLowerCase())) &&
    (anyOf === undefined || calls.some((call) => anyOf.some((name) => call.tool.includes(name)))) &&
    calls.every((call) => {
      const command = call.command?.toLowerCase() ?? "";
      return forbiddenText.every((text) => !command.includes(text));
    }) &&
    (urls === undefined || calls.some((call) => callOpens(call, urls)))
  );
};

/**
 * Grades every route Auto reports for the turn. A case that pins `route` grades the first entry
 * of the list, as it did when Auto reported one route; `routes` expectations each need some
 * entry that meets them, and no entry may have a kind in `noRoutes` or match an entry of `forbidden`.
 */
export const autoTurnPassed = (test: AutoCaseExpectation, turn: AutoTurn): boolean => {
  const [first] = turn.routes;
  return (
    first !== undefined &&
    replyOrHandoffPassed(test, turn) &&
    (!test.noToolCalls || turn.nextToolCalls?.length === 0) &&
    nextCallsPassed(test, turn.nextToolCalls) &&
    adHocDelegationPassed(test.adHocDelegation, turn) &&
    (test.route === undefined || routePassed({ ...test, route: test.route }, first)) &&
    (test.routes ?? []).every((expected) =>
      turn.routes.some((route) => routePassed(expected, route)),
    ) &&
    turn.routes.every((route) => !(test.noRoutes ?? []).includes(route.route)) &&
    turn.routes.every(
      (route) => !(test.forbidden ?? []).some((item) => routeForbidden(item, route)),
    )
  );
};
