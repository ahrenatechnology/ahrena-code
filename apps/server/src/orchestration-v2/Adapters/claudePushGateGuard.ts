import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";

import { pushGateVerdict } from "../agentPushSkip.ts";

/** The `PreToolUse` hooks of a session whose pushes are gated; none otherwise. */
export function claudePushGateHooks(
  environment: NodeJS.ProcessEnv | undefined,
): Array<HookCallbackMatcher> {
  const check = environment?.AHRENA_PUSH_GATE_CHECK;
  if (!check) return [];
  return [
    {
      matcher: "Bash",
      hooks: [
        (hookInput) =>
          Promise.resolve(
            hookInput.hook_event_name === "PreToolUse"
              ? pushGateVerdict(
                  (hookInput.tool_input as { readonly command?: unknown } | null)?.command,
                  check,
                )
              : {},
          ),
      ],
    },
  ];
}
