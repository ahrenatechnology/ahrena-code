import {
  FRAMEWORK_AGENT_SKILLS,
  FRAMEWORK_AGENTS,
  FRAMEWORK_SKILLS,
  type AgentFacet,
  type SkillLoad,
} from "@t3tools/contracts";

export type ShelfSkill = (typeof FRAMEWORK_SKILLS)[number];
export type ShelfAgent = (typeof FRAMEWORK_AGENTS)[number];

export interface SkillGroup {
  readonly specialty: AgentFacet;
  readonly label: string;
  readonly skills: ReadonlyArray<ShelfSkill>;
}

export const agentDisplayName = (agent: ShelfAgent): string =>
  agent.name[0]!.toUpperCase() + agent.name.slice(1);

const agentsOf = (ids: ReadonlyArray<string>): ReadonlyArray<ShelfAgent> =>
  FRAMEWORK_AGENTS.filter((agent) => ids.includes(agent.id));

export function skillLoaders(skill: ShelfSkill): SkillLoad<ShelfAgent> {
  return { always: agentsOf(skill.loadedBy.always), byWork: agentsOf(skill.loadedBy.byWork) };
}

const isFrameworkAgent = (id: string): id is ShelfAgent["id"] =>
  FRAMEWORK_AGENTS.some((agent) => agent.id === id);

const skillName = (id: string): string => id.slice(id.indexOf(":") + 1);

export function agentSkillNames(agentId: string): SkillLoad<string> {
  if (!isFrameworkAgent(agentId)) return { always: [], byWork: [] };
  const load = FRAMEWORK_AGENT_SKILLS[agentId];
  return { always: load.always.map(skillName), byWork: load.byWork.map(skillName) };
}

const matches = (skill: ShelfSkill, label: string, query: string): boolean =>
  [
    skill.name,
    label,
    skill.specialty.label,
    ...skill.loadedBy.always,
    ...skill.loadedBy.byWork,
  ].some((text) => skillName(text).toLowerCase().includes(query));

export function skillGroups(
  query: string,
  labelOf: (specialty: AgentFacet) => string,
): ReadonlyArray<SkillGroup> {
  const needle = query.trim().toLowerCase();
  const groups = new Map<string, SkillGroup>();
  for (const skill of FRAMEWORK_SKILLS) {
    const label = labelOf(skill.specialty);
    if (needle && !matches(skill, label, needle)) continue;
    groups.set(skill.specialty.id, {
      specialty: skill.specialty,
      label,
      skills: [...(groups.get(skill.specialty.id)?.skills ?? []), skill],
    });
  }
  return [...groups.values()].toSorted((a, b) => a.label.localeCompare(b.label));
}
