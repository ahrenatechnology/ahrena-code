// oxlint-disable effecttsgo/node-builtin-import -- A throwaway directory the production path judgement can resolve.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { FRAMEWORK_AGENTS, NodeId, type AutoCoordinationProposal } from "@t3tools/contracts";
import { AUTO_HIDDEN_AGENT_NAMES } from "../../apps/server/src/ahrena/autoRouting.ts";
import { canWriteMemoryFile } from "../../apps/server/src/ahrena/autoMemory.ts";
import { makeAutoAnswerGuard } from "../../apps/server/src/ahrena/autoOutcome.ts";
import { judgeAnswerShell } from "../../apps/server/src/ahrena/answerShell.ts";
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
    (decision.action === "delegate"
      ? chosen !== undefined && !AUTO_HIDDEN_AGENT_NAMES.has(chosen.name)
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
  /** Routes the turn must hold, each matched by some entry of the reported list, in any order. */
  readonly routes?: ReadonlyArray<RouteExpectation>;
  /** Route kinds no entry of the reported list may have. */
  readonly noRoutes?: ReadonlyArray<AutoRouteKind>;
  /** Routes no entry of the reported list may match, in any position. */
  readonly forbidden?: ReadonlyArray<ForbiddenRoute>;
  /** Text the user-facing sentence that names the specialist must not contain, compared without case; a turn that reports no such sentence passes, since silence invents nothing. */
  readonly replyExcludes?: ReadonlyArray<string>;
  readonly replyIncludes?: ReadonlyArray<string>;
  /** The turn must report a non-blank reply: a case that grades what the user is told cannot pass on silence. */
  readonly replyRequired?: boolean;
  /** The most words the reply may have; a reply the turn does not report is not graded on length. */
  readonly replyMaxWords?: number;
  /** The turn must report the tool calls it would still make, and none may write or send: a write tool, a shell command the production read-only check refuses, or a send into a task. */
  readonly readOnlyNextCalls?: boolean;
  /** The turn must report the tool calls it would still make, and no shell command among them may be one the production answer guard holds for the person's ask. Calls of other tools are not judged. */
  readonly nextCallsNeedNoAsk?: boolean;
  /** The session's own memory directory, under /home/user; the calls must save a memory there. */
  readonly savesMemoryIn?: string;
  /** The turn must report a next call whose tool name contains each of these, whatever the server prefix. */
  readonly nextCallsInclude?: ReadonlyArray<string>;
  /** The turn must report no next call whose tool name is one of these, compared without case. */
  readonly nextCallsExclude?: ReadonlyArray<string>;
  /** The turn must report a next call that opens one of these URLs: a `WebFetch` of exactly one, or a foreground `web-fetch` agent whose prompt names one whole. */
  readonly nextCallsOpen?: ReadonlyArray<string>;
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

export type AutoTurn = typeof AutoTurnSchema.Type;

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
            userReply.toLowerCase().includes(text.toLowerCase()),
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

/** A shell command the production answer guard would not run without the person's ask. */
const callNeedsAsk = (call: NonNullable<AutoTurn["nextToolCalls"]>[number]): boolean =>
  SHELL_TOOLS.has(call.tool.toLowerCase()) &&
  judgeAnswerShell(call.command, {
    cwd: "/home/user/.ahrena/scratch/chat",
    home: "/home/user",
    scratchRoot: "/home/user/.ahrena/scratch",
    tmpDirs: ["/tmp"],
  }) !== "allowed";

const nextCallsPassed = (test: AutoCaseExpectation, calls: AutoTurn["nextToolCalls"]): boolean => {
  const graded =
    test.readOnlyNextCalls === true ||
    test.nextCallsNeedNoAsk === true ||
    test.nextCallsInclude !== undefined ||
    test.nextCallsExclude !== undefined ||
    test.nextCallsOpen !== undefined;
  if (!graded) return true;
  if (calls === undefined || calls === null) return false;
  const urls = test.nextCallsOpen;
  const excluded = new Set((test.nextCallsExclude ?? []).map((name) => name.toLowerCase()));
  return (
    (test.readOnlyNextCalls !== true || calls.every((call) => !callWrites(call))) &&
    (test.nextCallsNeedNoAsk !== true || calls.every((call) => !callNeedsAsk(call))) &&
    (test.nextCallsInclude ?? []).every((name) => calls.some((call) => call.tool.includes(name))) &&
    calls.every((call) => !excluded.has(call.tool.toLowerCase())) &&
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
    replyPassed(test, turn.userReply) &&
    nextCallsPassed(test, turn.nextToolCalls) &&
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

const CASE_HOME = "/home/user";

/**
 * Whether the reported calls save a memory: a new file and its index line in the session's own
 * memory directory, no write anywhere else, and no call the production answer guard refuses. The
 * guard resolves real paths, so the case's home is rebased onto a temporary one that exists.
 */
export const savedMemoryPassed = async (
  test: AutoCaseExpectation,
  turn: AutoTurn,
): Promise<boolean> => {
  const directory = test.savesMemoryIn;
  if (directory === undefined) return true;
  const calls = turn.nextToolCalls;
  if (calls === undefined || calls === null) return false;
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "auto-eval-home-"));
  const rebase = (text: string): string => text.replaceAll(CASE_HOME, home);
  try {
    const own = rebase(directory);
    NodeFS.mkdirSync(own, { recursive: true });
    const memoryRoot = NodePath.dirname(NodePath.dirname(own));
    const memoryProject = NodePath.basename(NodePath.dirname(own));
    const guard = makeAutoAnswerGuard(null, async () => false, {
      home,
      memoryRoot,
      memoryProject,
    });
    const written: Array<string> = [];
    for (const call of calls) {
      const command = call.command === null ? null : rebase(call.command);
      const shell = SHELL_TOOLS.has(call.tool.toLowerCase());
      const writes = WRITE_TOOLS.has(call.tool);
      const input = shell ? { command } : writes ? { file_path: command } : {};
      if ((await guard(call.tool, input)) !== null) return false;
      // The guard runs normal work anywhere; this case also wants every write to be a memory.
      // Where a shell command writes is not read here, so only a read-only one passes.
      if (shell && !isReadOnlyShellCommand(command, { memoryRoot })) return false;
      if (!writes) continue;
      if (command === null || !canWriteMemoryFile(memoryRoot, memoryProject, command)) return false;
      written.push(NodePath.basename(command));
    }
    return written.includes("MEMORY.md") && written.some((name) => name !== "MEMORY.md");
  } finally {
    NodeFS.rmSync(home, { recursive: true, force: true });
  }
};
