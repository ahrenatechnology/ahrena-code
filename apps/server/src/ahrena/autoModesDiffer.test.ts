import { describe, expect, it } from "vite-plus/test";
import * as AutoModesDiffer from "./autoModesDiffer.ts";
import { AUTO_USER_FILES_INSTRUCTION } from "./autoOutcome.ts";

describe("Auto modes-differ texts by provider driver", () => {
  const offered = AutoModesDiffer.autoModesDifferInstructions({ userFiles: true });
  const withheld = AutoModesDiffer.autoModesDifferInstructions({ userFiles: false });

  it("#494/AC-7 does not offer file creation on another provider", () => {
    for (const text of [withheld.instruction, withheld.topicsInstruction]) {
      expect(text).not.toContain(AUTO_USER_FILES_INSTRUCTION);
      expect(text).not.toContain("files for the user");
      expect(text).not.toContain("produce files");
      expect(text).toContain("send messages or comments yourself");
    }
  });

  it("#494/AC-7 keeps main's wording on another provider", () => {
    expect(withheld.instruction).toContain(
      "You may only report this task's status from what you already have. You must not run commands, change files, or send messages or comments yourself",
    );
    expect(withheld.topicsInstruction).toContain(
      "you may only report this task's status from what you already have; you must not run commands, change files, or send messages or comments yourself",
    );
  });

  it("#494/AC-7 offers user files on the Claude driver", () => {
    for (const text of [offered.instruction, offered.topicsInstruction]) {
      expect(text).toContain(AUTO_USER_FILES_INSTRUCTION);
      expect(text).toContain("other than the files for the user allowed below");
    }
    expect(offered.instruction).toBe(AutoModesDiffer.AUTO_COORDINATION_MODES_DIFFER_INSTRUCTION);
    expect(offered.topicsInstruction).toBe(
      AutoModesDiffer.AUTO_COORDINATION_MODES_DIFFER_TOPICS_INSTRUCTION,
    );
  });
});
