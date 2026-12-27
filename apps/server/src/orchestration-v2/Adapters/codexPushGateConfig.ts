/*
 * Full access never asks before a command, so a Codex thread refuses skip vectors with a
 * `PreToolUse` hook in its own config. Codex skips an untrusted hook without saying so: the
 * thread config also carries its trust, the hash Codex 0.180 computes (`hooks/list` shows it).
 */
// oxlint-disable effecttsgo/node-builtin-import -- A synchronous hash while building thread config.
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";

import { shellQuote } from "../agentPushGateScripts.ts";

const HOOK_KEY = "/<session-flags>/config.toml:pre_tool_use:0:0";
const MATCHER = "^Bash$";
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** Codex hashes the hook as canonical JSON, keys sorted and its defaults filled in. */
export function codexHookHash(command: string): string {
  const identity = {
    event_name: "pre_tool_use",
    hooks: [{ async: false, command, timeout: 600, type: "command" }],
    matcher: MATCHER,
  };
  return `sha256:${NodeCrypto.createHash("sha256").update(encodeJson(identity)).digest("hex")}`;
}

/** The thread config entries of a gated session; none otherwise. */
export function codexPushGateConfig(
  environment: Readonly<Record<string, string>>,
): Readonly<Record<string, Schema.Json>> {
  const check = environment.AHRENA_PUSH_GATE_CHECK;
  const guard = environment.AHRENA_PUSH_GATE_GUARD;
  if (!check || !guard) return {};
  const command = `${shellQuote(guard)} ${shellQuote(check)}`;
  return {
    "features.hooks": true,
    "hooks.PreToolUse": [{ matcher: MATCHER, hooks: [{ type: "command", command }] }],
    "hooks.state": { [HOOK_KEY]: { trusted_hash: codexHookHash(command) } },
  };
}
