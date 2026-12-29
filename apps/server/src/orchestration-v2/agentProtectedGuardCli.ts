// The `__agent-protected-guard` subcommand: a Codex `PreToolUse` hook, the call on stdin.
import * as Schema from "effect/Schema";
import * as NodeStreamConsumers from "node:stream/consumers";

import { shellWritesNaming } from "../ahrena/answerShell.ts";
import { namesDeniedPath, type ProtectedPathOptions } from "../ahrena/protectedPaths.ts";
import type { PushGateVerdict } from "./agentPushSkip.ts";

// Input that does not decode throws, and the guard script then blocks the call.
const decodeCall = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      cwd: Schema.optional(Schema.String),
      tool_name: Schema.optional(Schema.String),
      tool_input: Schema.Struct({ command: Schema.optional(Schema.Unknown) }),
    }),
  ),
);
const encodeVerdict = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const PATCH_TARGET = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;

const refusal = (named: ReadonlyArray<string>): PushGateVerdict =>
  named.length === 0
    ? {}
    : {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: `Ahrena Code refused this command: it writes ${named.join(", ")}, which no agent may change.`,
        },
      };

/** The answer that refuses a shell call writing a file no agent writes in any mode, or nothing. */
export function protectedPathVerdict(
  command: unknown,
  options: ProtectedPathOptions,
): PushGateVerdict {
  if (typeof command !== "string") return {};
  return refusal(shellWritesNaming(command, namesDeniedPath, options));
}

/** The same answer for an `apply_patch` call, judged by the files its headers name. */
export function protectedPatchVerdict(
  patch: unknown,
  options: ProtectedPathOptions,
): PushGateVerdict {
  if (typeof patch !== "string") return {};
  const targets = Array.from(patch.matchAll(PATCH_TARGET), (match) => match[1]!.trim());
  return refusal(targets.filter((target) => namesDeniedPath(target, options)));
}

export async function runAgentProtectedGuard(): Promise<void> {
  const call = decodeCall(await NodeStreamConsumers.text(process.stdin));
  const judge = call.tool_name === "apply_patch" ? protectedPatchVerdict : protectedPathVerdict;
  const verdict = judge(call.tool_input.command, call.cwd === undefined ? {} : { cwd: call.cwd });
  if (verdict.hookSpecificOutput) process.stdout.write(encodeVerdict(verdict));
}
