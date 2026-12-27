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

const fieldsOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const text = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? "");

const replaced = (edit: unknown): string => {
  const { old_string, new_string } = fieldsOf(edit);
  return `replace:\n${text(old_string)}\nwith:\n${text(new_string)}`;
};

type Describe = (fields: Record<string, unknown>) => string;

const command: Describe = (fields) => `Run the command:\n${text(fields.command)}`;

const agent: Describe = (fields) =>
  `Start ${fields.subagent_type === undefined ? "an" : `the ${text(fields.subagent_type)}`} agent with this prompt:\n${text(fields.prompt)}`;

const DESCRIPTIONS: Readonly<Record<string, Describe>> = {
  Bash: command,
  Monitor: command,
  Write: (fields) => `Write the file ${text(fields.file_path)}:\n${text(fields.content)}`,
  Edit: (fields) => `Edit the file ${text(fields.file_path)}, ${replaced(fields)}`,
  MultiEdit: (fields) =>
    `Edit the file ${text(fields.file_path)}, ${[fields.edits].flat().map(replaced).join("\n")}`,
  NotebookEdit: (fields) =>
    `Edit the notebook ${text(fields.notebook_path)}:\n${text(fields.new_source)}`,
  Agent: agent,
  Task: agent,
};

function describeCall({ toolName, toolInput }: HeldCall): string {
  const fields = fieldsOf(toolInput);
  const known = Object.hasOwn(DESCRIPTIONS, toolName) ? DESCRIPTIONS[toolName] : undefined;
  if (known !== undefined) return known(fields);
  if (toolName.endsWith("ahrena_thread_send")) {
    const { threadId, message, ...rest } = fields;
    const options = Object.keys(rest).length === 0 ? "" : `\nOptions: ${text(rest)}`;
    return `Send to the thread ${text(threadId)}:\n${text(message)}${options}`;
  }
  return `Call ${toolName} with:\n${text(toolInput)}`;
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
