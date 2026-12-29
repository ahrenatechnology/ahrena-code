import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import type { EnvironmentId } from "@t3tools/contracts";

interface ListableEnvironment {
  readonly environmentId: EnvironmentId;
  readonly pinned: boolean;
  readonly entry: { readonly enabled: boolean };
  readonly connection: { readonly phase: EnvironmentConnectionPhase };
}

/**
 * The environments the screen reads over the machine AWS RPC. The one on this computer is left
 * out: its sessions are the Mac's, which the desktop lists.
 */
export function listMachineAwsEnvironments<T extends ListableEnvironment>(
  environments: ReadonlyArray<T>,
  localEnvironmentId: EnvironmentId | null,
): ReadonlyArray<T> {
  return orderPinnedEnvironmentsFirst(
    environments.filter(
      (environment) =>
        environment.environmentId !== localEnvironmentId &&
        environment.entry.enabled &&
        environment.connection.phase !== "unsupported",
    ),
    (environment) => environment.pinned,
  );
}

interface PhasedEnvironment {
  readonly environmentId: EnvironmentId;
  readonly connection: { readonly phase: EnvironmentConnectionPhase };
}

export function phasesOf(
  environments: ReadonlyArray<PhasedEnvironment>,
): ReadonlyMap<EnvironmentId, EnvironmentConnectionPhase> {
  return new Map(
    environments.map((environment) => [environment.environmentId, environment.connection.phase]),
  );
}

/**
 * The environments whose connection came back since `previous`: their AWS sessions were read while
 * they were away, so they read as unreadable until read again. One seen for the first time is not one.
 */
export function reconnectedEnvironments(
  previous: ReadonlyMap<EnvironmentId, EnvironmentConnectionPhase>,
  environments: ReadonlyArray<PhasedEnvironment>,
): ReadonlyArray<EnvironmentId> {
  return environments.flatMap((environment) => {
    const before = previous.get(environment.environmentId);
    return before !== undefined &&
      before !== "connected" &&
      environment.connection.phase === "connected"
      ? [environment.environmentId]
      : [];
  });
}
