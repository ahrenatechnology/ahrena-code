import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Storage from "./OwnedMemoryStorage.ts";

const fixture = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ directory: ".", prefix: "owned-memory-test-" });
  const state = path.resolve(root, "state");
  yield* fs.makeDirectory(state);
  const storage = yield* Storage.make(state);
  const preference = path.join(state, "owned-memory-enabled");
  return { fs, storage, preference, external: path.resolve(root, "external") };
});

it.effect("rejects redirected data directories and malformed preferences", () =>
  Effect.gen(function* () {
    const { fs, storage, preference, external } = yield* fixture();
    yield* storage.save(false);
    assert.strictEqual(yield* storage.load, "disabled");
    yield* fs.writeFileString(preference, "invalid");
    assert.strictEqual(yield* Effect.flip(storage.load), "storage_unavailable");
    assert.isFalse(yield* fs.exists(storage.directory));
    yield* storage.save(true);
    assert.strictEqual(yield* storage.load, "protected");
    yield* fs.remove(storage.directory, { recursive: true });
    yield* fs.makeDirectory(external);
    yield* fs.symlink(external, storage.directory);
    assert.strictEqual(yield* Effect.flip(storage.load), "storage_unavailable");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects existing and dangling preference links without touching their target", () =>
  Effect.gen(function* () {
    const { fs, storage, preference, external } = yield* fixture();
    yield* fs.symlink(external, preference);
    assert.strictEqual(yield* Effect.flip(storage.load), "storage_unavailable");
    assert.strictEqual(yield* Effect.flip(storage.save(false)), "storage_unavailable");
    assert.isFalse(yield* fs.exists(external));
    yield* fs.writeFileString(external, "true");
    assert.strictEqual(yield* Effect.flip(storage.load), "storage_unavailable");
    assert.strictEqual(yield* Effect.flip(storage.save(false)), "storage_unavailable");
    assert.strictEqual(yield* fs.readFileString(external), "true");
    assert.strictEqual(yield* fs.readLink(preference), external);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("defaults to protected and migrates legacy booleans without granting sharing", () =>
  Effect.gen(function* () {
    const { fs, storage, preference } = yield* fixture();
    assert.strictEqual(yield* storage.load, "protected");
    for (const [legacy, mode] of [
      ["true", "protected"],
      ["false", "disabled"],
    ] as const) {
      yield* fs.writeFileString(preference, legacy);
      assert.strictEqual(yield* storage.load, mode);
      assert.strictEqual(yield* fs.readFileString(preference), mode);
      assert.strictEqual(yield* storage.load, mode);
    }
    yield* storage.save(true, "shared");
    assert.strictEqual(yield* storage.load, "shared");
    for (const invalid of ["shared\n", "shared-extra", "\uFEFFshared", ""]) {
      yield* fs.writeFileString(preference, invalid);
      assert.strictEqual(yield* Effect.flip(storage.load), "storage_unavailable");
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
