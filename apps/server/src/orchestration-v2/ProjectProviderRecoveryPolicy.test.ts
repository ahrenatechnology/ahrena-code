import { describe, expect, it } from "vite-plus/test";
import {
  EnvironmentId,
  ProjectId,
  ProjectProviderPolicy,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  decideProjectProviderRecovery,
  type ProjectProviderRecoveryInput,
} from "./ProjectProviderRecoveryPolicy.ts";

const team = { instanceId: ProviderInstanceId.make("ahrena-team"), model: "test-model" };
const ultra = { instanceId: ProviderInstanceId.make("ahrena-ultra"), model: "test-model" };
const codex = { instanceId: ProviderInstanceId.make("ahrena-codex"), model: "test-model" };
const barte = { instanceId: ProviderInstanceId.make("barte-team"), model: "test-model" };

function fixture(): ProjectProviderRecoveryInput & { policy: ProjectProviderPolicy } {
  const environmentId = EnvironmentId.make("environment-1");
  const projectId = ProjectId.make("project-ahrena");
  return {
    environmentId,
    projectId,
    labsEnabled: true,
    policy: {
      environmentId,
      projectId,
      revision: 3,
      enabled: true,
      targets: [team, ultra, codex],
      triggers: ["subscription_quota", "transient_failure"],
      maxSwitches: 2,
      billingMode: "subscription_only",
    },
    reason: "subscription_quota",
    nowMs: 100,
    recovery: {
      policyRevision: 3,
      sourceInstanceId: team.instanceId,
      sourceQuotaBucket: "team-bucket",
      visitedInstanceIds: [],
      switchCount: 0,
      deadlineAtMs: 200,
      stopReason: "none",
      sourceStopped: true,
      delivery: "settled",
    },
    candidates: [barte, codex, ultra].map((selection) => ({
      selection,
      subscriptionEligibility: "confirmed",
      quotaBucket: `${selection.instanceId}-bucket`,
      transition: { type: "restart_and_resume" },
      handoffAuthorized: false,
      availableAfterMs: 0,
    })),
  };
}

