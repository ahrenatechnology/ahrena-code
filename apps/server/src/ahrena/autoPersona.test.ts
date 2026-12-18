import { describe, expect, it } from "vite-plus/test";
import { autoCoordinationPrompt } from "./autoCoordination.ts";
import { autoInstructions } from "./autoInstructions.ts";

const message = { text: "plan and build the export feature", attachments: [] };
const root = "/root";
const personFacing = "person-facing";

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
});

describe("Auto persona: routing prompt", () => {
  it("#326/AC-5 prefers Themis on a Themis-or-Athena tie under the product persona", () => {
    const today = autoCoordinationPrompt(message, []);
    const product = autoCoordinationPrompt(message, [], "product");
    const preference = product.replace(today, "");
    expect(product).not.toBe(today);
    expect(preference).toMatch(/tie/i);
    expect(preference).toMatch(/Themis/);
    expect(preference).not.toMatch(/prefer\w* Athena/i);
  });

  it("#326/AC-6 prefers Athena on a clearly scoped Themis-or-Athena tie under the delivery persona", () => {
    const today = autoCoordinationPrompt(message, []);
    const delivery = autoCoordinationPrompt(message, [], "delivery");
    const preference = delivery.replace(today, "");
    expect(delivery).not.toBe(today);
    expect(preference).toMatch(/tie/i);
    expect(preference).toMatch(/clear(ly)? scop/i);
    expect(preference).toMatch(/Athena/);
  });

  it("#326/AC-7 states that the preference never overrides the criteria, the inline answer, permissions, the handoff limit or the impersonation rule", () => {
    for (const persona of ["product", "delivery"] as const) {
      const text = autoCoordinationPrompt(message, [], persona);
      const preference = text.replace(autoCoordinationPrompt(message, []), "");
      expect(preference).toMatch(/never overrides/i);
      expect(preference).toMatch(/routing criteria/i);
      expect(preference).toMatch(/answer/i);
      expect(preference).toMatch(/permissions?/i);
      expect(preference).toMatch(/handoff limit/i);
      expect(preference).toMatch(/never impersonate a specialist/i);
    }
  });

  it("#326/AC-7 adds the preference as one line, after every other section of the prompt", () => {
    const today = autoCoordinationPrompt(message, []);
    for (const persona of ["product", "delivery"] as const) {
      const text = autoCoordinationPrompt(message, [], persona);
      expect(text.startsWith(today)).toBe(true);
      const preference = text.slice(today.length).trim();
      expect(preference).not.toBe("");
      expect(preference.split("\n")).toHaveLength(1);
    }
  });
});
