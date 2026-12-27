// The `__agent-push-guard` subcommand: a Codex `PreToolUse` hook, the call on stdin.
import * as Schema from "effect/Schema";
import * as NodeStreamConsumers from "node:stream/consumers";

import { pushGateVerdict } from "./agentPushSkip.ts";

// Input that does not decode throws, and the guard script then blocks the call.
const decodeCall = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ tool_input: Schema.Struct({ command: Schema.optional(Schema.Unknown) }) }),
  ),
);
const encodeVerdict = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export async function runAgentPushGuard(check: string): Promise<void> {
  const call = decodeCall(await NodeStreamConsumers.text(process.stdin));
  const verdict = pushGateVerdict(call.tool_input.command, check);
  if (verdict.hookSpecificOutput) process.stdout.write(encodeVerdict(verdict));
}
