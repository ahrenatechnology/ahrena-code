import { describe, expect, it } from "vite-plus/test";
import { autoCoordinationPrompt } from "./autoCoordination.ts";
import { autoInstructions } from "./autoInstructions.ts";
import { AUTO_ROUTING_CRITERIA } from "./autoRouting.ts";

const message = { text: "plan and build the export feature", attachments: [] };
const root = "/root";
const personFacing = "person-facing";
const REQUEST_HEADING = "## This request";
const SPLIT_ORDER_SENTENCE =
  "The preference also decides the order when you split such a request into topics: the topic the preferred specialist owns is topics[0], and agentSelection names that specialist.";
const SNAPSHOT_DIR = "./__snapshots__";

/** The entry preference is the one line that starts with its label. */
function entryPreference(prompt: string): string {
  return prompt.split("\n").find((line) => line.startsWith("Entry preference")) ?? "";
}

describe("Auto persona: default text pinned to origin/main", () => {
  it("#326/AC-1 matches the text origin/main builds for Auto's instructions, for neutral, custom and an unset persona", async () => {
    const pinned = `${SNAPSHOT_DIR}/auto-instructions.main.txt`;
    await expect(autoInstructions(root, personFacing)).toMatchFileSnapshot(pinned);
    await expect(autoInstructions(root, personFacing, "neutral")).toMatchFileSnapshot(pinned);
    await expect(autoInstructions(root, personFacing, "custom")).toMatchFileSnapshot(pinned);
  });

  it("#326/AC-1 matches the text origin/main builds for the routing prompt, for neutral, custom and an unset persona", async () => {
    const pinned = `${SNAPSHOT_DIR}/auto-coordination-prompt.main.txt`;
    await expect(autoCoordinationPrompt(message, [])).toMatchFileSnapshot(pinned);
    await expect(autoCoordinationPrompt(message, [], "neutral")).toMatchFileSnapshot(pinned);
    await expect(autoCoordinationPrompt(message, [], "custom")).toMatchFileSnapshot(pinned);
  });
});

describe("Auto persona: instructions", () => {
  it("#326/AC-1 leaves Auto's instructions byte-identical for neutral, custom and an unset persona", () => {
    const today = autoInstructions(root, personFacing);
    expect(autoInstructions(root, personFacing, "neutral")).toBe(today);
    expect(autoInstructions(root, personFacing, "custom")).toBe(today);
  });

  it("#326/AC-1 leaves the routing prompt byte-identical for neutral, custom and an unset persona", () => {
    const today = autoCoordinationPrompt(message, []);
    expect(autoCoordinationPrompt(message, [], "neutral")).toBe(today);
    expect(autoCoordinationPrompt(message, [], "custom")).toBe(today);
  });

  it("#326/AC-3 ends the product persona's instructions with a Product Manager text in value, scope, success and acceptance terms", () => {
    const today = autoInstructions(root, personFacing);
    const product = autoInstructions(root, personFacing, "product");
    expect(product.startsWith(today)).toBe(true);
    const persona = product.slice(today.length);
    expect(persona).toMatch(/Product Manager/);
    expect(persona).toMatch(/Themis/);
    for (const term of [/value/i, /scope/i, /success criterion/i, /acceptance/i]) {
      expect(persona).toMatch(term);
    }
  });

  it("#326/AC-4 ends the delivery persona's instructions with a Tech Lead text in plan, risk, pull request and merge terms", () => {
    const today = autoInstructions(root, personFacing);
    const delivery = autoInstructions(root, personFacing, "delivery");
    expect(delivery.startsWith(today)).toBe(true);
    const persona = delivery.slice(today.length);
    expect(persona).toMatch(/Tech Lead/);
    expect(persona).toMatch(/Athena/);
    for (const term of [/plan/i, /risks?/i, /pull requests?/i, /merge/i]) {
      expect(persona).toMatch(term);
    }
  });

  it("#326/AC-7 keeps the rules a persona can never change, and never lets it impersonate a specialist", () => {
    for (const persona of ["product", "delivery"] as const) {
      const personaText = autoInstructions(root, personFacing, persona).slice(
        autoInstructions(root, personFacing).length,
      );
      expect(personaText).toMatch(/only how Auto talks/i);
      expect(personaText).toMatch(/routing criteria/i);
      expect(personaText).toMatch(/answer.*directly|directly/i);
      expect(personaText).toMatch(/delegating/i);
      expect(personaText).toMatch(/never (impersonate|pretend)/i);
      expect(personaText).toMatch(/permission/i);
      expect(personaText).toMatch(/handoff/i);
    }
  });

  it("#326/AC-7 sends specialist work to the specialist without forbidding Auto's own inline work", () => {
    for (const persona of ["product", "delivery"] as const) {
      const personaText = autoInstructions(root, personFacing, persona).slice(
        autoInstructions(root, personFacing).length,
      );
      expect(personaText).not.toMatch(/do not write issues, plans, designs or code yourself/i);
      expect(personaText).toContain(
        "Never impersonate a specialist: you stay Auto, and work the routing criteria send to a specialist (a full product plan, a solution design, a repository change beyond one trivial edit) goes to that specialist instead of being written here.",
      );
    }
  });
});

