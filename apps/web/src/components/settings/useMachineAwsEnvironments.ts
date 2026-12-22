import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useContext } from "react";

import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useEnvironments } from "../../state/environments";
import { machineAwsEnvironment } from "../../state/machineAws";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useAtomCommand } from "../../state/use-atom-command";
import type { MachineAwsEnvironmentsSource } from "./machineAwsEnvironments";
import type { MachineAwsRead } from "./MachineAwsSessions.logic";

const LOADING: MachineAwsRead = { status: "loading" };

const sessionsAtom = (environmentId: EnvironmentId) =>
  machineAwsEnvironment.sessions({ environmentId, input: {} });

/**
 * One environment's read: a new object each time the machine answers or fails, and the same one
 * while a re-read is in flight, so only a real read can open a sign-in wait.
 */
const readAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): MachineAwsRead => {
    const result = get(sessionsAtom(environmentId));
    const previous = Option.getOrUndefined(get.self<MachineAwsRead>());
    if (result._tag === "Success") {
      if (result.waiting && previous !== undefined && previous.status !== "unreadable") {
        return previous;
      }
      return { status: "ready", connector: result.value };
    }
    // A failed machine that is being asked again reads as loading until it answers.
    if (result._tag === "Initial" || result.waiting) return LOADING;
    return { status: "unreadable" };
  }),
);

const readsAtom = environmentAtomList("web-machine-aws-reads", readAtom);

/** The sign-in commands' failures stay off the console: the screen words them itself. */
const QUIET = { reportFailure: false, reportDefect: false } as const;

const answered = <A, E>(result: AtomCommandResult<A, E>): A => {
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
};

/**
 * Every enabled environment's AWS sessions and sign-in, over the machine AWS RPC. The environment
 * on this computer is left out: its sessions are the Mac's, which the desktop lists.
 */
export function useMachineAwsEnvironments(): MachineAwsEnvironmentsSource {
  const registry = useContext(RegistryContext);
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const listed = orderPinnedEnvironmentsFirst(
    useEnvironments().environments.filter(
      (environment) =>
        environment.environmentId !== localEnvironmentId &&
        environment.entry.enabled &&
        environment.connection.phase !== "unsupported",
    ),
    (environment) => environment.pinned,
  );
  const reads = useAtomValue(
    readsAtom(environmentIdsKey(listed.map((environment) => environment.environmentId))),
  );
  const start = useAtomCommand(machineAwsEnvironment.signIn, QUIET);
  const wait = useAtomCommand(machineAwsEnvironment.waitForSignIn, QUIET);
  const cancel = useAtomCommand(machineAwsEnvironment.cancelSignIn, QUIET);

  return {
    environments: listed.map((environment, index) => ({
      environmentId: environment.environmentId,
      label: environment.label,
      isLocal: false,
      read: reads[index] ?? LOADING,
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
  };
}
