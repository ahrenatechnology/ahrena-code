import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { claudePushGateHooks } from "./claudePushGateGuard.ts";

const CHECK = "sh ./check.sh";

describe("claudePushGateHooks", () => {
  it.effect("#835/AC-3 Claude Code: the session's Bash hook denies a push that skips", () =>
    Effect.gen(function* () {
      const [matcher] = claudePushGateHooks({ AHRENA_PUSH_GATE_CHECK: CHECK });
      assert.strictEqual(matcher?.matcher, "Bash");
      const call = (command: string) =>
        Effect.promise(() =>
          matcher!.hooks[0]!(
            {
              hook_event_name: "PreToolUse",
              tool_name: "Bash",
              tool_input: { command },
              tool_use_id: "t",
              session_id: "s",
              transcript_path: "",
              cwd: "/repo",
            },
            "t",
            { signal: new AbortController().signal },
          ),
        );
      const denied = JSON.stringify(yield* call("git push --no-verify"));
      assert.include(denied, '"permissionDecision":"deny"');
      assert.include(denied, CHECK);
      assert.deepStrictEqual(yield* call("git push"), {});
    }),
  );

  it("#835/AC-2 adds no hook to a session that is not gated", () => {
    assert.deepStrictEqual(claudePushGateHooks({}), []);
    assert.deepStrictEqual(claudePushGateHooks(undefined), []);
  });
});
