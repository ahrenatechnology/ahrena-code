import {
  resolveProjectProviderInstanceEnabled,
  type ProjectId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";

/** A project policy is local to its hosting environment; missing identity fails closed. */
export const makeProjectProviderAccess = Effect.gen(function* () {
  const identity = yield* Effect.serviceOption(ServerEnvironmentIdentity);
  return (
    settings: Parameters<typeof resolveProjectProviderInstanceEnabled>[0],
    projectId: ProjectId,
    instanceId: ProviderInstanceId,
  ) =>
    Effect.gen(function* () {
      if (!resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)) return false;
      const policy = settings.projectProviderPolicies?.[projectId];
      if (!settings.projectProviderRecoveryEnabled || policy?.enabled !== true) return true;
      if (Option.isNone(identity)) return false;
      return policy.environmentId === (yield* identity.value.getEnvironmentId);
    });
});
