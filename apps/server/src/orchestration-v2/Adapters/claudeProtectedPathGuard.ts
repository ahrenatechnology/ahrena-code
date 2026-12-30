import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";

import { shellWritesNaming } from "../../ahrena/answerShell.ts";
import {
  DENIED_PATH_PATTERNS,
  namesDeniedPath,
  type ProtectedPathOptions,
} from "../../ahrena/protectedPaths.ts";

const WRITERS = ["Bash", "Write", "Edit", "NotebookEdit"] as const;
const WRITERS_MATCHER = WRITERS.join("|");

/** The flag-settings rules that deny the protected files; they outrank `bypassPermissions`. */
export const CLAUDE_PROTECTED_PATH_DENY_RULES: ReadonlyArray<string> = DENIED_PATH_PATTERNS.map(
  (pattern) => `Edit(${pattern})`,
);

function deniedTarget(
  toolName: string,
  toolInput: unknown,
  options: ProtectedPathOptions,
): string | undefined {
  const fields = (toolInput ?? {}) as Readonly<Record<string, unknown>>;
  if (toolName === "Bash")
    return typeof fields.command === "string"
      ? shellWritesNaming(fields.command, namesDeniedPath, options)[0]
      : undefined;
  const path = toolName === "NotebookEdit" ? fields.notebook_path : fields.file_path;
  return typeof path === "string" && namesDeniedPath(path, options) ? path : undefined;
}

const denialReason = (target: string): string =>
  `${target} is protected: no agent writes the installed Ahrena Code app, its live data, keys or shell setup, in any mode. The call did not run. Do not try another way; tell the person what you meant to change.`;

const UNCHECKED_REASON =
  "This call could not be checked against Ahrena Code's protected files, so it did not run. Tell the person what you meant to change.";

const deny = (reason: string) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "deny" as const,
    permissionDecisionReason: reason,
  },
});

/**
 * The `PreToolUse` check every Claude session runs, in every permission mode: a write to a protected
 * file is denied before the permission step, so no approval and no bypass lets it through.
 */
export function claudeProtectedPathHooks(
  options: Omit<ProtectedPathOptions, "cwd">,
): Array<HookCallbackMatcher> {
  return [
    {
      matcher: WRITERS_MATCHER,
      // No `onFailure: "block"`: a CLI without hook_on_failure_supported refuses the session. The
      // check fails closed itself instead, and the flag-settings deny rules hold either way.
      hooks: [
        (hookInput) => {
          if (hookInput.hook_event_name !== "PreToolUse") return Promise.resolve({});
          try {
            const target = deniedTarget(hookInput.tool_name, hookInput.tool_input, {
              ...options,
              cwd: hookInput.cwd,
            });
            return Promise.resolve(target === undefined ? {} : deny(denialReason(target)));
          } catch {
            return Promise.resolve(deny(UNCHECKED_REASON));
          }
        },
      ],
    },
  ];
}

/** Enforced only when the session carries the protected hook and every deny rule. */
export function claudeProtectedTargetGuard(options: {
  readonly settings?: unknown;
  readonly hooks?: { readonly PreToolUse?: ReadonlyArray<{ readonly matcher?: string }> };
}): "enforced" | "missing" {
  const deny =
    typeof options.settings === "object" && options.settings !== null
      ? (options.settings as { readonly permissions?: { readonly deny?: unknown } }).permissions
          ?.deny
      : undefined;
  const rulesInForce =
    Array.isArray(deny) && CLAUDE_PROTECTED_PATH_DENY_RULES.every((rule) => deny.includes(rule));
  const hookInstalled =
    options.hooks?.PreToolUse?.some((entry) => entry.matcher === WRITERS_MATCHER) === true;
  return rulesInForce && hookInstalled ? "enforced" : "missing";
}
