// A direct-answer refusal the person may lift: what is held, how the card describes it, which call
// an approval matches and what each answer does.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- A synchronous digest inside a tool-call hook.
import * as NodeCrypto from "node:crypto";

import {
  type AutoApprovedCall,
  type AutoGuardHold,
  type AutoGuardHoldAnswer,
  canonicalizeJson,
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

/** True once for the approved call of a request: `spent` remembers it across that request's guards. */
export function takeAutoApproval(
  approved: AutoApprovedCall | undefined,
  call: HeldCall,
  spent: Set<string>,
  requestId: string,
): boolean {
  if (approved === undefined || autoCallFingerprint(call) !== approved.fingerprint) return false;
  const use = `${requestId}:${approved.fingerprint}`;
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
