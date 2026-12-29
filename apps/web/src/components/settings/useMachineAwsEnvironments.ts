import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import { useContext, useEffect, useRef } from "react";

import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useEnvironments } from "../../state/environments";
import { machineAwsEnvironment } from "../../state/machineAws";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useAtomCommand } from "../../state/use-atom-command";
import type { MachineAwsEnvironmentsSource } from "./machineAwsEnvironments";
import {
  listMachineAwsEnvironments,
  phasesOf,
  reconnectedEnvironments,
} from "./machineAwsEnvironments.logic";
import { LOADING, machineAwsReadAtomFamily } from "./machineAwsRead.logic";

const sessionsAtom = (environmentId: EnvironmentId) =>
  machineAwsEnvironment.sessions({ environmentId, input: {} });

const readAtom = machineAwsReadAtomFamily(sessionsAtom);

const readsAtom = environmentAtomList("web-machine-aws-reads", readAtom);

/** The sign-in commands' failures stay off the console: the screen words them itself. */
const QUIET = { reportFailure: false, reportDefect: false } as const;

const answered = <A, E>(result: AtomCommandResult<A, E>): A => {
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
};

/** Every listed environment's AWS sessions and sign-in, over the machine AWS RPC. */
export function useMachineAwsEnvironments(): MachineAwsEnvironmentsSource {
  const registry = useContext(RegistryContext);
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const listed = listMachineAwsEnvironments(useEnvironments().environments, localEnvironmentId);
  const reads = useAtomValue(
    readsAtom(environmentIdsKey(listed.map((environment) => environment.environmentId))),
  );
  const start = useAtomCommand(machineAwsEnvironment.signIn, QUIET);
  const wait = useAtomCommand(machineAwsEnvironment.waitForSignIn, QUIET);
  const cancel = useAtomCommand(machineAwsEnvironment.cancelSignIn, QUIET);
  const signInAll = useAtomCommand(machineAwsEnvironment.signInAll, QUIET);
  /** Each environment's connection phase at the last commit; only a change from it reads again. */
  const phases = useRef<ReadonlyMap<EnvironmentId, EnvironmentConnectionPhase>>(new Map());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- An environment's connection coming back is external; it is what asks for a new read of its sessions.
  useEffect(() => {
    for (const environmentId of reconnectedEnvironments(phases.current, listed)) {
      registry.refresh(sessionsAtom(environmentId));
    }
    phases.current = phasesOf(listed);
  }, [listed, registry]);

  return {
    macEnvironmentId: localEnvironmentId,
    environments: listed.map((environment, index) => ({
      environmentId: environment.environmentId,
      label: environment.label,
      isLocal: false,
      read: reads[index] ?? LOADING,
      connected: environment.connection.phase === "connected",
    })),
    refresh: (environmentId) => {
      const targets =
        environmentId === undefined
          ? listed.map((environment) => environment.environmentId)
          : [environmentId];
      for (const target of targets) registry.refresh(sessionsAtom(target));
    },
    signIn: async (environmentId, session) =>
      answered(await start({ environmentId, input: { session } })).login,
    waitForSignIn: async (environmentId, session, signal) =>
      answered(await wait({ environmentId, input: { session } }, { signal })).login,
    cancelSignIn: async (environmentId, session) => {
      answered(await cancel({ environmentId, input: { session } }));
    },
    signInAll: async (environmentId, session) =>
      answered(await signInAll({ environmentId, input: { session } })),
  };
}
