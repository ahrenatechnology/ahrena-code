import { describe, expect, it } from "vite-plus/test";
import { autoCoordinationPrompt } from "./autoCoordination.ts";
import { autoInstructions } from "./autoInstructions.ts";
import { AUTO_HIDDEN_AGENT_NAMES, AUTO_ROUTING_CRITERIA } from "./autoRouting.ts";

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

describe("Routing row 6 as a closed rule", () => {
  const afterRow6 = AUTO_ROUTING_CRITERIA.split("\n6. ")[1] ?? "";
  const row6 = afterRow6.split("\n\nChoosing the specialist.")[0] ?? "";

  it("#479/AC-1 says that with no row-5 trigger Auto works here with whatever tools and connectors it has", () => {
    expect(row6).toContain("no delegation trigger in row 5 applies");
    expect(row6).toContain("with whatever tools and connectors you have");
    expect(row6).not.toContain("That covers:");
  });

  it("#479/AC-2 keeps the explicit-ok rule and the one clarifying question that never opens a task", () => {
    expect(row6).toContain(
      "A message sent in the user's name goes out only with their explicit ok.",
    );
    expect(row6).toContain("ambiguous only when you cannot tell what outcome is wanted");
    expect(row6).toContain("ask one clarifying question in this chat, which never opens a task");
  });

  it("#479/AC-3 follows the rule with at most three examples marked as not a whitelist", () => {
    const line = row6.split("\n").find((l) => l.includes("not a whitelist"));
    expect(line).toBeDefined();
    expect(line).toContain("Examples, not a whitelist:");
    const examples = (line ?? "").split("Examples, not a whitelist:")[1]?.split(";") ?? [];
    expect(examples.length).toBeGreaterThan(0);
    expect(examples.length).toBeLessThanOrEqual(3);
  });

  it("#479/AC-4 leaves the 10-tool-call guide and the Chronos rule unchanged", () => {
    expect(AUTO_ROUTING_CRITERIA).toContain(
      '   About 10 tool calls without changing a repository is a guide for "Auto does it", not a limit. Crossing it is a signal to reconsider.',
    );
    expect(AUTO_ROUTING_CRITERIA).toContain(
      "A database query on a client environment goes to Chronos, the database specialist, even when it only reads.",
    );
  });

  it("#479/AC-6 lets row 1 send a merge with no owning task to row 6 as an operational action", () => {
    expect(AUTO_ROUTING_CRITERIA).toContain("with no owning task, row 6 (an operational action)");
  });
});
