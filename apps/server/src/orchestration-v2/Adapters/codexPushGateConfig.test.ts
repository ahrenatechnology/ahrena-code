import { assert, describe, it } from "@effect/vitest";

import { codexHookHash, codexPushGateConfig } from "./codexPushGateConfig.ts";

describe("codexPushGateConfig", () => {
  // Codex skips a hook whose trust does not match, so the hash must be the one Codex computes.
  it("#835/AC-3 hashes a hook as Codex 0.180 `hooks/list` reports it", () => {
    assert.strictEqual(
      codexHookHash("/bin/true 'a b' \"c\""),
      "sha256:ffb2c4e300a3a29c671053adc2c94450ca8a9c1b4f4ec258b4a56181657265d2",
    );
  });

  it("#835/AC-3 gives a gated thread a trusted `PreToolUse` hook", () => {
    const config = codexPushGateConfig({
      AHRENA_PUSH_GATE_CHECK: "sh ./check.sh",
      AHRENA_PUSH_GATE_GUARD: "/state/guard",
    });
    const command = "'/state/guard' 'sh ./check.sh'";
    assert.strictEqual(config["features.hooks"], true);
    assert.deepStrictEqual(config["hooks.PreToolUse"], [
      { matcher: "^Bash$", hooks: [{ type: "command", command }] },
    ]);
    assert.deepStrictEqual(config["hooks.state"], {
      "/<session-flags>/config.toml:pre_tool_use:0:0": { trusted_hash: codexHookHash(command) },
    });
  });

  it("#835/AC-2 adds nothing to a thread that is not gated", () => {
    assert.deepStrictEqual(codexPushGateConfig({}), {});
    assert.deepStrictEqual(codexPushGateConfig({ AHRENA_PUSH_GATE_CHECK: "sh ./check.sh" }), {});
  });
});
