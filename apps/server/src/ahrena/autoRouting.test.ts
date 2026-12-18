import { describe, expect, it } from "vite-plus/test";
import { autoCoordinationPrompt } from "./autoCoordination.ts";
import { autoInstructions } from "./autoInstructions.ts";
import { AUTO_HIDDEN_AGENT_NAMES } from "./autoRouting.ts";

describe("Auto routing criteria", () => {
  it("rejects a misspelled hidden agent name at compile time", () => {
    // @ts-expect-error "hepaestus" is not a framework agent name
    expect(AUTO_HIDDEN_AGENT_NAMES.has("hepaestus")).toBe(false);
  });
});

describe("Atlas and Helios as listed executors", () => {
  const router = autoCoordinationPrompt({ text: "a", attachments: [] }, []);
  const instructions = autoInstructions("/root", "person-facing");

  it("#235/AC-1 names Atlas (AWS) and Helios (DevOps) as listed executors that take work directly", () => {
    const rule =
      "Atlas (AWS design, review and diagnosis) and Helios (GitHub Actions workflows, delivery and releases) are listed executors that take that work directly when their card fits, with no execution brief and no coordinator.";
    expect(router).toContain(rule);
    expect(instructions).toContain(rule);
  });

  it("#235/AC-1 scopes the execution-brief sentence to the unlisted implementers", () => {
    expect(instructions).toContain(
      "If technical preparation for an unlisted implementer (Hephaestus, Aglaia, Mnemosyne, Daedalus, Erodos) is missing",
    );
    expect(instructions).toContain("listed executors such as Atlas and Helios need none");
  });

  it("#235/AC-1 never calls Atlas or Helios a coordinator", () => {
    const calledCoordinator =
      /\b(Atlas|Helios)\b[^.\n]{0,40}\b(is|are) (a |the )?(domain )?coordinators?\b/i;
    for (const prompt of [router, instructions]) {
      expect(prompt).not.toMatch(calledCoordinator);
      for (const line of prompt.split("\n").filter((l) => /^- \S+:(atlas|helios) /.test(l))) {
        expect(line).not.toMatch(/coordinator/i);
      }
    }
  });

  it("#235/AC-1 sends a design confined to AWS to Atlas ahead of Athena", () => {
    expect(router).toContain(
      "Architecture and solution design go to Athena, except a design confined to AWS, which goes to Atlas; a full product plan to Themis, a release or install to Helios.",
    );
  });
});
