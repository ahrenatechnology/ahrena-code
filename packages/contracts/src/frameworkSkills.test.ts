import { describe, expect, it } from "vite-plus/test";

import { FRAMEWORK_SKILLS } from "./frameworkSkills.ts";

describe("framework skill catalog", () => {
  it("#703/AC-3 gives every skill a specialty", () => {
    expect(FRAMEWORK_SKILLS.length).toBeGreaterThan(0);
    expect(
      FRAMEWORK_SKILLS.filter((skill) => !skill.specialty?.id || !skill.specialty.label),
    ).toEqual([]);
    expect(new Set(FRAMEWORK_SKILLS.map((skill) => skill.id)).size).toBe(FRAMEWORK_SKILLS.length);
  });
});
