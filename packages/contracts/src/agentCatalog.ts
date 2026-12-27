export interface AgentFacet {
  readonly id: string;
  readonly label: string;
}

export interface AgentCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly type: AgentFacet;
  readonly specialties: readonly AgentFacet[];
}

export interface AgentFilters {
  readonly typeIds: readonly string[];
  readonly specialtyIds: readonly string[];
  readonly agentIds: readonly string[];
}

export const EMPTY_AGENT_FILTERS: AgentFilters = {
  typeIds: [],
  specialtyIds: [],
  agentIds: [],
};

export function agentFilterOptions(catalog: readonly AgentCatalogEntry[]) {
  const unique = (facets: readonly AgentFacet[]) =>
    [...new Map(facets.map((facet) => [facet.id, facet])).values()].sort((a, b) =>
      a.label.localeCompare(b.label),
    );
  return {
    types: unique(catalog.map((agent) => agent.type)),
    specialties: unique(catalog.flatMap((agent) => agent.specialties)),
    agents: unique(catalog.map((agent) => ({ id: agent.id, label: agent.name }))),
  };
}

export function matchesAgentFilters(
  agent: AgentCatalogEntry | undefined,
  filters: AgentFilters,
): boolean {
  return (
    (filters.agentIds.length === 0 ||
      (agent !== undefined && filters.agentIds.includes(agent.id))) &&
    (filters.typeIds.length === 0 ||
      (agent !== undefined && filters.typeIds.includes(agent.type.id))) &&
    (filters.specialtyIds.length === 0 ||
      (agent !== undefined &&
        agent.specialties.some((specialty) => filters.specialtyIds.includes(specialty.id))))
  );
}

export function hasAgentFilters(filters: AgentFilters): boolean {
  return filters.typeIds.length + filters.specialtyIds.length + filters.agentIds.length > 0;
}

/** Whether `/round-tl` opened the thread, so it coordinates a round instead of one issue. */
export function isRoundModeThread(thread: { readonly roleMode?: "round" | undefined }): boolean {
  return thread.roleMode === "round";
}

// Auto's executing child is not the interlocutor of the parent chat.
export function coordinatingAgentId(thread: {
  readonly agentSelection?: { readonly id: string } | null | undefined;
  readonly autoState?:
    | {
        readonly coordinatorAgent?: { readonly id: string } | null | undefined;
        readonly activeAgent: { readonly id: string };
      }
    | null
    | undefined;
}): string | undefined {
  return thread.agentSelection?.id === "ahrena:auto"
    ? (thread.autoState?.coordinatorAgent?.id ?? thread.autoState?.activeAgent.id)
    : thread.agentSelection?.id;
}
