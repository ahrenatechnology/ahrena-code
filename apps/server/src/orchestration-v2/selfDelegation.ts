/**
 * The one rule every path that starts a child thread asks: an agent never starts another of its
 * own role, unless the operator's own message ordered it or a round-mode Athena starts the
 * session of one issue.
 */
import {
  AHRENA_AUTO_ID,
  FRAMEWORK_AGENTS,
  isRoundModeThread,
  type MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Subagent,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { WRITTEN_FOR_THE_PERSON } from "../ahrena/personTexts.ts";
import { latestActiveRun } from "./activeRun.ts";
import { HANDOFF_HEADING } from "./delegatedTaskText.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
} from "./ProjectionStore.ts";

type Selection = { readonly id: string } | null | undefined;

interface Caller {
  readonly agentSelection?: Selection;
  readonly roleMode?: "round" | undefined;
}

/** The fields of a message that say who wrote it and what it asked. */
export interface TurnMessage {
  readonly id: MessageId;
  readonly createdBy: string;
  readonly creationSource: string;
  readonly text: string;
  readonly senderThreadId?: unknown;
  readonly linkedSender?: unknown;
  readonly scheduledTaskId?: unknown;
  readonly notification?: unknown;
  readonly delegatedCompletion?: unknown;
  readonly workflowScript?: boolean | undefined;
  readonly context?: { readonly guest?: unknown } | undefined;
}

interface OpenedThread {
  readonly agentSelection?: Selection;
  readonly lineage: { readonly parentThreadId: ThreadId | null };
}

/** The thread reads `rolesOfThread` walks with. */
export interface OpenerReads<E, F, R, S> {
  readonly findThread: (threadId: ThreadId) => Effect.Effect<OpenedThread | null | undefined, E, R>;
  readonly getThreadRecords: <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, F, S>;
}

export interface RoundChild {
  readonly agentSelection: Selection;
  readonly task: string;
  /** Still holds its issue: not failed, cancelled, settled or gone. */
  readonly held: boolean;
}

export type SelfDelegationDecision =
  | { readonly allowed: true; readonly authorizedByMessageId?: MessageId }
  | { readonly allowed: false; readonly reason: string };

export const selfDelegationRefusal = (role: string): string =>
  `self-delegation: ${role} never starts another ${role}; do the work in this thread`;

/** A selection's short role id; none for no role and for Ahrena Auto. */
export function ahrenaRole(selection: Selection): string | undefined {
  return selection == null || selection.id === AHRENA_AUTO_ID
    ? undefined
    : selection.id.slice(selection.id.lastIndexOf(":") + 1);
}

/**
 * The roles a thread acts under: its own, else those of the threads whose agents opened it or
 * sent into its active run, as far up as each is found. A role-less thread is still their doing.
 */
export const rolesOfThread = Effect.fn("selfDelegation.rolesOfThread")(function* <E, F, R, S>(
  threadId: ThreadId,
  reads: OpenerReads<E, F, R, S>,
) {
  const roles = new Set<string>();
  const seen = new Set<ThreadId>();
  const pending: Array<ThreadId> = [threadId];
  for (const current of pending) {
    if (seen.has(current)) continue;
    seen.add(current);
    const thread: OpenedThread | null | undefined = yield* reads.findThread(current);
    if (thread == null) continue;
    const role = ahrenaRole(thread.agentSelection);
    if (role !== undefined) {
      roles.add(role);
      continue;
    }
    const { runs }: ProjectionRecords<"runs"> = yield* reads.getThreadRecords(current, ["runs"]);
    const [opening] = runs.toSorted((left, right) => left.ordinal - right.ordinal);
    let opener: ThreadId | null | undefined = thread.lineage.parentThreadId;
    if (opening !== undefined) {
      const { messages }: ProjectionRecords<"messages"> = yield* reads.getThreadRecords(
        current,
        ["messages"],
        { messageIds: [opening.userMessageId] },
      );
      opener = messages[0]?.senderThreadId ?? opener;
    }
    if (opener != null) pending.push(opener);
    const active = latestActiveRun({ runs });
    if (active === undefined) continue;
    // By run, not by the run's own message: a send can also steer into a run under way.
    const { messages }: ProjectionRecords<"messages"> = yield* reads.getThreadRecords(
      current,
      ["messages"],
      { messageRunIds: [active.id] },
    );
    for (const { senderThreadId } of messages)
      if (senderThreadId !== undefined) pending.push(senderThreadId);
  }
  return roles as ReadonlySet<string>;
});

