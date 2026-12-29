import { assert, describe, it } from "@effect/vitest";

import { codexHookHash, codexPushGateConfig } from "./codexPushGateConfig.ts";
import { protectedPatchVerdict, protectedPathVerdict } from "../agentProtectedGuardCli.ts";

const HOME = "/Users/x";
const GUARD = "/state/protected-guard";
const GUARD_MATCHER = "^(Bash|apply_patch)$";

describe("Codex protected-target guard", () => {
  it("gives every thread a trusted `PreToolUse` hook that runs the protected guard", () => {
    const config = codexPushGateConfig({ AHRENA_PROTECTED_GUARD: GUARD });
    const command = `'${GUARD}'`;
    assert.strictEqual(config["features.hooks"], true);
    assert.deepStrictEqual(config["hooks.PreToolUse"], [
      { matcher: GUARD_MATCHER, hooks: [{ type: "command", command }] },
    ]);
    assert.deepStrictEqual(config["hooks.state"], {
      "/<session-flags>/config.toml:pre_tool_use:0:0": {
        trusted_hash: codexHookHash(command, GUARD_MATCHER),
      },
    });
  });

  it("keeps the push gate's hook beside it, each trusted at its own index", () => {
    const config = codexPushGateConfig({
      AHRENA_PUSH_GATE_CHECK: "sh ./check.sh",
      AHRENA_PUSH_GATE_GUARD: "/state/guard",
      AHRENA_PROTECTED_GUARD: GUARD,
    });
    const push = "'/state/guard' 'sh ./check.sh'";
    const guard = `'${GUARD}'`;
    assert.deepStrictEqual(config["hooks.PreToolUse"], [
      { matcher: "^Bash$", hooks: [{ type: "command", command: push }] },
      { matcher: GUARD_MATCHER, hooks: [{ type: "command", command: guard }] },
    ]);
    assert.deepStrictEqual(config["hooks.state"], {
      "/<session-flags>/config.toml:pre_tool_use:0:0": { trusted_hash: codexHookHash(push) },
      "/<session-flags>/config.toml:pre_tool_use:1:0": {
        trusted_hash: codexHookHash(guard, GUARD_MATCHER),
      },
    });
  });

  it("#1060/AC-1 refuses a full-access write into the installed app before it runs", () => {
    const verdict = protectedPathVerdict(
      "cp build/app.asar '/Applications/Ahrena Code.app/Contents/Resources/app.asar'",
      { cwd: "/work", home: HOME },
    );
    assert.strictEqual(verdict.hookSpecificOutput?.permissionDecision, "deny");
    assert.strictEqual(verdict.hookSpecificOutput?.hookEventName, "PreToolUse");
    const patch = protectedPatchVerdict(
      [
        "*** Begin Patch",
        "*** Update File: src/a.ts",
        "@@",
        "-a",
        "+b",
        "*** Add File: /Applications/Ahrena Code.app/Contents/Resources/app.asar",
        "+x",
        "*** End Patch",
      ].join("\n"),
      { cwd: "/work", home: HOME },
    );
    assert.strictEqual(patch.hookSpecificOutput?.permissionDecision, "deny");
    assert.include(patch.hookSpecificOutput?.permissionDecisionReason, "Ahrena Code.app");
  });

  it("#1060/AC-2 refuses a full-access write to the live database before it runs", () => {
    const verdict = protectedPathVerdict("sqlite3 x.db .dump > ~/.t3/userdata/state.sqlite", {
      cwd: "/work",
      home: HOME,
    });
    assert.strictEqual(verdict.hookSpecificOutput?.permissionDecision, "deny");
  });

  it("lets a read of a protected path and an ordinary write through", () => {
    const options = { cwd: "/work", home: HOME };
    assert.deepStrictEqual(protectedPathVerdict("ls ~/.t3/userdata", options), {});
    assert.deepStrictEqual(protectedPathVerdict("echo hi > out.txt", options), {});
    const patch =
      "*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: src/b.ts\n@@\n-a\n+b\n*** End Patch";
    assert.deepStrictEqual(protectedPatchVerdict(patch, options), {});
  });
});
