// oxlint-disable effecttsgo/node-builtin-import -- Runs the real shell scripts.
import { assert, describe, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import { guardScript, shellQuote } from "./agentPushGateScripts.ts";

const BIN = NodeURL.fileURLToPath(new URL("../bin.ts", import.meta.url));

const guard = (command: ReadonlyArray<string>, input: string) =>
  NodeChildProcess.spawnSync("sh", ["-c", guardScript(command), "guard", "sh ./check.sh"], {
    input,
    encoding: "utf8",
  });

describe("shellQuote", () => {
  it("#835/AC-3 keeps a value with a quote as one shell word", () => {
    const value = "it's a $HOME 'check'";
    const result = NodeChildProcess.spawnSync("sh", ["-c", `printf %s ${shellQuote(value)}`], {
      encoding: "utf8",
    });
    assert.strictEqual(result.stdout, value);
  });
});

describe("guardScript", () => {
  it.each([
    "git push",
    "git send-pack ../remote.git main",
    "git p --no-verify",
    "git p --no-verif",
    "git config alias.p x",
  ])("#835/AC-4 starts the detector for %s", (line) => {
    assert.include(guard(["echo"], line).stdout, "__agent-push-guard sh ./check.sh");
  });

  it("#835/AC-4 does not start the detector for a line that cannot push", () => {
    const result = guard(["echo"], "git status");
    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stdout, "");
  });

  // A call the guard cannot read blocks, and nothing of it reaches the agent's output.
  it("#835/AC-3 blocks a call the guard cannot read, without repeating it", () => {
    const result = guard([process.execPath, BIN], "push marker-text");
    assert.strictEqual(result.status, 2);
    assert.strictEqual(
      result.stderr,
      "Ahrena Code could not check this push command, so it did not run.\n",
    );
  });
});
