import { assert, it } from "@effect/vitest";
import { ServerSettingsFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";

import { logServerSettingsFailure } from "./serverSettingsFailureLog.ts";

const settingsPath = "/home/someone/.ahrena/settings.json";
const causeText = "EACCES: permission denied, open the settings file";

const failure = new ServerSettingsFailure({
  settingsPath,
  operation: "read-file",
  providerInstanceId: "claude",
  environmentVariable: "AHRENA_SETTINGS_TOKEN",
  managedSetting: "providers.codex.enabled",
  cause: { _tag: "SystemError", message: causeText },
});

const capture = <A>(effect: Effect.Effect<A>) => {
  const logged: Array<unknown> = [];
  return effect.pipe(
    Effect.provide(
      Logger.layer([Logger.make(({ message }) => logged.push(message))], {
        mergeWithExisting: false,
      }),
    ),
    Effect.map((result) => ({ result, logged })),
  );
};

it.effect(
  "#285/AC-2 logs the operation, settings path and the cause's tag as named fields, never the cause's text",
  () =>
    Effect.gen(function* () {
      const { logged } = yield* capture(logServerSettingsFailure(failure, "trace-1"));
      const entry = JSON.stringify(logged);
      assert.include(entry, settingsPath);
      assert.include(entry, "read-file");
      assert.include(entry, "SystemError");
      assert.include(entry, "trace-1");
      assert.include(entry, "AHRENA_SETTINGS_TOKEN");
      assert.include(entry, "providers.codex.enabled");
      assert.notInclude(entry, causeText);
    }),
);

it.effect("#285/AC-2 returns the correlation id it logged under, given one", () =>
  Effect.gen(function* () {
    const { result } = yield* capture(logServerSettingsFailure(failure, "trace-2"));
    assert.strictEqual(result, "trace-2");
  }),
);

it.effect("#285/AC-2 makes a fresh correlation id when it is given none, and logs under it", () =>
  Effect.gen(function* () {
    const { result, logged } = yield* capture(logServerSettingsFailure(failure));
    assert.isString(result);
    assert.isAbove(result.length, 0);
    assert.include(JSON.stringify(logged), result);
  }),
);
