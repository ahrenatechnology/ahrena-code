import { describe, expect, it } from "vite-plus/test";

import { sed } from "./answerShellCode.ts";
import type { Context } from "./answerShellWords.ts";
import { parseShellCommands } from "./readOnlyShell.ts";

// `sed` judges its own words, so it needs no context.
const judge = (line: string) => {
  const command = parseShellCommands(line)![0]!;
  return sed(command.words.slice(1), {} as Context, command);
};

describe("#844/AC-3 a sed script that only prints", () => {
  // `/tmp/e` also reads as the script "run at a line matching tmp".
  it.each(["sed -n '1,20p' /tmp/e", "sed -n 5p /tmp/e"])("needs no ask: %s", (line) => {
    expect(judge(line)).toBe("allowed");
  });
});
