import { ATHENA_FRAMEWORK_AGENT, type NoCanonicalFit } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { competenceKey, repeatedCompetences, resolveDelegation } from "./adHocDelegation.ts";

const noCanonicalFit: NoCanonicalFit = {
  competence: "general research",
  reason: "No installed card covers open-ended research.",
};
const at = (day: number) => DateTime.makeUnsafe(Date.UTC(2026, 0, day));
const task = (competence: string | undefined, day: number) => ({
  ...(competence === undefined ? {} : { noCanonicalFit: { ...noCanonicalFit, competence } }),
  startedAt: at(day),
  updatedAt: at(28),
});

describe("resolveDelegation", () => {
  it.each([
    ["Auto with a selection", true, ATHENA_FRAMEWORK_AGENT, undefined, "canonical"],
    ["Auto with a decision only", true, null, noCanonicalFit, "ad_hoc"],
    ["Auto with neither", true, undefined, null, "refused"],
    ["Auto with both", true, ATHENA_FRAMEWORK_AGENT, noCanonicalFit, "refused"],
    ["another caller with a selection", false, ATHENA_FRAMEWORK_AGENT, undefined, "canonical"],
    ["another caller without one", false, undefined, undefined, "plain"],
    ["another caller with a decision", false, undefined, noCanonicalFit, "plain"],
    ["another caller with both", false, ATHENA_FRAMEWORK_AGENT, noCanonicalFit, "canonical"],
  ] as const)("#802/AC-2 #800/AC-1 %s", (_name, auto, agentSelection, decision, expected) => {
    expect(resolveDelegation({ auto, agentSelection, noCanonicalFit: decision }).kind).toBe(
      expected,
    );
  });
});

describe("repeatedCompetences", () => {
  it("#802/AC-3 #800/AC-5 groups ignoring case, accents and spacing and lists only repeats", () => {
    expect(competenceKey("  Análise   de\nDados ")).toBe("analise de dados");

    expect(
      repeatedCompetences([
        task("Market research", 1),
        task("Análise de dados", 2),
        task("general research", 3),
        task("analise  de DADOS", 4),
        task("General Research", 6),
        task(" general research ", 5),
        task(undefined, 7),
        task(undefined, 8),
      ]),
    ).toEqual([
      { key: "general research", competence: "General Research", count: 3, lastUsedAt: at(6) },
      { key: "analise de dados", competence: "analise  de DADOS", count: 2, lastUsedAt: at(4) },
    ]);
  });
});
