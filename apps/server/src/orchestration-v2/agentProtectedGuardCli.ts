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
      tool_input: Schema.Struct({ command: Schema.optional(Schema.Unknown) }),
    }),
  ),
);
const encodeVerdict = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** The answer that refuses a shell call writing a file no agent writes in any mode, or nothing. */
export function protectedPathVerdict(
  command: unknown,
  options: ProtectedPathOptions,
): PushGateVerdict {
  if (typeof command !== "string") return {};
  const named = shellWritesNaming(command, namesDeniedPath, options);
  return named.length === 0
    ? {}
    : {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: `Ahrena Code refused this command: it writes ${named.join(", ")}, which no agent may change.`,
        },
      };
}

export async function runAgentProtectedGuard(): Promise<void> {
  const call = decodeCall(await NodeStreamConsumers.text(process.stdin));
  const verdict = protectedPathVerdict(
    call.tool_input.command,
    call.cwd === undefined ? {} : { cwd: call.cwd },
  );
  if (verdict.hookSpecificOutput) process.stdout.write(encodeVerdict(verdict));
}
