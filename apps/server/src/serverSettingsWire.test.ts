import { assert, it } from "@effect/vitest";
import { ServerSettingsError, ServerSettingsFailure } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { makeServerSettingsWire } from "./serverSettingsWire.ts";

const unreadableSettingsPath = "/home/someone/.config/app/settings.json";
const causeText = "EACCES: permission denied, open the settings file";

const unreadable = () =>
  new ServerSettingsFailure({
    settingsPath: unreadableSettingsPath,
    operation: "read-file",
    cause: { _tag: "SystemError", message: causeText },
  });

class OtherError extends Schema.TaggedError<OtherError>()("OtherError", {
  reason: Schema.String,
}) {}

/** Runs `effect`, returning its failure and the messages the server logged meanwhile. */
const failureAndLog = <E>(effect: Effect.Effect<never, E>) =>
  Effect.gen(function* () {
    const logged: Array<unknown> = [];
    const failure = yield* Effect.flip(effect).pipe(
      Effect.provide(
        Logger.layer([Logger.make(({ message }) => logged.push(message))], {
          mergeWithExisting: false,
        }),
      ),
    );
    return { failure, logged: JSON.stringify(logged) };
  });

const encodeWireError = Schema.encodeSync(ServerSettingsError);

const clients = [
  { name: "a client with the correlation capability", settingsErrorCorrelation: true },
  { name: "an older client", settingsErrorCorrelation: false },
] as const;

const assertExposesNothingSensitive = (error: unknown, logged: string, correlationId: boolean) => {
  assert.instanceOf(error, ServerSettingsError);
  const wire = encodeWireError(error as ServerSettingsError);
  const wireText = JSON.stringify(wire) + (error as ServerSettingsError).message;
  assert.strictEqual(wire.operation, "read-file");
  assert.notProperty(wire, "cause");
  assert.notInclude(wireText, unreadableSettingsPath);
  assert.notInclude(wireText, causeText);
  assert.notInclude(wireText, "SystemError");
  assert.isString(wire.correlationId);
  assert.include(logged, wire.correlationId as string);
  assert.include(logged, unreadableSettingsPath);
  assert.include(logged, "SystemError");
  assert.notInclude(logged, causeText);
  if (correlationId) {
    assert.notProperty(wire, "settingsPath");
  } else {
    assert.strictEqual(wire.settingsPath, "<redacted>");
  }
};

it.effect.each(clients)(
  "#285/AC-1 #285/AC-2 the effect boundary hides the path and the cause from $name and logs them under the wire correlation id",
  ({ settingsErrorCorrelation }) =>
    Effect.gen(function* () {
      const wire = makeServerSettingsWire({ secretReferences: true, settingsErrorCorrelation });

      const { failure, logged } = yield* failureAndLog(
        wire.withServerSettingsWireError(Effect.fail(unreadable())),
      );

      assertExposesNothingSensitive(failure, logged, settingsErrorCorrelation);
    }),
);

it.effect.each(clients)(
  "#285/AC-1 #285/AC-2 the stream boundary turns a ServerSettingsFailure into a ServerSettingsError for $name",
  ({ settingsErrorCorrelation }) =>
    Effect.gen(function* () {
      const wire = makeServerSettingsWire({ secretReferences: true, settingsErrorCorrelation });
      const stream = Stream.make(1, 2).pipe(
        Stream.concat(Stream.fail(unreadable())),
        wire.withServerSettingsWireErrorStream,
      );

      const { failure, logged } = yield* failureAndLog(
        Stream.runCollect(stream).pipe(Effect.flatMap(() => Effect.die("stream did not fail"))),
      );

      assertExposesNothingSensitive(failure, logged, settingsErrorCorrelation);
    }),
);

it.effect(
  "#285/AC-1 an error that is not a settings failure passes through both boundaries unchanged",
  () =>
    Effect.gen(function* () {
      const wire = makeServerSettingsWire({
        secretReferences: true,
        settingsErrorCorrelation: true,
      });
      const other = new OtherError({ reason: "unrelated" });

      const fromEffect = yield* Effect.flip(wire.withServerSettingsWireError(Effect.fail(other)));
      const fromStream = yield* Effect.exit(
        Stream.runCollect(wire.withServerSettingsWireErrorStream(Stream.fail(other))),
      );

      assert.strictEqual(fromEffect, other);
      assert.isTrue(Exit.isFailure(fromStream));
      if (Exit.isFailure(fromStream)) {
        assert.strictEqual(Cause.squash(fromStream.cause), other);
      }
    }),
);
