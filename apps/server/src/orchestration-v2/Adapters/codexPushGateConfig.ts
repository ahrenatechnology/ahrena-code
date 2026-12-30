/*
 * Full access never asks before a command, so a Codex thread refuses skip vectors with a
 * `PreToolUse` hook in its own config. Codex skips an untrusted hook without saying so: the
 * thread config also carries its trust, the hash Codex 0.180 computes (`hooks/list` shows it).
 */
// oxlint-disable effecttsgo/node-builtin-import -- A synchronous hash while building thread config.
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";

import { shellQuote } from "../agentPushGateScripts.ts";

const hookKey = (group: number) => `/<session-flags>/config.toml:pre_tool_use:${group}:0`;
const MATCHER = "^Bash$";
// A patch writes files too, so the protected guard also sees `apply_patch` calls.
const GUARD_MATCHER = "^(Bash|apply_patch)$";
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** Codex hashes the hook as canonical JSON, keys sorted and its defaults filled in. */
export function codexHookHash(command: string, matcher: string = MATCHER): string {
  const identity = {
    event_name: "pre_tool_use",
    hooks: [{ async: false, command, timeout: 600, type: "command" }],
    matcher,
  };
  return `sha256:${NodeCrypto.createHash("sha256").update(encodeJson(identity)).digest("hex")}`;
}

const hookEntry = ({ command, matcher }: { command: string; matcher: string }) => ({
  matcher,
  hooks: [{ type: "command", command }],
});

/**
 * The thread config entries of a session's hooks: the push gate when the checkout is gated, and
 * the protected-target guard, which full access has no other way to refuse; none otherwise.
 */
export function codexPushGateConfig(
  environment: Readonly<Record<string, string>>,
): Readonly<Record<string, Schema.Json>> {
  const check = environment.AHRENA_PUSH_GATE_CHECK;
  const guard = environment.AHRENA_PUSH_GATE_GUARD;
  const protectedGuard = environment.AHRENA_PROTECTED_GUARD;
  const commands = [
    ...(check && guard
      ? [{ command: `${shellQuote(guard)} ${shellQuote(check)}`, matcher: MATCHER }]
      : []),
    ...(protectedGuard ? [{ command: shellQuote(protectedGuard), matcher: GUARD_MATCHER }] : []),
  ];
  if (commands.length === 0) return {};
  return {
    "features.hooks": true,
    "hooks.PreToolUse": commands.map(hookEntry),
    "hooks.state": Object.fromEntries(
      commands.map(({ command, matcher }, index) => [
        hookKey(index),
        { trusted_hash: codexHookHash(command, matcher) },
      ]),
    ),
  };
}

/** Enforced only when a thread config carries the protected guard's hook. */
export function codexProtectedTargetGuard(
  config: Readonly<Record<string, Schema.Json>>,
): "enforced" | "missing" {
  const hooks = config["hooks.PreToolUse"];
  return Array.isArray(hooks) &&
    hooks.some(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        !Array.isArray(entry) &&
        entry.matcher === GUARD_MATCHER,
    )
    ? "enforced"
    : "missing";
}
