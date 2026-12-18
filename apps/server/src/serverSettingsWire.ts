import { ServerSettingsError, ServerSettingsFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { currentEnvironmentTraceId } from "./auth/http.ts";

/** A correlation id for a call that has no trace span to borrow one from. */
// A service lookup here would put `SecureRandom` into the requirements of every RPC handler.
// @effect-diagnostics-next-line cryptoRandomUUID:off
const newCorrelationId = (): string => crypto.randomUUID();

/** The cause's `_tag`, else its constructor name: a label that is safe to log, never its text. */
const causeLabel = (cause: unknown): string | undefined => {
  if (cause === undefined || cause === null) return undefined;
  if (typeof cause === "object") {
    if ("_tag" in cause && typeof cause._tag === "string") return cause._tag;
    return cause.constructor?.name;
  }
  return typeof cause;
};

/**
 * Turns a server-side settings failure into what a client may read. The settings path and the
 * cause's tag go to the server log as named fields under a fresh correlation id, and the client
 * receives that id with the operation and the fields a user may read.
 */
const exposeServerSettingsFailure = Effect.fn("ServerSettings.exposeFailure")(function* (
  failure: ServerSettingsFailure,
): Effect.fn.Return<never, ServerSettingsError> {
  // The request's trace id finds both the log entry and the trace; a call with no span gets its own.
  const traceId = yield* currentEnvironmentTraceId;
  const correlationId = traceId === "unavailable" ? newCorrelationId() : traceId;
  yield* Effect.logWarning("server settings failure", {
    correlationId,
    operation: failure.operation,
    settingsPath: failure.settingsPath,
    causeTag: causeLabel(failure.cause),
    providerInstanceId: failure.providerInstanceId,
  });
  return yield* new ServerSettingsError({
    correlationId,
    operation: failure.operation,
    providerInstanceId: failure.providerInstanceId,
    managedSetting: failure.managedSetting,
    managedBy: failure.managedBy,
    providerLabel: failure.providerLabel,
  });
});

const isServerSettingsFailure: (error: unknown) => error is ServerSettingsFailure =
  Schema.is(ServerSettingsFailure);

/** What an RPC may fail with once its `ServerSettingsFailure` has been turned into the wire error. */
type WireErrors<E> = Exclude<E, ServerSettingsFailure> | ServerSettingsError;

/** The RPC boundary for an effect whose errors may include a `ServerSettingsFailure`. */
export const withServerSettingsWireError = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, WireErrors<E>, R> =>
  effect.pipe(
    Effect.catch((error: E): Effect.Effect<never, WireErrors<E>> =>
      isServerSettingsFailure(error)
        ? exposeServerSettingsFailure(error)
        : // The guard has taken every `ServerSettingsFailure` out of `E`.
          Effect.fail(error as Exclude<E, ServerSettingsFailure>),
    ),
  );

/** The RPC boundary for a stream whose errors may include a `ServerSettingsFailure`. */
export const withServerSettingsWireErrorStream = <A, E, R>(
  stream: Stream.Stream<A, E, R>,
): Stream.Stream<A, WireErrors<E>, R> =>
  stream.pipe(
    Stream.catch((error: E): Stream.Stream<never, WireErrors<E>> =>
      isServerSettingsFailure(error)
        ? Stream.fromEffect(exposeServerSettingsFailure(error))
        : Stream.fail(error as Exclude<E, ServerSettingsFailure>),
    ),
  );
