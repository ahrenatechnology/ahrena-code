import {
  MachineAwsSignInError,
  type MachineAwsConnector,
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

const refused = (reason: MachineAwsSignInError["reason"]) =>
  Effect.fail(new MachineAwsSignInError({ reason }));

export interface MachineAwsRpc {
  readonly sessions: Effect.Effect<MachineAwsConnector>;
  readonly signInStart: (
    input: MachineAwsSignInInput,
  ) => Effect.Effect<MachineAwsSignInStarted, MachineAwsSignInError>;
  readonly signInWait: (
    input: MachineAwsSignInInput,
  ) => Effect.Effect<MachineAwsSignInEnded, MachineAwsSignInError>;
  readonly signInCancel: (
    input: MachineAwsSignInInput,
  ) => Effect.Effect<MachineAwsSignInEnded, MachineAwsSignInError>;
}

export const make = (service: MachineAwsSessions["Service"]): MachineAwsRpc => ({
  sessions: service.view.pipe(Effect.flatMap(connectorOf)),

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

  signInCancel: Effect.fn("MachineAwsRpc.signInCancel")(function* (
    input: MachineAwsSignInInput,
  ): Effect.fn.Return<MachineAwsSignInEnded, MachineAwsSignInError> {
    const result = yield* service.cancelLogin(input.session);
    if (result.kind === "canceled") return { login: result.login };
    return yield* refused(result.kind === "unknown" ? "unknown" : "not-running");
  }),
});
