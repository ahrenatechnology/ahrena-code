import type {
  EnvironmentId,
  MachineAwsLogin,
  MachineAwsSignInAllStarted,
} from "@t3tools/contracts";

import type { MachineAwsEnvironment } from "./MachineAwsSessions.logic";

/**
 * Where the screen reads each connected environment's AWS sessions and runs the sign-in there. The
 * screen's state is driven against this seam, which `useMachineAwsEnvironments` wires to the machine
 * AWS RPC. A login it returns has been judged already: its code is kept only when its
 * portal is the session's own.
 */
export interface MachineAwsEnvironmentsSource {
  /**
   * In the Environments section's order. An entry's `read` is a new object only when that
   * environment was read again (`refresh` included), however often the array is rebuilt: a new
   * `read` is what opens a wait, so one rebuilt per render polls a failing machine in a loop.
   */
  readonly environments: ReadonlyArray<MachineAwsEnvironment>;
  /** The server the desktop hosts, where sign-in to all renews the Mac's sessions; null without one. */
  readonly macEnvironmentId?: EnvironmentId | null;
  /** Reads one environment again, or every environment when none is named. */
  readonly refresh: (environmentId?: EnvironmentId) => void;
  /** Starts the sign-in on that environment; rejects when the machine refuses it. */
  readonly signIn: (environmentId: EnvironmentId, session: string) => Promise<MachineAwsLogin>;
  /**
   * Resolves with the login's last state once the sign-in ends. It is a request the machine holds
   * open, so it rejects when `signal` aborts, which interrupts the RPC; the
   * screen aborts it when the row's run is replaced or canceled and when the page goes away.
   */
  readonly waitForSignIn: (
    environmentId: EnvironmentId,
    session: string,
    signal: AbortSignal,
  ) => Promise<MachineAwsLogin>;
  readonly cancelSignIn: (environmentId: EnvironmentId, session: string) => Promise<void>;
  /**
   * Renews the session on that environment, silently when it can; a `started` answer carries the
   * device-code sign-in to follow like `signIn`'s. Rejects when the machine refuses it.
   */
  readonly signInAll: (
    environmentId: EnvironmentId,
    session: string,
  ) => Promise<MachineAwsSignInAllStarted>;
}
