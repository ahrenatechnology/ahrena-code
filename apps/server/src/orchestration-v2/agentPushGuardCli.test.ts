// oxlint-disable effecttsgo/node-builtin-import -- Runs the subcommand with the call on stdin.
import { assert, describe, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

const BIN = NodeURL.fileURLToPath(new URL("../bin.ts", import.meta.url));
const CHECK = "sh ./check.sh";

const runGuard = (input: string) =>
  NodeChildProcess.spawnSync(process.execPath, [BIN, "__agent-push-guard", CHECK], {
    input,
    encoding: "utf8",
  });

const call = (command: string) => JSON.stringify({ tool_input: { command } });

describe("runAgentPushGuard", () => {
  it("#835/AC-3 answers a push that skips with a denial on stdout", () => {
    const denied = runGuard(call("git -c core.hooksPath=/dev/null push"));
    assert.strictEqual(denied.status, 0, denied.stderr);
    assert.include(denied.stdout, '"permissionDecision":"deny"');
    assert.include(denied.stdout, CHECK);
  });

  it("#835/AC-3 writes nothing for a push the hook can check", () => {
    const allowed = runGuard(call("git push origin HEAD"));
    assert.strictEqual(allowed.status, 0, allowed.stderr);
    assert.strictEqual(allowed.stdout, "");
  });

  it("#835/AC-3 fails on a call it cannot decode", () => {
    const unread = runGuard("push marker-text");
    assert.notStrictEqual(unread.status, 0);
    assert.strictEqual(unread.stdout, "");
  });
});
