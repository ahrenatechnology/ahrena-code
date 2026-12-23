import type { EnvironmentId } from "@t3tools/contracts";
import type { AwsConnectorView } from "@t3tools/shared/machineAws";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import type { MachineAwsRead } from "./MachineAwsSessions.logic";

export const LOADING: MachineAwsRead = { status: "loading" };

/**
 * One environment's read: a new object each time the machine answers or fails, and the same one
 * while a re-read is in flight, so only a real read can open a sign-in wait.
 */
export function machineAwsReadAtomFamily<E>(
  sessionsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AwsConnectorView, E>>,
): (environmentId: EnvironmentId) => Atom.Atom<MachineAwsRead> {
  return Atom.family((environmentId: EnvironmentId) =>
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
}
