import * as Schema from "effect/Schema";

import { EnvironmentId, NonNegativeInt, ProjectId } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const ProjectProviderRecoveryReason = Schema.Literals([
  "subscription_quota",
  "transient_failure",
  "context_limit",
  "authentication_required",
  "unknown",
]);
export type ProjectProviderRecoveryReason = typeof ProjectProviderRecoveryReason.Type;

export const ProjectProviderPolicy = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  revision: NonNegativeInt,
  enabled: Schema.optionalKey(Schema.Boolean),
  /** Explicit opt-in to local portable history during provider recovery; absent means false. */
  allowPortableHistory: Schema.optionalKey(Schema.Boolean),
  targets: Schema.Array(ModelSelection).check(
    Schema.isMaxLength(16),
    Schema.makeFilter(
      (targets) => new Set(targets.map((target) => target.instanceId)).size === targets.length,
      { message: "Each provider instance may appear only once in a project policy." },
    ),
  ),
  triggers: Schema.Array(Schema.Literals(["subscription_quota", "transient_failure"])),
  maxSwitches: NonNegativeInt.check(Schema.isLessThanOrEqualTo(2)),
  billingMode: Schema.Literal("subscription_only"),
});
export type ProjectProviderPolicy = typeof ProjectProviderPolicy.Type;

export const ProjectProviderPolicies = Schema.Record(ProjectId, ProjectProviderPolicy).check(
  Schema.makeFilter(
    (entries) => Object.entries(entries).every(([id, policy]) => policy.projectId === id),
    { message: "A provider policy must belong to the project that stores it." },
  ),
);

export const ProjectProviderPoliciesPatch = Schema.Record(
  ProjectId,
  Schema.NullOr(ProjectProviderPolicy),
).check(
  Schema.makeFilter(
    (entries) =>
      Object.entries(entries).every(([id, policy]) => policy === null || policy.projectId === id),
    { message: "A provider policy must belong to the project that stores it." },
  ),
);
