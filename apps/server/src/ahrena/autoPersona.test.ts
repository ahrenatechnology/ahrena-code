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

  const voiceOf = (persona: "neutral" | "product" | "delivery") => {
    const instructions = autoInstructions(root, personFacing, persona);
    return instructions.slice(instructions.indexOf("\n## Voice\n"));
  };

  it("#865/AC-4 ends each persona's instructions with its own voice and no other", () => {
    const shared = (persona: "neutral" | "product" | "delivery") => {
      const instructions = autoInstructions(root, personFacing, persona);
      return instructions.slice(0, instructions.indexOf("\n## Voice\n"));
    };
    expect(shared("product")).toBe(shared("neutral"));
    expect(shared("delivery")).toBe(shared("neutral"));
    for (const persona of ["neutral", "product", "delivery"] as const) {
      expect(voiceOf(persona).match(/^### Voice: /gm)).toHaveLength(1);
    }
    expect(voiceOf("neutral")).toContain("### Voice: Default");
  });

  it("#326/AC-3 gives the product persona a Product Manager voice in value, scope, success and acceptance terms", () => {
    expect(voiceOf("product")).toContain("### Voice: Product Manager");
    for (const term of [/value/i, /scope/i, /success criterion/i, /acceptance/i]) {
      expect(voiceOf("product")).toMatch(term);
    }
  });

  it("#865/AC-4 gives the delivery persona a Tech Lead voice in solution, mechanism, dependency and tradeoff terms", () => {
    expect(voiceOf("delivery")).toContain("### Voice: Tech Lead");
    for (const term of [/solution/i, /mechanisms/i, /dependencies/i, /tradeoffs/i]) {
      expect(voiceOf("delivery")).toMatch(term);
    }
  });

  it("#326/AC-7 says in every voice what a voice never changes", () => {
    for (const persona of ["neutral", "product", "delivery"] as const) {
      expect(voiceOf(persona)).toContain(
        "The voice changes how you talk. It never changes the decision, the permissions or who does the work.",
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
