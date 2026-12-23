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
