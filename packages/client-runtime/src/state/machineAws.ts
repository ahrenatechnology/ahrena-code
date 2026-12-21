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
 * Trust on first use, kept per environment for the life of the runtime: a device code is shown
 * only when an earlier answer from that environment, without a code, named the same portal for
 * the session. An answer cannot vouch for its own code.
 */
export function createMachineAwsPortals() {
  const byEnvironment = new Map<EnvironmentId, SessionPortals>();
  const of = (environmentId: EnvironmentId) => {
    const known = byEnvironment.get(environmentId);
    if (known !== undefined) return known;
    const created: SessionPortals = new Map();
    byEnvironment.set(environmentId, created);
    return created;
  };
  return {
    /** An environment's sessions answer, re-projected field by field; null when it is no answer. */
    read: (environmentId: EnvironmentId, body: unknown): AwsConnectorView | null =>
      sanitizeAwsConnector(body, of(environmentId)),
    /** A sign-in's login with its code dropped unless it is on the portal learned for the session. */
    judgeLogin: (
      environmentId: EnvironmentId,
      session: string,
      login: MachineAwsLogin,
    ): MachineAwsLogin => {
      const code = login.deviceCode;
      const known = byEnvironment.get(environmentId)?.get(session);
      const trusted =
        code !== null &&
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
  /** Re-projected with `createMachineAwsPortals().read`; null until the environment has answered. */
  readonly connector: AwsConnectorView | null;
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
  const { connector } = input;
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
      signingIn: running,
      signInAvailable: session.loginSupported && connector.cli.deviceCodeSupported && !running,
      deviceCode: session.login.deviceCode,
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

/**
 * Each connected environment's AWS sessions and the sign-in there. The sign-in commands are
 * unscheduled, as a pending one waits on the person for minutes.
 *
 * @public Consumed by the Settings AWS screen, which stacks on this contract.
 */
export function createMachineAwsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | Persistence.EnvironmentCacheStore | R, E>,
) {
  const portals = createMachineAwsPortals();
  const sessions = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:machine-aws:sessions",
    tag: WS_METHODS.machineAwsSessions,
    staleTimeMs: 30_000,
    execute: Effect.fn("MachineAws.sessions")(function* (input) {
      const { target } = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const answer = yield* request(WS_METHODS.machineAwsSessions, input);
      return portals.read(target.environmentId, answer) ?? answer;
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
  };
}