describe("Auto persona: routing prompt", () => {
  it("#326/AC-5 prefers Themis on a Themis-or-Athena tie under the product persona", () => {
    const today = autoCoordinationPrompt(message, []);
    const product = autoCoordinationPrompt(message, [], "product");
    const preference = entryPreference(product);
    expect(product).not.toBe(today);
    expect(preference).toMatch(/tie/i);
    expect(preference).toMatch(/Themis/);
    expect(preference).not.toMatch(/prefer\w* Athena/i);
  });

  it("#326/AC-6 prefers Athena on a clearly scoped Themis-or-Athena tie under the delivery persona", () => {
    const today = autoCoordinationPrompt(message, []);
    const delivery = autoCoordinationPrompt(message, [], "delivery");
    const preference = entryPreference(delivery);
    expect(delivery).not.toBe(today);
    expect(preference).toMatch(/tie/i);
    expect(preference).toMatch(/clear(ly)? scop/i);
    expect(preference).toMatch(/Athena/);
  });

  it("#326/AC-6 limits the delivery preference to a request that states its deliverable and an explicit bound, and sends a topic-or-goal-only request to Themis", () => {
    const preference = entryPreference(autoCoordinationPrompt(message, [], "delivery"));
    expect(preference).toContain(
      "choose Athena only if the request states both the deliverable and at least one explicit bound on it (a size, a format, a limit, a deadline, or a named endpoint or screen); a request that names only a topic or a goal has no clear scope: choose Themis.",
    );
  });

  it("#326/AC-6 gives the delivery persona text the same bound test for a clear scope", () => {
    const personaText = autoInstructions(root, personFacing, "delivery").slice(
      autoInstructions(root, personFacing).length,
    );
    expect(personaText).toContain(
      "states the deliverable and at least one explicit bound on it (a size, a format, a limit, a deadline, or a named endpoint or screen)",
    );
    expect(personaText).toMatch(/names only a topic or a goal enters through Themis/);
  });

  it("#348 tells the product and delivery preference to put the preferred specialist's topic first when a tie is split into topics", () => {
    for (const persona of ["product", "delivery"] as const) {
      const preference = entryPreference(autoCoordinationPrompt(message, [], persona));
      expect(preference).toContain(`${SPLIT_ORDER_SENTENCE} This preference never overrides`);
    }
  });

  it("#348 adds no split-order sentence under neutral, custom or an unset persona", () => {
    for (const persona of [undefined, "neutral", "custom"] as const) {
      expect(autoCoordinationPrompt(message, [], persona)).not.toContain("topics[0]");
    }
  });

  it("#326/AC-7 states that the preference never overrides the criteria, the inline answer, permissions, the handoff limit or the impersonation rule", () => {
    for (const persona of ["product", "delivery"] as const) {
      const preference = entryPreference(autoCoordinationPrompt(message, [], persona));
      expect(preference).toMatch(/never overrides/i);
      expect(preference).toMatch(/routing criteria/i);
      expect(preference).toMatch(/answer/i);
      expect(preference).toMatch(/permissions?/i);
      expect(preference).toMatch(/handoff limit/i);
      expect(preference).toMatch(/never impersonate a specialist/i);
    }
  });

  it("#326/AC-7 puts the preference as one line before the request, right after the routing criteria", () => {
    for (const persona of ["product", "delivery"] as const) {
      const text = autoCoordinationPrompt(message, [], persona);
      const preference = entryPreference(text);
      expect(preference).not.toBe("");
      expect(text.split("\n").filter((line) => line.startsWith("Entry preference"))).toHaveLength(
        1,
      );
      expect(text.indexOf(preference)).toBeLessThan(text.indexOf(REQUEST_HEADING));
      expect(text).toContain(`${AUTO_ROUTING_CRITERIA}\n\n${preference}\n\n## Specialists`);
    }
  });

  it("#326/AC-7 keeps request and task text after the preference, so the untrusted data stays last", () => {
    for (const persona of ["product", "delivery"] as const) {
      const text = autoCoordinationPrompt(message, [], persona);
      const request = text.slice(text.indexOf(REQUEST_HEADING));
      expect(request).not.toMatch(/Entry preference/);
    }
  });
});

describe("Auto persona: wording that defers to the routing criteria", () => {
  it("#326/AC-7 has the product persona ask only when the criteria call a request ambiguous", () => {
    const persona = autoInstructions(root, personFacing, "product");
    expect(persona).toMatch(
      /When the routing criteria call a request ambiguous, ask the one question/,
    );
    expect(persona).toMatch(
      /a concrete request is routed as the criteria say, without asking first/,
    );
    expect(persona).not.toMatch(/lacks scope or a success criterion/);
  });

  it("#326/AC-6 has the delivery persona route as the criteria say, leaving the plan to the specialist", () => {
    const persona = autoInstructions(root, personFacing, "delivery");
    expect(persona).toMatch(/route it as the routing criteria say rather than asking for more/);
    expect(persona).toMatch(/the plan is the specialist's to write/);
    expect(persona).not.toMatch(/move to the plan/);
  });
});
