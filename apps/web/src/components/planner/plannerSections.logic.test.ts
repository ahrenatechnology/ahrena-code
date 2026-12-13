import { describe, expect, it } from "vite-plus/test";

import { PLANNER_SECTIONS, resolvePlannerSection } from "./plannerSections";

describe("plannerSections (#103)", () => {
  it("AC-2: the sections are the seven, in order", () => {
    expect(PLANNER_SECTIONS.map((section) => section.id)).toEqual([
      "initiatives",
      "pipeline",
      "roadmap",
      "brain",
      "agents",
      "canvas",
      "agent-chat",
    ]);
  });

  it("AC-4: an unknown section id resolves to the Initiatives placeholder", () => {
    expect(resolvePlannerSection("unknown").id).toBe("initiatives");
    expect(resolvePlannerSection("brain").id).toBe("brain");
  });
});
