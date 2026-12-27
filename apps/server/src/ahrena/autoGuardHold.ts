// A direct-answer refusal the person may lift: what is held, how the card describes it, which call
// an approval matches and what each answer does.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- A synchronous digest inside a tool-call hook.
import * as NodeCrypto from "node:crypto";

import {
  type AutoApprovedCall,
  type AutoGuardHold,
  type AutoGuardHoldAnswer,
  canonicalizeJson,
  type NodeId,
  type OrchestrationV2Run,
  type OrchestrationV2UserInputQuestion,
  type ProviderUserInputAnswers,
} from "@t3tools/contracts";

import { CREDENTIAL_URL, JWT, TOKEN_PREFIX } from "../sensitiveText.ts";

export interface HeldCall {
  readonly toolName: string;
  readonly toolInput: unknown;
}

// The approval is all that tells the approved call from another, so the digest resists collisions.
export const autoCallFingerprint = ({ toolName, toolInput }: HeldCall): string =>
  NodeCrypto.createHash("sha256")
    .update(canonicalizeJson([toolName, toolInput ?? null]))
    .digest("hex");

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? "");

/** What the words say of a call, and every field they do not; undefined when the words do not fit. */
type Described = readonly [words: string, unsaid: Fields] | undefined;

type Describe = (fields: Fields) => Described;

// The approval covers the whole input, so no field may be left off the card.
function withOptions(words: string, unsaid: Fields): string {
  const options = canonicalizeJson(unsaid);
  return options === "{}" ? words : `${words}\nOptions: ${options}`;
}

function replacement({ old_string, new_string, replace_all, ...rest }: Fields) {
  const every = replace_all === true ? " every occurrence of" : "";
  const unsaid = typeof replace_all === "boolean" ? rest : { ...rest, replace_all };
  return [`replace${every}:\n${text(old_string)}\nwith:\n${text(new_string)}`, unsaid] as const;
}

const command: Describe = ({ command: line, ...rest }) =>
  line === undefined ? undefined : [`Run the command:\n${text(line)}`, rest];

const agent: Describe = ({ subagent_type: type, prompt, ...rest }) => [
  `Start ${type === undefined ? "an" : `the ${text(type)}`} agent with this prompt:\n${text(prompt)}`,
  rest,
];

const multiEdit: Describe = ({ file_path, edits, ...rest }) => {
  const file = `Edit the file ${text(file_path)}`;
  if (!Array.isArray(edits) || !edits.every(isFields)) return [file, { ...rest, edits }];
  const each = edits.map((edit) => withOptions(...replacement(edit)));
  return [`${file}, ${each.join("\n")}`, rest];
};

const notebookEdit: Describe = (fields) => {
  const { notebook_path, new_source, cell_id, edit_mode, ...rest } = fields;
  const notebook = `the notebook ${text(notebook_path)}`;
  const cell = cell_id === undefined ? undefined : `cell ${text(cell_id)}`;
  if (edit_mode === "delete") {
    const unsaid = new_source === "" ? rest : { ...rest, new_source };
    return [`Delete ${cell ?? "a cell"} of ${notebook}`, unsaid];
  }
  if (edit_mode === "insert") {
    const { cell_type, ...others } = rest;
    const named = cell_type === "code" || cell_type === "markdown";
    const what = named ? `a ${cell_type} cell` : "a cell";
    const where = cell === undefined ? "at the start of" : `after ${cell} in`;
    const unsaid = named ? others : rest;
    return [`Insert ${what} ${where} ${notebook}:\n${text(new_source)}`, unsaid];
  }
  const target = cell === undefined ? notebook : `${cell} of ${notebook}`;
  const unsaid = edit_mode === "replace" ? rest : { ...rest, edit_mode };
  return [`Edit ${target}:\n${text(new_source)}`, unsaid];
};

const DESCRIPTIONS: Readonly<Record<string, Describe>> = {
  Bash: command,
  Monitor: command,
  Write: ({ file_path, content, ...rest }) => [
    `Write the file ${text(file_path)}:\n${text(content)}`,
    rest,
  ],
  Edit: ({ file_path, ...edit }) => {
    const [words, unsaid] = replacement(edit);
    return [`Edit the file ${text(file_path)}, ${words}`, unsaid];
  },
  MultiEdit: multiEdit,
  NotebookEdit: notebookEdit,
  Agent: agent,
  Task: agent,
};

const threadSend: Describe = ({ threadId, message, ...rest }) => [
  `Send to the thread ${text(threadId)}:\n${text(message)}`,
  rest,
];

function describerOf(toolName: string): Describe | undefined {
  if (Object.hasOwn(DESCRIPTIONS, toolName)) return DESCRIPTIONS[toolName];
  return toolName.endsWith("ahrena_thread_send") ? threadSend : undefined;
}

