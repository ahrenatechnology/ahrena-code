import {
  AuthSettingsWriteScope,
  MachineAwsSignInError,
  type AuthEnvironmentScope,
  type MachineAwsConnector,
  type MachineAwsSignInAllStarted,
  type MachineAwsSignInEnded,
  type MachineAwsSignInInput,
  type MachineAwsSignInStarted,
} from "@t3tools/contracts";
import { sanitizeAwsConnector, type AwsConnectorView } from "@t3tools/shared/machineAws";
import * as Effect from "effect/Effect";

import type { MachineAwsSessions } from "./MachineAwsSessions.ts";

/** The answer is re-projected like a client re-projects it; the service is trusted, not its shape. */
const connectorOf = (view: AwsConnectorView): Effect.Effect<MachineAwsConnector> => {
  const kept = sanitizeAwsConnector(view, new Map());
  return kept === null
    ? Effect.die("The machine's AWS sessions could not be projected.")
    : Effect.succeed(kept);
};

/**
 * Account id and role name name the machine's accounts: only the app's own settings screen needs
 * them, so a caller without the standard client scope gets each profile's name and region only.
 */
const withoutAccountDetail = (connector: MachineAwsConnector): MachineAwsConnector => ({
  ...connector,
  sessions: connector.sessions.map((session) => ({
    ...session,
    profiles: session.profiles.map(({ name, region }) => ({ name, region })),
  })),
});

const refused = (reason: MachineAwsSignInError["reason"]) =>
  Effect.fail(new MachineAwsSignInError({ reason }));

export interface MachineAwsRpc {
  readonly sessions: (
    scopes: ReadonlyArray<AuthEnvironmentScope>,
  ) => Effect.Effect<MachineAwsConnector>;
  readonly signInStart: (
    input: MachineAwsSignInInput,
  ) => Effect.Effect<MachineAwsSignInStarted, MachineAwsSignInError>;
  readonly signInWait: (
    input: MachineAwsSignInInput,
  ) => Effect.Effect<MachineAwsSignInEnded, MachineAwsSignInError>;
  readonly signInAll: (
    input: MachineAwsSignInInput,
  ) => Effect.Effect<MachineAwsSignInAllStarted, MachineAwsSignInError>;
  readonly signInCancel: (
    input: MachineAwsSignInInput,
  ) => Effect.Effect<MachineAwsSignInEnded, MachineAwsSignInError>;
}

export const make = (service: MachineAwsSessions["Service"]): MachineAwsRpc => ({
  sessions: (scopes) =>
    service.view.pipe(
      Effect.flatMap(connectorOf),
      Effect.map((connector) =>
        scopes.includes(AuthSettingsWriteScope) ? connector : withoutAccountDetail(connector),
      ),
    ),

  signInStart: Effect.fn("MachineAwsRpc.signInStart")(function* (
    input: MachineAwsSignInInput,
  ): Effect.fn.Return<MachineAwsSignInStarted, MachineAwsSignInError> {
    const result = yield* service.signIn(input.session);
    if (result.kind === "refused") return yield* refused(result.reason);
    return { status: result.kind, login: result.login };
  }),

  signInWait: Effect.fn("MachineAwsRpc.signInWait")(function* (
    input: MachineAwsSignInInput,
  ): Effect.fn.Return<MachineAwsSignInEnded, MachineAwsSignInError> {
    yield* service.awaitLogin(input.session);
    const view = yield* service.view;
    const session = view.sessions.find((candidate) => candidate.name === input.session);
    if (session === undefined) return yield* refused("unknown");
    return { login: { ...session.login, deviceCode: null } };
  }),

  signInAll: Effect.fn("MachineAwsRpc.signInAll")(function* (
    input: MachineAwsSignInInput,
  ): Effect.fn.Return<MachineAwsSignInAllStarted, MachineAwsSignInError> {
    const result = yield* service.signInAll(input.session);
    if (result.kind === "refused") return yield* refused(result.reason);
    return { status: result.kind, login: result.login };
  }),

  signInCancel: Effect.fn("MachineAwsRpc.signInCancel")(function* (
    input: MachineAwsSignInInput,
  ): Effect.fn.Return<MachineAwsSignInEnded, MachineAwsSignInError> {
    const result = yield* service.cancelLogin(input.session);
    if (result.kind === "canceled") return { login: result.login };
    return yield* refused(result.kind === "unknown" ? "unknown" : "not-running");
  }),
});
