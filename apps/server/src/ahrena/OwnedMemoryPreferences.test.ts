import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Preferences from "./OwnedMemoryPreferences.ts";
import * as Storage from "./OwnedMemoryStorage.ts";

const fixture = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({
    directory: ".",
    prefix: "owned-memory-preferences-test-",
  });
  const state = path.resolve(root, "state");
  yield* fs.makeDirectory(state);
  const storage = yield* Storage.make(state);
  const preference = path.join(state, "owned-memory-enabled");
  return { fs, state, storage, preference, external: path.resolve(root, "external") };
});

const defaults = {
  localEmbeddings: false,
  semanticDedup: false,
  coldCompression: false,
  observationRetentionDays: null,
  maintenance: "daily",
} as const;

it.effect("#824/AC-1 isolates settings by environment without enabling disabled memory", () =>
  Effect.gen(function* () {
    const { fs, state, storage, preference } = yield* fixture();
    yield* fs.writeFileString(preference, "false");
    const settings = yield* Preferences.make(state, { supportsColdCompression: true });
    const other = yield* Preferences.make((yield* fixture()).state, {
      supportsColdCompression: false,
    });
    const supported = { ...defaults, coldCompression: true };
    assert.deepStrictEqual(yield* settings.load, supported);
    const next = {
      ...supported,
      localEmbeddings: true,
      semanticDedup: true,
      maintenance: "weekly",
    } as const;
    const previous = yield* settings.save(next);
    assert.deepStrictEqual(previous, supported);
    assert.deepStrictEqual(yield* settings.load, next);
    assert.deepStrictEqual(yield* other.load, defaults);
    assert.strictEqual(yield* Effect.flip(other.save(next)), "storage_unavailable");
    assert.strictEqual(
      yield* Effect.flip(settings.save({ ...supported, semanticDedup: true })),
      "storage_unavailable",
    );
    yield* settings.save(previous);
    assert.deepStrictEqual(yield* settings.load, supported);
    assert.strictEqual(yield* fs.readFileString(preference), "false");
    assert.strictEqual(yield* storage.load, "disabled");
    assert.isFalse(yield* fs.exists(storage.directory));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("#824/AC-1 preserves the last valid observation retention period", () =>
  Effect.gen(function* () {
    const { state } = yield* fixture();
    const settings = yield* Preferences.make(state, { supportsColdCompression: false });
    assert.isNull((yield* settings.load).observationRetentionDays);
    for (const observationRetentionDays of [7, 30]) {
      yield* settings.save({ ...defaults, observationRetentionDays });
      assert.strictEqual((yield* settings.load).observationRetentionDays, observationRetentionDays);
    }
    for (const observationRetentionDays of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.strictEqual(
        yield* Effect.flip(settings.save({ ...defaults, observationRetentionDays })),
        "storage_unavailable",
      );
      assert.strictEqual((yield* settings.load).observationRetentionDays, 30);
    }
    const previous = yield* settings.save(defaults);
    assert.strictEqual(previous.observationRetentionDays, 30);
    assert.isNull((yield* settings.load).observationRetentionDays);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("#824/AC-2 rejects links and invalid preference files on load and save", () =>
  Effect.gen(function* () {
    const { fs, state, external } = yield* fixture();
    const path = yield* Path.Path;
    const file = path.join(state, "owned-memory-preferences.json");
    const settings = yield* Preferences.make(state, { supportsColdCompression: false });
    const reject = Effect.gen(function* () {
      assert.strictEqual(yield* Effect.flip(settings.load), "storage_unavailable");
      assert.strictEqual(yield* Effect.flip(settings.save(defaults)), "storage_unavailable");
    });
    yield* fs.symlink(external, file);
    yield* reject;
    yield* fs.writeFileString(external, JSON.stringify(defaults));
    yield* reject;
    yield* fs.remove(file);
    yield* fs.link(external, file);
    yield* reject;
    yield* fs.remove(file);
    for (const invalid of [
      "",
      "{",
      "{}",
      " ".repeat(5000) + JSON.stringify(defaults),
      JSON.stringify({ ...defaults, observationRetentionDays: 0 }),
      JSON.stringify({ ...defaults, maintenance: "hourly" }),
      JSON.stringify({ ...defaults, semanticDedup: true }),
      JSON.stringify({ ...defaults, coldCompression: true }),
      JSON.stringify({ ...defaults, extra: true }),
    ]) {
      yield* fs.writeFileString(file, invalid);
      yield* reject;
      assert.strictEqual(yield* fs.readFileString(file), invalid);
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("#824/AC-2 preserves the previous preferences when rename fails", () =>
  Effect.gen(function* () {
    const { fs, state, external } = yield* fixture();
    const options = { supportsColdCompression: false };
    const settings = yield* Preferences.make(state, options);
    const previous = { ...defaults, maintenance: "manual" } as const;
    yield* settings.save(previous);
    const broken = yield* Preferences.make(state, options).pipe(
      Effect.provideService(
        FileSystem.FileSystem,
        FileSystem.make({
          ...fs,
          rename: (_, destination) => fs.rename(external, destination),
        }),
      ),
    );
    assert.strictEqual(yield* Effect.flip(broken.save(defaults)), "storage_unavailable");
    assert.deepStrictEqual(yield* settings.load, previous);
    assert.deepStrictEqual(yield* fs.readDirectory(state), ["owned-memory-preferences.json"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
