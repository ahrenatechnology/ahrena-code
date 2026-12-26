import type { NoCanonicalFit, OrchestrationV2Subagent } from "@t3tools/contracts";
import type * as DateTime from "effect/DateTime";

const MISSING_DECISION =
  "Delegation needs an agentSelection or a noCanonicalFit decision. Choose the specialist card that fits, or record noCanonicalFit naming the competence and why no card covers it.";
const CONTRADICTORY_DECISION =
  "agentSelection and noCanonicalFit contradict each other. Keep agentSelection if that card fits; otherwise drop it and keep noCanonicalFit.";

export type DelegationResolution =
  | { readonly kind: "canonical" }
  | { readonly kind: "plain" }
  | { readonly kind: "ad_hoc" }
  | { readonly kind: "refused"; readonly reason: string };

export interface RepeatedCompetence {
  readonly key: string;
  readonly competence: string;
  readonly count: number;
  readonly lastUsedAt: DateTime.Utc;
}

/** Whether a delegation runs a specialist, an ad hoc child or, from another caller, a plain one. */
export function resolveDelegation(input: {
  readonly auto: boolean;
  readonly agentSelection?: { readonly id: string } | null | undefined;
  readonly noCanonicalFit?: NoCanonicalFit | null | undefined;
}): DelegationResolution {
  const selected = input.agentSelection != null;
  const decided = input.noCanonicalFit != null;
  if (!input.auto) return { kind: selected ? "canonical" : "plain" };
  if (selected && decided) return { kind: "refused", reason: CONTRADICTORY_DECISION };
  if (selected) return { kind: "canonical" };
  if (decided) return { kind: "ad_hoc" };
  return { kind: "refused", reason: MISSING_DECISION };
}

/** The key under which two spellings of a competence count as the same one. */
export function competenceKey(competence: string): string {
  return competence
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Competences two or more ad hoc tasks needed, most used first, each spelled as last used. */
export function repeatedCompetences(
  tasks: ReadonlyArray<Pick<OrchestrationV2Subagent, "noCanonicalFit" | "startedAt" | "updatedAt">>,
): ReadonlyArray<RepeatedCompetence> {
  const used = tasks
    .flatMap((task) =>
      task.noCanonicalFit === undefined
        ? []
        : [
            {
              competence: task.noCanonicalFit.competence,
              usedAt: task.startedAt ?? task.updatedAt,
            },
          ],
    )
    .toSorted((left, right) => right.usedAt.epochMilliseconds - left.usedAt.epochMilliseconds);
  return [...Map.groupBy(used, (use) => competenceKey(use.competence))]
    .flatMap(([key, uses]) => {
      const [latest] = uses;
      return latest === undefined || uses.length < 2
        ? []
        : [{ key, competence: latest.competence, count: uses.length, lastUsedAt: latest.usedAt }];
    })
    .toSorted((left, right) => right.count - left.count);
}