describe("project provider recovery", () => {
  it("uses project priority instead of discovery order and never selects another project's account", () => {
    const input = fixture();
    expect(decideProjectProviderRecovery(input)).toMatchObject({
      type: "switch",
      selection: ultra,
    });
    expect(decideProjectProviderRecovery({ ...input, candidates: [input.candidates[0]!] })).toEqual(
      {
        type: "blocked",
        reason: "no_eligible_target",
      },
    );
    for (const scope of [
      { projectId: ProjectId.make("project-barte") },
      { environmentId: EnvironmentId.make("environment-2") },
    ]) {
      expect(decideProjectProviderRecovery({ ...input, ...scope })).toEqual({
        type: "blocked",
        reason: "scope_changed",
      });
    }
  });

  it("requires explicit enablement and rejects a recovery under a changed policy", () => {
    const input = fixture();
    const { labsEnabled: _labsEnabled, ...withoutLabs } = input;
    expect(decideProjectProviderRecovery(withoutLabs)).toEqual({ type: "disabled" });
    expect(decideProjectProviderRecovery({ ...input, labsEnabled: false })).toEqual({
      type: "disabled",
    });
    const { enabled: _enabled, ...disabledByDefault } = input.policy;
    for (const policy of [null, { ...input.policy, enabled: false }, disabledByDefault]) {
      expect(decideProjectProviderRecovery({ ...input, policy })).toEqual({ type: "disabled" });
    }
    expect(
      decideProjectProviderRecovery({ ...input, policy: { ...input.policy, revision: 4 } }),
    ).toEqual({
      type: "blocked",
      reason: "policy_changed",
    });
  });

  it("keeps context, authentication and unknown failures out of automatic recovery", () => {
    const input = fixture();
    for (const reason of ["context_limit", "authentication_required", "unknown"] as const) {
      expect(decideProjectProviderRecovery({ ...input, reason })).toEqual({
        type: "blocked",
        reason,
      });
    }
    expect(
      decideProjectProviderRecovery({
        ...input,
        policy: { ...input.policy, triggers: ["transient_failure"] },
      }),
    ).toEqual({ type: "blocked", reason: "trigger_disabled" });
    expect(
      decideProjectProviderRecovery({
        ...input,
        reason: "transient_failure",
        policy: { ...input.policy, triggers: ["subscription_quota"] },
      }),
    ).toEqual({ type: "blocked", reason: "trigger_disabled" });
  });

  it("cannot recover after Stop, refusal, uncertain delivery or before the source stops", () => {
    const input = fixture();
    for (const stopReason of ["cancelled", "declined"] as const) {
      expect(
        decideProjectProviderRecovery({
          ...input,
          recovery: { ...input.recovery, stopReason },
        }),
      ).toEqual({ type: "blocked", reason: stopReason });
    }
    expect(
      decideProjectProviderRecovery({
        ...input,
        recovery: { ...input.recovery, delivery: "uncertain" },
      }),
    ).toEqual({ type: "blocked", reason: "delivery_uncertain" });
    expect(
      decideProjectProviderRecovery({
        ...input,
        recovery: { ...input.recovery, sourceStopped: false },
      }),
    ).toEqual({ type: "blocked", reason: "source_not_stopped" });
  });

  it("does not revisit an account or reset the attempt budget after recovery", () => {
    const input = fixture();
    const recovery = { ...input.recovery, visitedInstanceIds: [ultra.instanceId], switchCount: 1 };
    expect(decideProjectProviderRecovery({ ...input, recovery })).toMatchObject({
      type: "switch",
      selection: codex,
    });
    for (const exhausted of [
      { ...recovery, switchCount: 2 },
      { ...recovery, visitedInstanceIds: [ultra.instanceId, codex.instanceId], switchCount: 0 },
      { ...recovery, deadlineAtMs: input.nowMs },
    ]) {
      expect(decideProjectProviderRecovery({ ...input, recovery: exhausted })).toEqual({
        type: "blocked",
        reason: "budget_exhausted",
      });
    }
  });

  it("requires independent quota for quota failures but not for transient failures", () => {
    const input = fixture();
    for (const quotaBucket of [null, input.recovery.sourceQuotaBucket]) {
      const candidates = input.candidates.map((candidate) => ({ ...candidate, quotaBucket }));
      expect(decideProjectProviderRecovery({ ...input, candidates })).toEqual({
        type: "blocked",
        reason: "no_eligible_target",
      });
      expect(
        decideProjectProviderRecovery({ ...input, candidates, reason: "transient_failure" }),
      ).toMatchObject({ type: "switch", selection: ultra });
    }
  });

  it("requires confirmed subscription eligibility and respects cooldown and capabilities", () => {
    const input = fixture();
    for (const change of [
      { subscriptionEligibility: "unconfirmed" as const },
      { subscriptionEligibility: "unavailable" as const },
      { availableAfterMs: 101 },
      { transition: { type: "reject" as const, reason: "unsupported permissions" } },
    ]) {
      expect(
        decideProjectProviderRecovery({
          ...input,
          candidates: input.candidates.map((candidate) => ({ ...candidate, ...change })),
        }),
      ).toEqual({ type: "blocked", reason: "no_eligible_target" });
    }
  });

  it("does not authorize a context handoff through the project switch policy alone", () => {
    const input = fixture();
    const candidates = input.candidates.map((candidate) => ({
      ...candidate,
      transition: { type: "create_with_handoff" as const },
    }));
    expect(decideProjectProviderRecovery({ ...input, candidates })).toEqual({
      type: "blocked",
      reason: "no_eligible_target",
    });
    expect(
      decideProjectProviderRecovery({
        ...input,
        policy: { ...input.policy!, allowPortableHistory: true },
        candidates: candidates.map((candidate) => ({ ...candidate, handoffAuthorized: true })),
      }),
    ).toMatchObject({ type: "switch", selection: ultra });
  });

  it("does not use portable history permission to recover context exhaustion", () => {
    const input = fixture();
    expect(
      decideProjectProviderRecovery({
        ...input,
        reason: "context_limit",
        policy: { ...input.policy!, allowPortableHistory: true },
        candidates: input.candidates.map((candidate) => ({
          ...candidate,
          transition: { type: "create_with_handoff" as const },
          handoffAuthorized: true,
        })),
      }),
    ).toEqual({ type: "blocked", reason: "context_limit" });
  });

  it("does not use eligibility checked for another model", () => {
    const input = fixture();
    expect(
      decideProjectProviderRecovery({
        ...input,
        candidates: input.candidates.map((candidate) => ({
          ...candidate,
          selection: { ...candidate.selection, model: "different-model" },
        })),
      }),
    ).toEqual({ type: "blocked", reason: "no_eligible_target" });
  });

  it("rejects duplicate account entries even with different model selections", () => {
    const input = fixture();
    const decode = Schema.decodeUnknownSync(ProjectProviderPolicy);
    expect(() =>
      decode({ ...input.policy, targets: [ultra, { ...ultra, model: "another-model" }] }),
    ).toThrow();
  });
});