function describeCall({ toolName, toolInput }: HeldCall): string {
  const described = isFields(toolInput) ? describerOf(toolName)?.(toolInput) : undefined;
  return described === undefined
    ? `Call ${toolName} with:\n${text(toolInput)}`
    : withOptions(...described);
}

const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY/u;
// An opaque token has no prefix of its own; a digit keeps prose about bearer tokens out.
const BEARER_TOKEN = /\bbearer\s+(?=[A-Za-z0-9._~+/-]*\d)[A-Za-z0-9._~+/-]{16,}/iu;
const CREDENTIAL_VALUES = [TOKEN_PREFIX, JWT, CREDENTIAL_URL, PRIVATE_KEY, BEARER_TOKEN];

// A card shows the call and a record keeps it, so a call whose input holds a credential has none.
// Each string is read as written: in serialized JSON an escaped newline hides the token after it.
function carriesCredential(toolInput: unknown): boolean {
  const written: Array<string> = [];
  JSON.stringify(toolInput, (key, value: unknown) => {
    written.push(key);
    if (typeof value === "string") written.push(value);
    return value;
  });
  const all = written.join("\n");
  return CREDENTIAL_VALUES.some((shape) => all.search(shape) !== -1);
}

/**
 * The hold of a refused call, or undefined when no card may lift it. `shown` is what a relayed call
 * runs; the fingerprint and the stored input stay those of the call itself.
 */
export function makeAutoGuardHold(
  call: HeldCall,
  kind: AutoGuardHold["kind"],
  shown: HeldCall = call,
): AutoGuardHold | undefined {
  // A relayed call shows only part of its input, so the whole of it is read.
  if (carriesCredential(call.toolInput)) return undefined;
  return {
    toolName: call.toolName,
    // A provider hands the guard a tool's input as parsed JSON.
    toolInput: call.toolInput as AutoGuardHold["toolInput"],
    fingerprint: autoCallFingerprint(call),
    kind,
    description: describeCall(shown),
  };
}

/** The approvals already used. A seam, so they can be kept beyond this process. */
export type AutoSpentApprovals = Pick<Set<string>, "has" | "add">;

/** True once for each approval of a request: `spent` remembers it across that request's guards. */
export function takeAutoApproval(
  approved: AutoApprovedCall | undefined,
  call: HeldCall,
  spent: AutoSpentApprovals,
  requestId: string,
): boolean {
  if (approved === undefined || autoCallFingerprint(call) !== approved.fingerprint) return false;
  const use = `${requestId}:${approved.fingerprint}:${approved.nativeItemId ?? ""}`;
  if (spent.has(use)) return false;
  spent.add(use);
  return true;
}

export type AutoGuardHoldOutcome =
  | { readonly kind: "approve"; readonly approvedCall: AutoApprovedCall }
  | { readonly kind: "refuse"; readonly reason: string };

const NOT_RUN = "The call was held and did not run.";

const REFUSALS: Readonly<Record<Exclude<AutoGuardHoldAnswer, "do-it">, (reply: string) => string>> =
  {
    "hand-to-specialist": () =>
      `${NOT_RUN} The person chose to hand it to a specialist: route this work with delegate_task, following your normal routing, and do not run it yourself.`,
    "dont-do-it": () =>
      `${NOT_RUN} The person answered that you must not do it: do not run it, and do not try the same effect another way.`,
    other: (reply) => `${NOT_RUN} The person replied instead:\n${reply}`,
  };

/** What the person's answer on the card does with the held call. */
export function autoGuardHoldOutcome(
  hold: AutoGuardHold,
  response: { readonly answer: AutoGuardHoldAnswer; readonly reply?: string | undefined },
): AutoGuardHoldOutcome {
  return response.answer === "do-it"
    ? { kind: "approve", approvedCall: { fingerprint: hold.fingerprint } }
    : { kind: "refuse", reason: REFUSALS[response.answer](response.reply ?? "") };
}

export const AUTO_GUARD_HOLD_QUESTION_ID = "auto-guard-hold";

const OPTIONS: ReadonlyArray<readonly [AutoGuardHoldAnswer, string, string]> = [
  ["do-it", "Do it", "Run exactly this, once."],
  ["hand-to-specialist", "Hand it to a specialist", "Route the work instead of running it here."],
  ["dont-do-it", "Don't do it", "Leave it undone."],
];

/** The card of a held call, in the English the clients translate. A typed reply is "other". */
export function autoGuardHoldQuestion(hold: AutoGuardHold): OrchestrationV2UserInputQuestion {
  return {
    id: AUTO_GUARD_HOLD_QUESTION_ID,
    header: "Held call",
    question: `Auto wants to do this, and the guard held it:\n\n${hold.description}`,
    options: OPTIONS.map(([value, label, description]) => ({ value, label, description })),
    multiSelect: false,
    allowCustomAnswer: true,
  };
}