// Any `server:` message is composed, beside the ones `WRITTEN_FOR_THE_PERSON` names.
const SERVER_MESSAGE_ID = /^server:/u;

function isOperatorMessage(message: TurnMessage): boolean {
  return (
    message.createdBy === "user" &&
    (message.creationSource === "web" || message.creationSource === "mobile") &&
    message.senderThreadId === undefined &&
    message.linkedSender === undefined &&
    message.scheduledTaskId === undefined &&
    message.notification === undefined &&
    message.delegatedCompletion === undefined &&
    message.workflowScript !== true &&
    // A guest's line the owner sent is stored as the owner's, and holds a guest's words.
    message.context?.guest === undefined &&
    !SERVER_MESSAGE_ID.test(message.id) &&
    !WRITTEN_FOR_THE_PERSON.test(message.id)
  );
}

// An order is an imperative: a launch verb opening its sentence or clause, after at most a few
// polite words. A new-agent word counts only between that verb and the role.
// An order is a closed grammar: what does not match it is refused.
const LIST_MARKER = "(?:(?:[-*]|\\d+\\.)\\s+)?";
const FILLERS =
  "(?:(?:please|now|then|also|and|ok|okay|por favor|agora|então|depois|também|e)(?:,\\s*|\\s+))*";
const CLAUSE_OPENING = `(?:^\\s*${LIST_MARKER}|[.;,]\\s*|(?<=\\s)(?:then|e|depois)\\s+)${FILLERS}`;
const VERB =
  "(?:start|open|spawn|launch|create|inicie|abra|crie|dispare|chame|(?:delegate|delegue)(?:\\s+(?:this|it|isso))?\\s+(?:to|para|pra))";
// A bare "a" or "o" may mean the agent already there, so neither marks a new one.
const NEW_AGENT =
  "(?:a\\s+(?:new|second|fresh)|an|another(?:\\s+(?:new|fresh))?|one\\s+more|(?:mais\\s+)?uma?(?:\\s+(?:nov[ao]|outr[ao]))?|outr[ao]|nov[ao])";
// Anything else after the role (a noun, a number, a relative clause) names something that exists.
const ROLE_END =
  "(?=\\s*$|[.,;:!]+(?:\\s|$)|\\s+(?:for|to|para|pra|on|sobre|com)(?![\\p{L}\\p{N}_-]))";
const NEGATION =
  /(?<!\p{L})(?:never|not|no|without|cannot|dont|n[aã]o|nunca|sem|nem)(?!\p{L})|\p{L}n['’]t(?!\p{L})/iu;
const FENCED_BLOCK = /```[\s\S]*?(?:```|$)/gu;

/** Whether the text asks for a new agent of `role`. Naming the role alone asks for nothing. */
function ordersRole(text: string, role: string): boolean {
  const aliases = [
    role,
    ...FRAMEWORK_AGENTS.filter((agent) => agent.name === role).map((agent) => agent.role),
  ].join("|");
  const target = `\\s+${NEW_AGENT}\\s+(?:ahrena-[a-z-]+:)?(?:${aliases})${ROLE_END}`;
  const order = new RegExp(`${CLAUSE_OPENING}${VERB}${target}`, "iu");
  // "abre" also reads "it opens", so it orders only where a sentence starts.
  const openingOrder = new RegExp(
    `^\\s*${LIST_MARKER}(?:(?:${aliases}),\\s*)?${FILLERS}abre${target}`,
    "iu",
  );
  // Quoted text is not an order. Each sentence is read on its own, so a negation stays with it.
  return text
    .replace(FENCED_BLOCK, "\n")
    .split(/\r?\n/u)
    .filter((line) => !line.trimStart().startsWith(">"))
    .flatMap((line) => line.split(/(?<=[.!?;])\s+/u))
    .some(
      (sentence) =>
        !sentence.includes("?") &&
        !NEGATION.test(sentence) &&
        (order.test(sentence) || openingOrder.test(sentence)),
    );
}

