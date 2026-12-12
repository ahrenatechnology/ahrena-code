import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ProjectProviderPolicy,
  ProjectProviderRecoveryReason,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";

import type { ProviderSessionTransition } from "./ProviderSessionTransitionPolicy.ts";

export interface ProjectProviderRecoveryInput {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly policy: ProjectProviderPolicy | null;
  readonly labsEnabled?: boolean;
  readonly reason: ProjectProviderRecoveryReason;
  readonly nowMs: number;
  readonly recovery: {
    readonly policyRevision: number;
    readonly sourceInstanceId: ProviderInstanceId;
    readonly sourceQuotaBucket: string | null;
    readonly visitedInstanceIds: ReadonlyArray<ProviderInstanceId>;
    readonly switchCount: number;
    readonly deadlineAtMs: number;
    readonly stopReason: "none" | "cancelled" | "declined";
    readonly sourceStopped: boolean;
    readonly delivery: "not_sent" | "settled" | "uncertain";
  };
  readonly candidates: ReadonlyArray<{
    readonly selection: ModelSelection;
    // Confirmed includes fresh auth/quota evidence and no API or extra-credit billing.
    readonly subscriptionEligibility: "confirmed" | "unconfirmed" | "unavailable";
    readonly quotaBucket: string | null;
    readonly transition: ProviderSessionTransition;
    readonly handoffAuthorized: boolean;
    readonly availableAfterMs: number;
  }>;
}

export type ProjectProviderRecoveryDecision =
  | { readonly type: "disabled" }
  | {
      readonly type: "blocked";
      readonly reason:
        | "cancelled"
        | "declined"
        | "scope_changed"
        | "policy_changed"
        | "context_limit"
        | "authentication_required"
        | "unknown"
        | "trigger_disabled"
        | "source_not_stopped"
        | "delivery_uncertain"
        | "budget_exhausted"
        | "no_eligible_target";
    }
  | {
      readonly type: "switch";
      readonly selection: ModelSelection;
      readonly transition: Exclude<ProviderSessionTransition, { readonly type: "reject" }>;
      readonly policyRevision: number;
    };

// A plan only: the dispatcher must revalidate persisted cancellation and policy before execution.
export function decideProjectProviderRecovery(
  input: ProjectProviderRecoveryInput,
): ProjectProviderRecoveryDecision {
  const { policy, recovery } = input;
  if (recovery.stopReason !== "none") return { type: "blocked", reason: recovery.stopReason };
  if (input.labsEnabled !== true || policy?.enabled !== true) return { type: "disabled" };
  if (policy.environmentId !== input.environmentId || policy.projectId !== input.projectId) {
    return { type: "blocked", reason: "scope_changed" };
  }
  if (policy.revision !== recovery.policyRevision) {
    return { type: "blocked", reason: "policy_changed" };
  }
  if (
    input.reason === "context_limit" ||
    input.reason === "authentication_required" ||
    input.reason === "unknown"
  ) {
    return { type: "blocked", reason: input.reason };
  }
  if (!policy.triggers.includes(input.reason))
    return { type: "blocked", reason: "trigger_disabled" };
  if (!recovery.sourceStopped) return { type: "blocked", reason: "source_not_stopped" };
  if (recovery.delivery === "uncertain") return { type: "blocked", reason: "delivery_uncertain" };
  if (
    !Number.isFinite(input.nowMs) ||
    !Number.isFinite(recovery.deadlineAtMs) ||
    input.nowMs >= recovery.deadlineAtMs ||
    !Number.isInteger(recovery.switchCount) ||
    recovery.switchCount < 0 ||
    recovery.switchCount >= Math.min(policy.maxSwitches, 2) ||
    recovery.visitedInstanceIds.length >= Math.min(policy.maxSwitches, 2)
  ) {
    return { type: "blocked", reason: "budget_exhausted" };
  }

  for (const selection of policy.targets) {
    if (
      selection.instanceId === recovery.sourceInstanceId ||
      recovery.visitedInstanceIds.includes(selection.instanceId)
    )
      continue;
    const candidates = input.candidates.filter((candidate) =>
      modelSelectionsEqual(candidate.selection, selection),
    );
    if (candidates.length !== 1) continue;
    const candidate = candidates[0]!;
    if (
      candidate.subscriptionEligibility !== "confirmed" ||
      !Number.isFinite(candidate.availableAfterMs) ||
      candidate.availableAfterMs > input.nowMs ||
      candidate.transition.type === "reject" ||
      (candidate.transition.type === "create_with_handoff" &&
        (!candidate.handoffAuthorized || policy.allowPortableHistory !== true))
    )
      continue;
    if (
      input.reason === "subscription_quota" &&
      (!recovery.sourceQuotaBucket ||
        !candidate.quotaBucket ||
        recovery.sourceQuotaBucket === candidate.quotaBucket)
    )
      continue;
    return {
      type: "switch",
      selection,
      transition: candidate.transition,
      policyRevision: policy.revision,
    };
  }
  return { type: "blocked", reason: "no_eligible_target" };
}