export interface AutoGuardHoldResponse {
  readonly answer: AutoGuardHoldAnswer;
  readonly reply?: string;
}

/** What the card's answers say; undefined when they say nothing. */
export function readAutoGuardHoldResponse(
  answers: ProviderUserInputAnswers | undefined,
): AutoGuardHoldResponse | undefined {
  const given = answers?.[AUTO_GUARD_HOLD_QUESTION_ID];
  const reply = (Array.isArray(given) ? given.join("\n") : String(given ?? "")).trim();
  if (reply === "") return undefined;
  const chosen = OPTIONS.find(([value, label]) => reply === value || reply === label);
  return chosen === undefined ? { answer: "other", reply } : { answer: chosen[0] };
}

const startedRefusal = (hold: AutoGuardHold): string =>
  hold.startedTaskId === undefined
    ? `${NOT_RUN} The person chose Do it, but no child could be started${hold.startRefusal ? `: ${hold.startRefusal}` : "."} Say so.`
    : `${NOT_RUN} The person chose Do it, so an ad hoc agent was started for this work as task ${hold.startedTaskId}. Do not start it again or do the work yourself; its result arrives when it completes.`;

export interface AutoGuardHoldSettlement {
  readonly hold: AutoGuardHold;
  /** The refusal the guard would give with no card. */
  readonly refusal: string;
  /** The run's record of the card, written from the person's click. */
  readonly interaction: OrchestrationV2Run["autoSpecialistInteraction"];
  readonly asked: {
    readonly nativeItemId: string;
    readonly answers: ProviderUserInputAnswers;
  };
  readonly spent: AutoSpentApprovals;
  readonly requestId: string;
}

/**
 * The verdict of an answered card: null lets the held call run. Only the recorded answer of this
 * very card counts, so what the adapter relays cannot approve by itself.
 */
export function settleAutoGuardHold(settlement: AutoGuardHoldSettlement): string | null {
  const { hold, refusal, interaction, asked, spent, requestId } = settlement;
  const recorded = interaction?.guardHold;
  if (recorded?.answer === undefined || recorded.nativeItemId !== asked.nativeItemId)
    return refusal;
  if (recorded.answer === "do-it" && hold.kind === "agent") return startedRefusal(recorded);
  const outcome = autoGuardHoldOutcome(hold, {
    answer: recorded.answer,
    reply: readAutoGuardHoldResponse(asked.answers)?.reply,
  });
  if (outcome.kind === "refuse") return outcome.reason;
  const approved = interaction?.runtimeDecision?.approvedCall;
  return takeAutoApproval(approved, hold, spent, requestId) ? null : refusal;
}

/**
 * The brief of the ad hoc child an approved agent call becomes: the call as the card showed it and
 * the person's own message, with a recorded reason for using no listed card.
 */
export function heldAgentBrief(hold: AutoGuardHold, request: string) {
  const input = isFields(hold.toolInput) ? hold.toolInput : {};
  const named = [input.description, input.subagent_type].find(
    (value): value is string => typeof value === "string" && value.trim() !== "",
  );
  return {
    task: typeof input.prompt === "string" && input.prompt.trim() ? input.prompt : hold.description,
    noCanonicalFit: {
      competence: (named ?? "general work").trim().slice(0, 200),
      reason: `The person chose Do it on the card for a ${hold.toolName} call that a direct answer may not run, so no listed card was selected.`,
    },
    handoff: `The person chose Do it on the card for the held ${hold.toolName} call. Their request in this chat:\n${request}`,
  };
}

type Interaction = NonNullable<OrchestrationV2Run["autoSpecialistInteraction"]>;

/** The run's record after the card was answered; only Do it on a call adds an approval. */
export function recordAutoGuardHold(interaction: Interaction, hold: AutoGuardHold): Interaction {
  const recorded = { ...interaction, guardHold: hold };
  if (hold.startedTaskId !== undefined)
    return { ...recorded, taskId: hold.startedTaskId, kind: "handoff" };
  const { runtimeDecision } = interaction;
  const { answer, kind, nativeItemId, fingerprint } = hold;
  if (runtimeDecision === undefined || nativeItemId === undefined) return recorded;
  if (answer !== "do-it" || kind === "agent") return recorded;
  return {
    ...recorded,
    runtimeDecision: {
      ...runtimeDecision,
      approvedCall: { fingerprint, nativeItemId },
      approvedItemIds: [...(runtimeDecision.approvedItemIds ?? []), nativeItemId],
    },
  };
}

/** How the start of an approved agent's child went, as the hold records it. */
export type AutoHeldChild = { readonly startedTaskId: NodeId } | { readonly startRefusal: string };