const ISSUE_MODE = /\bmode\s*:\s*[`"']?issue\b/iu;
const ISSUE_URL = /https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)/giu;
const ISSUE_REF = /(?<![\w&/.-])([\w.-]+\/[\w.-]+)?#(\d+)\b/gu;
const PULL_REQUEST_PREFIX = /\b(?:PR|pull request)\s*$/iu;

interface IssueRef {
  readonly repository: string | undefined;
  readonly number: string;
}

const sameIssue = (left: IssueRef, right: IssueRef) =>
  left.number === right.number &&
  (left.repository === undefined ||
    right.repository === undefined ||
    left.repository === right.repository);

/** The distinct issues a task names; a bare `#N` is the same issue as its qualified spelling. */
function namedIssues(task: string): ReadonlyArray<IssueRef> {
  const refs: Array<IssueRef> = [];
  for (const [, repository, kind, number] of task.matchAll(ISSUE_URL)) {
    if (kind === "issues") refs.push({ repository: repository!.toLowerCase(), number: number! });
  }
  const rest = task.replace(ISSUE_URL, " ");
  for (const match of rest.matchAll(ISSUE_REF)) {
    if (PULL_REQUEST_PREFIX.test(rest.slice(0, match.index))) continue;
    refs.push({ repository: match[1]?.toLowerCase(), number: match[2]! });
  }
  const qualified = refs.filter((ref) => ref.repository !== undefined);
  const bare = refs.filter(
    (ref) => ref.repository === undefined && !qualified.some((other) => sameIssue(ref, other)),
  );
  return [...qualified, ...bare].filter(
    (ref, index, all) =>
      all.findIndex(
        (other) => other.number === ref.number && other.repository === ref.repository,
      ) === index,
  );
}

function startsIssueSession(
  role: string,
  task: string,
  children: ReadonlyArray<RoundChild>,
): boolean {
  if (role !== "athena" || !ISSUE_MODE.test(task)) return false;
  const [issue, ...others] = namedIssues(task);
  if (issue === undefined || others.length > 0) return false;
  return !children.some(
    (child) =>
      child.held &&
      ahrenaRole(child.agentSelection) === "athena" &&
      ISSUE_MODE.test(child.task) &&
      namedIssues(child.task).some((other) => sameIssue(issue, other)),
  );
}

export function checkSelfDelegation(input: {
  readonly caller: Caller;
  /** The selection the child would run as. */
  readonly target: Selection;
  readonly task: string;
  /** The message that started the caller's current turn. */
  readonly turnMessage?: TurnMessage | undefined;
  /** The caller's children, on a path that records them; without it no round exception applies. */
  readonly roundChildren?: ReadonlyArray<RoundChild> | undefined;
  /** The role of `rolesOfThread` asked for, for a caller with no role of its own. */
  readonly inheritedRole?: string | undefined;
}): SelfDelegationDecision {
  const role = ahrenaRole(input.caller.agentSelection) ?? input.inheritedRole;
  if (role === undefined || role !== ahrenaRole(input.target)) return { allowed: true };
  const message = input.turnMessage;
  if (message !== undefined && isOperatorMessage(message) && ordersRole(message.text, role))
    return { allowed: true, authorizedByMessageId: message.id };
  if (
    isRoundModeThread(input.caller) &&
    input.roundChildren !== undefined &&
    startsIssueSession(role, input.task, input.roundChildren)
  )
    return { allowed: true };
  return { allowed: false, reason: selfDelegationRefusal(role) };
}

/** `checkSelfDelegation`, reading the turn's message and the children only for a same-role call. */
export const guardSelfDelegation = Effect.fn("selfDelegation.guard")(function* <
  E = never,
  R = never,
>(input: {
  readonly caller: Caller;
  readonly target: Selection;
  readonly task: string;
  readonly turnMessage: Effect.Effect<TurnMessage | undefined, E, R>;
  /** Read only for a caller with no role of its own. */
  readonly inheritedRoles: Effect.Effect<ReadonlySet<string>, E, R>;
  readonly roundChildren?: Effect.Effect<ReadonlyArray<RoundChild>, E, R> | undefined;
}) {
  const target = ahrenaRole(input.target);
  const own = ahrenaRole(input.caller.agentSelection);
  const inherited =
    own === undefined && target !== undefined && (yield* input.inheritedRoles).has(target)
      ? target
      : undefined;
  const role = own ?? inherited;
  if (role === undefined || role !== target)
    return { allowed: true } satisfies SelfDelegationDecision;
  return checkSelfDelegation({
    inheritedRole: inherited,
    caller: input.caller,
    target: input.target,
    task: input.task,
    turnMessage: yield* input.turnMessage,
    roundChildren:
      isRoundModeThread(input.caller) && input.roundChildren !== undefined
        ? yield* input.roundChildren
        : undefined,
  });
});

const RELEASED_STATUSES: ReadonlyArray<OrchestrationV2Subagent["status"]> = [
  "failed",
  "cancelled",
  "interrupted",
];

/** The caller's children, app-owned and native, as the round exception reads them. */
export const roundChildren = Effect.fn("selfDelegation.roundChildren")(function* <E, R>(input: {
  readonly tasks: ReadonlyArray<OrchestrationV2Subagent>;
  readonly findThread: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2AppThread | null | undefined, E, R>;
}) {
  return yield* Effect.forEach(
    input.tasks,
    Effect.fnUntraced(function* (task) {
      // A linked environment's thread cannot be read here, so only its task's status releases it.
      const child =
        task.childThreadId === null ? null : yield* input.findThread(task.childThreadId);
      const gone =
        task.childThreadId !== null &&
        (child == null ||
          child.deletedAt !== null ||
          child.archivedAt !== null ||
          child.settledAt !== null ||
          child.settledOverride === "settled");
      return {
        // A native child's thread may be unprojected; its task records the role it was given.
        agentSelection: child?.agentSelection ?? task.agentSelection,
        // Its handoff may name other issues; only the task says which one it holds.
        task: task.prompt.split(HANDOFF_HEADING)[0]!,
        held: !gone && !RELEASED_STATUSES.includes(task.status),
      } satisfies RoundChild;
    }),
  );
});

/** Cheap test a caller makes before reading what `opensRoundMode` needs. */
export const ROUND_COMMAND = /^\s*\/(?:ahrena-engineering-delivery:)?round-tl(?=\s|$)/u;

/**
 * Whether this message makes its thread a round coordinator: the operator's `/round-tl` on an
 * Athena thread, or the `/round-tl` another role opened the thread with.
 */
export function opensRoundMode(input: {
  readonly thread: { readonly agentSelection?: Selection };
  readonly message: TurnMessage;
  readonly isOpening: boolean;
  /** The role of the thread whose agent sent the message, when one did. */
  readonly openerRole: string | undefined;
}): boolean {
  const { message } = input;
  if (ahrenaRole(input.thread.agentSelection) !== "athena") return false;
  if (!ROUND_COMMAND.test(message.text) || ISSUE_MODE.test(message.text)) return false;
  if (isOperatorMessage(message)) return true;
  return (
    input.isOpening &&
    message.createdBy === "agent" &&
    message.creationSource === "mcp" &&
    // Athena's own children are issue sessions, never another round.
    input.openerRole !== "athena"
  );
}
