import {
  WS_METHODS,
  type DesktopAwsState,
  type EnvironmentId,
  type MachineAwsLogin,
  type MachineAwsRow,
} from "@t3tools/contracts";
import {
  acceptVerificationUri,
  deviceCodeOnSessionPortal,
  sanitizeAwsConnector,
  type AwsConnectorView,
  type SessionPortals,
} from "@t3tools/shared/machineAws";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as Persistence from "../platform/persistence.ts";
import { request, requestGuarded } from "../rpc/client.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/**
 * Trust on first use, kept per environment for the life of the runtime: a sign-in's device code is
 * shown only when an earlier `sessions` answer from that environment named the same portal for the
 * session. An answer cannot vouch for its own code.
 */
export interface MachineAwsPortals {
  readonly read: (environmentId: EnvironmentId, body: unknown) => AwsConnectorView | null;
  /** `read` as a query step: an answer that cannot be projected is a defect, never passed on raw. */
  readonly project: (
    environmentId: EnvironmentId,
    body: unknown,
  ) => Effect.Effect<AwsConnectorView>;
  readonly judgeLogin: (
    environmentId: EnvironmentId,
    session: string,
    login: MachineAwsLogin,
  ) => MachineAwsLogin;
}

export function createMachineAwsPortals(): MachineAwsPortals {
  const byEnvironment = new Map<EnvironmentId, SessionPortals>();
  const of = (environmentId: EnvironmentId) => {
    const known = byEnvironment.get(environmentId);
    if (known !== undefined) return known;
    const created: SessionPortals = new Map();
    byEnvironment.set(environmentId, created);
    return created;
  };
  const read: MachineAwsPortals["read"] = (environmentId, body) =>
    sanitizeAwsConnector(body, of(environmentId));
  return {
    read,
    project: (environmentId, body) => {
      const view = read(environmentId, body);
      return view === null
        ? Effect.die("The environment's AWS sessions answer could not be projected.")
        : Effect.succeed(view);
    },
    judgeLogin: (environmentId, session, login) => {
      const code = login.deviceCode;
      const known = byEnvironment.get(environmentId)?.get(session);
      const trusted =
        code !== null &&
        acceptVerificationUri(code.verificationUri) !== null &&
        known !== undefined &&
        deviceCodeOnSessionPortal(code.verificationUri, known.startUrlHost, known.region);
      return trusted ? login : { ...login, deviceCode: null };
    },
  };
}

export interface MachineAwsEnvironmentInput {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** The server the desktop itself hosts: its sessions are the Mac's, listed from the desktop. */
  readonly isLocal: boolean;
  readonly connector: AwsConnectorView | null;
  /**
   * Each session's latest sign-in command answer, judged with `judgeLogin`: the row's code comes
   * from here, as a `sessions` answer carries none.
   */
  readonly signIns?: ReadonlyMap<string, MachineAwsLogin>;
}

const MAC_STATE = {
  valid: "valid",
  expired: "expired",
  "signed-out": "never",
  "signing-in": "unknown",
} as const;

const macRows = (state: DesktopAwsState): ReadonlyArray<MachineAwsRow> =>
  state.sessions.map((entry) => {
    const flow = state.flow?.sessionId === entry.id ? state.flow : null;
    const signingIn = entry.status === "signing-in" || flow !== null;
    const code = flow?.deviceCode ?? null;
    const noCli = [state.problem, entry.problem].some(
      (problem) => problem === "cli-missing" || problem === "cli-unsupported",
    );
    return {
      machine: { kind: "local", environmentId: null, label: null },
      name: entry.id,
      state: MAC_STATE[entry.status],
      expiresAt: entry.expiresAt,
      ...(entry.refreshable === undefined ? {} : { refreshable: entry.refreshable }),
      signingIn,
      signInAvailable: state.status !== "disabled" && !signingIn && !noCli,
      deviceCode:
        code !== null && acceptVerificationUri(code.verificationUri) !== null
          ? {
              verificationUri: code.verificationUri,
              userCode: code.userCode,
              expiresAt: code.expiresAt,
            }
          : null,
    };
  });

const environmentRows = (input: MachineAwsEnvironmentInput): ReadonlyArray<MachineAwsRow> => {
  const { connector, signIns } = input;
  if (input.isLocal || connector === null) return [];
  return connector.sessions.map((session) => {
    const running = session.login.state === "running";
    return {
      machine: {
        kind: "environment",
        environmentId: input.environmentId,
        label: input.label.slice(0, 128),
      },
      name: session.name,
      state: session.state,
      expiresAt: session.expiresAt,
      ...(session.refreshable === undefined ? {} : { refreshable: session.refreshable }),
      signingIn: running,
      signInAvailable: session.loginSupported && connector.cli.deviceCodeSupported && !running,
      deviceCode: running ? (signIns?.get(session.name)?.deviceCode ?? null) : null,
    };
  });
};

/**
 * One row per session on every machine the person can sign in on: the Mac's, from the desktop,
 * then each connected environment's. The environment the desktop hosts is left out, as the Mac's
 * sessions are already listed.
 */
