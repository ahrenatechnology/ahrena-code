import { describe, expect, it } from "vite-plus/test";

import { codexSkillMentionText } from "./CodexSkillMention.ts";

describe("codexSkillMentionText", () => {
  it("rewrites a mention under any currency sign to the dollar Codex reads", () => {
    expect(codexSkillMentionText("run €deploy now")).toBe("run $deploy now");
    expect(codexSkillMentionText("£deploy\n¥lint")).toBe("$deploy\n$lint");
  });

  it("leaves text without a mention, and a mention with no preceding space, as written", () => {
    expect(codexSkillMentionText("costs $ 5 and a$b")).toBe("costs $ 5 and a$b");
  });
});
