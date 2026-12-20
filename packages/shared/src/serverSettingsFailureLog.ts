import type { ServerSettingsFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

/** A correlation id for a call that has no trace span to borrow one from. */
// A service lookup here would put `SecureRandom` into the requirements of every caller.
// oxlint-disable-next-line effecttsgo/crypto-random-uuid -- A service lookup would put SecureRandom into every caller's requirements.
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
 * Writes a settings failure to the server log as named fields under a correlation id, and returns
 * the id for the caller to hand to the client. The settings path and the cause's tag are logged;
 * the cause's text and the failure's message never are. A caller with a trace id passes it, so
 * the log entry and the trace share one id; without one the helper makes its own.
 */
export const logServerSettingsFailure = Effect.fn("ServerSettings.logFailure")(function* (
  failure: ServerSettingsFailure,
  correlationId: string = newCorrelationId(),
): Effect.fn.Return<string> {
  // `environmentVariable` and `managedSetting` hold names, never values.
  yield* Effect.logWarning("server settings failure", {
    correlationId,
    operation: failure.operation,
    settingsPath: failure.settingsPath,
    causeTag: causeLabel(failure.cause),
    providerInstanceId: failure.providerInstanceId,
    environmentVariable: failure.environmentVariable,
    managedSetting: failure.managedSetting,
  });
  return correlationId;
});