export function aggregateMachineAwsSessions(input: {
  readonly local: DesktopAwsState | null;
  readonly environments: ReadonlyArray<MachineAwsEnvironmentInput>;
}): ReadonlyArray<MachineAwsRow> {
  return [
    ...(input.local === null ? [] : macRows(input.local)),
    ...input.environments.flatMap(environmentRows),
  ];
}

type MachineAwsRuntime<R, E> = Atom.AtomRuntime<
  EnvironmentRegistry | Persistence.EnvironmentCacheStore | R,
  E
>;

export interface MachineAwsEnvironmentAtoms<R, E> {
  readonly sessions: ReturnType<
    typeof createEnvironmentRpcQueryAtomFamily<
      EnvironmentRegistry | Persistence.EnvironmentCacheStore | R,
      E,
      typeof WS_METHODS.machineAwsSessions
    >
  >;
  readonly portals: MachineAwsPortals;
  readonly signIn: MachineAwsSignInCommand<R, E, typeof WS_METHODS.machineAwsSignInStart>;
  readonly waitForSignIn: MachineAwsSignInCommand<R, E, typeof WS_METHODS.machineAwsSignInWait>;
  readonly cancelSignIn: MachineAwsSignInCommand<R, E, typeof WS_METHODS.machineAwsSignInCancel>;
  readonly signInAll: MachineAwsSignInCommand<R, E, typeof WS_METHODS.machineAwsSignInAll>;
}

type MachineAwsSignInCommand<
  R,
  E,
  TTag extends
    | typeof WS_METHODS.machineAwsSignInStart
    | typeof WS_METHODS.machineAwsSignInWait
    | typeof WS_METHODS.machineAwsSignInCancel
    | typeof WS_METHODS.machineAwsSignInAll,
> = ReturnType<
  typeof createEnvironmentRpcCommand<
    EnvironmentRegistry | Persistence.EnvironmentCacheStore | R,
    E,
    TTag
  >
>;

/**
 * The sign-in commands are unscheduled, as a pending one waits on the person for minutes.
 *
 * @public Consumed by the Settings AWS screen, which stacks on this contract.
 */
export function createMachineAwsEnvironmentAtoms<R, E>(
  runtime: MachineAwsRuntime<R, E>,
): MachineAwsEnvironmentAtoms<R, E> {
  const portals = createMachineAwsPortals();
  const sessions = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:machine-aws:sessions",
    tag: WS_METHODS.machineAwsSessions,
    staleTimeMs: 30_000,
    execute: Effect.fn("MachineAws.sessions")(function* (input) {
      const { target } = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const answer = yield* request(WS_METHODS.machineAwsSessions, input);
      return yield* portals.project(target.environmentId, answer);
    }),
  });
  const refresh = (environmentId: Parameters<typeof sessions>[0]["environmentId"]) =>
    sessions({ environmentId, input: {} });
  return {
    sessions,
    portals,
    signIn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:machine-aws:sign-in-start",
      tag: WS_METHODS.machineAwsSignInStart,
      execute: (input, _registry, environmentId) =>
        requestGuarded(WS_METHODS.machineAwsSignInStart, input).pipe(
          Effect.map((started) => ({
            ...started,
            login: portals.judgeLogin(environmentId, input.session, started.login),
          })),
        ),
      onSettled: (target, registry) =>
        Effect.sync(() => registry.refresh(refresh(target.environmentId))),
    }),
    waitForSignIn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:machine-aws:sign-in-wait",
      tag: WS_METHODS.machineAwsSignInWait,
      execute: (input, _registry, environmentId) =>
        requestGuarded(WS_METHODS.machineAwsSignInWait, input).pipe(
          Effect.map(({ login }) => ({
            login: portals.judgeLogin(environmentId, input.session, login),
          })),
        ),
      onSettled: (target, registry) =>
        Effect.sync(() => registry.refresh(refresh(target.environmentId))),
    }),
    cancelSignIn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:machine-aws:sign-in-cancel",
      tag: WS_METHODS.machineAwsSignInCancel,
      execute: (input, _registry, environmentId) =>
        requestGuarded(WS_METHODS.machineAwsSignInCancel, input).pipe(
          Effect.map(({ login }) => ({
            login: portals.judgeLogin(environmentId, input.session, login),
          })),
        ),
      onSettled: (target, registry) =>
        Effect.sync(() => registry.refresh(refresh(target.environmentId))),
    }),
    signInAll: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:machine-aws:sign-in-all",
      tag: WS_METHODS.machineAwsSignInAll,
      execute: (input, _registry, environmentId) =>
        requestGuarded(WS_METHODS.machineAwsSignInAll, input).pipe(
          Effect.map((started) => ({
            ...started,
            login: portals.judgeLogin(environmentId, input.session, started.login),
          })),
        ),
      onSettled: (target, registry) =>
        Effect.sync(() => registry.refresh(refresh(target.environmentId))),
    }),
  };
}
