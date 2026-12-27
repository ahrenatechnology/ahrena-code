import { expect, it } from "vite-plus/test";

import { worst } from "./answerShellWords.ts";

// No card may lift an environment refusal, so it must win over one a card may lift.
it("#844/AC-1 judges a line that starts an agent and links an environment as the link", () => {
  expect(worst(["agent", "environment", "needs-ask"])).toBe("environment");
});
