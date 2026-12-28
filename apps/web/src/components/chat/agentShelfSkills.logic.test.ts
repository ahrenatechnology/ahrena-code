import { FRAMEWORK_SKILLS, type AgentFacet } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  agentDisplayName,
  agentSkillNames,
  skillGroups,
  skillLoaders,
} from "./agentShelfSkills.logic";

const labels: Record<string, string> = { database: "Banco de dados", data: "Dados" };
const labelOf = (specialty: AgentFacet) => labels[specialty.id] ?? specialty.label;
const skill = (name: string) => FRAMEWORK_SKILLS.find((entry) => entry.name === name)!;
const names = (query: string) =>
  skillGroups(query, labelOf).flatMap((group) => group.skills.map((entry) => entry.name));

describe("agent shelf skills", () => {
  it("#705/AC-2 groups every skill once under its specialty, ordered by the label shown", () => {
    const groups = skillGroups("", labelOf);
    expect(groups.flatMap((group) => group.skills)).toHaveLength(FRAMEWORK_SKILLS.length);
    const shown = groups.map((group) => group.label);
    expect(shown).toEqual(shown.toSorted((a, b) => a.localeCompare(b)));
    expect(shown.indexOf("Banco de dados")).toBeLessThan(shown.indexOf("Dados"));
    for (const group of groups)
      expect(group.skills.every((entry) => entry.specialty.id === group.specialty.id)).toBe(true);
  });

  it("#705/AC-2 searches skill names, specialties as shown and loading agents", () => {
    expect(names("wireframes")).toEqual(["designing-wireframes"]);
    expect(names("BANCO DE")).toEqual([
      "designing-persistence",
      "diagnosing-database",
      "reviewing-persistence",
    ]);
    expect(names("helios")).toContain("designing-on-aws");
    expect(names("kubernetes")).toEqual([]);
  });

  it("#705/AC-3 names the agents that load a skill, always or by the work", () => {
    const always = skillLoaders(skill("reading-the-component-map"));
    expect(always.always.map(agentDisplayName)).toEqual([
      "Apollo",
      "Clio",
      "Mnemosyne",
      "Chronos",
      "Athena",
      "Daedalus",
      "Iris",
      "Janus",
    ]);
    expect(always.byWork).toEqual([]);
    expect(skillLoaders(skill("writing-terraform")).byWork.map(agentDisplayName)).toEqual([
      "Apollo",
      "Clio",
      "Mnemosyne",
      "Chronos",
      "Helios",
      "Iris",
      "Erodos",
    ]);
    expect(skillLoaders(skill("configuring-github-capabilities"))).toEqual({
      always: [],
      byWork: [],
    });
  });

  it("#705/AC-3 lists an agent's skills by name, in catalog order", () => {
    const apollo = agentSkillNames("ahrena-engineering-backend:apollo");
    expect(apollo.always).toEqual([
      "building-backend-inside-out",
      "driving-with-tdd",
      "specifying-with-bdd",
      "querying-the-code-graph",
      "reading-the-component-map",
    ]);
    expect(apollo.byWork).toHaveLength(15);
    expect(apollo.byWork.slice(0, 3)).toEqual(["debugging-go", "reviewing-go", "writing-go"]);
    expect(agentSkillNames("ahrena:auto")).toEqual({ always: [], byWork: [] });
  });
});
