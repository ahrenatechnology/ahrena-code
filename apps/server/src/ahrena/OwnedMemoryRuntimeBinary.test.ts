import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import { stageBinary } from "@t3tools/shared/ownedMemoryBinary";
import { resolveBinary } from "./OwnedMemoryRuntimeBinary.ts";

it.effect("requires the packaged path, a regular file and the final executable digest", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.resolve(
      yield* fs.makeTempDirectoryScoped({ directory: ".", prefix: "memory-binary-" }),
    );
    const relative = "ai-memory/3.7.3/linux-x64/ai-memory";
    const binary = path.join(root, relative);
    const external = path.join(root, "external");
    const manifest = {
      version: "3.7.3" as const,
      sha256: { "linux-x64": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" },
    };
    const resolve = (moduleDir: string, hint?: string) =>
      resolveBinary({ moduleDir, hint, key: "linux-x64" }, manifest);
    yield* fs.makeDirectory(path.dirname(binary), { recursive: true });
    yield* fs.writeFileString(binary, "abc");
    yield* fs.writeFileString(external, "abc");
    assert.strictEqual(yield* resolve(root), binary);
    const serverDir = path.join(root, "server");
    const contentDir = path.join(serverDir, "dist");
    const source = path.join(serverDir, "resources", relative);
    yield* fs.makeDirectory(path.dirname(source), { recursive: true });
    yield* fs.copyFile(binary, source);
    yield* stageBinary({ serverDir, contentDir, key: "linux-x64" }, manifest);
    assert.strictEqual(yield* resolve(contentDir), path.join(contentDir, relative));
    assert.isUndefined(yield* resolve(root, external));
    assert.isUndefined(
      yield* resolveBinary({ moduleDir: root, key: "linux-x64" }, { version: "3.7.3", sha256: {} }),
    );
    yield* fs.writeFileString(binary, "changed");
    assert.isUndefined(yield* resolve(root));
    yield* fs.remove(binary);
    yield* fs.symlink(external, binary);
    assert.isUndefined(yield* resolve(root));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { key: "linux-x64", archive: "app.asar", executable: "ai-memory" },
  { key: "darwin-arm64", archive: "app.asar", executable: "ai-memory" },
  { key: "win32-x64", archive: "server.asar", executable: "ai-memory.exe" },
])("resolves only the private resource beside $archive on $key", ({ key, archive, executable }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const resources = path.resolve(
      yield* fs.makeTempDirectoryScoped({ directory: ".", prefix: "memory-desktop-" }),
      "resources",
    );
    const relative = path.join("ai-memory", "3.7.3", key, executable);
    const binary = path.join(resources, relative);
    const desktop = path.join(resources, archive, "apps/server/dist");
    const wrong = path.join(
      resources,
      archive === "app.asar" ? "server.asar" : "app.asar",
      "apps/server/dist",
    );
    const manifest = {
      version: "3.7.3" as const,
      sha256: { [key]: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" },
    };
    const resolve = (moduleDir: string, hint?: string) =>
      resolveBinary({ moduleDir, hint, key }, manifest);
    for (const root of [resources, desktop, wrong]) {
      const file = path.join(root, relative);
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, "abc");
    }
    assert.strictEqual(yield* resolve(desktop, binary), binary);
    assert.isUndefined(yield* resolve(desktop));
    assert.isUndefined(yield* resolve(desktop, path.join(desktop, relative)));
    assert.isUndefined(yield* resolve(wrong, binary));
    assert.isUndefined(yield* resolve(wrong));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("logs only a validated platform and failure category for configured binaries", () => {
  const logs: unknown[] = [];
  const logger = Logger.layer([Logger.make(({ message }) => logs.push(message))], {
    mergeWithExisting: false,
  });
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const moduleDir = path.resolve(
      yield* fs.makeTempDirectoryScoped({ directory: ".", prefix: "private-" }),
    );
    const key = "linux-x64";
    const manifest = { version: "3.7.3" as const, sha256: { [key]: "0".repeat(64) } };
    const file = path.join(moduleDir, "ai-memory/3.7.3/linux-x64/ai-memory");
    assert.isUndefined(yield* resolveBinary({ moduleDir, key }, { version: "3.7.3", sha256: {} }));
    assert.isUndefined(yield* resolveBinary({ moduleDir, key: "private-path" }, manifest));
    assert.deepStrictEqual(logs, []);
    assert.isUndefined(yield* resolveBinary({ moduleDir, key, hint: "private-path" }, manifest));
    assert.isUndefined(yield* resolveBinary({ moduleDir, key }, manifest));
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "modified");
    assert.isUndefined(yield* resolveBinary({ moduleDir, key }, manifest));
    assert.deepStrictEqual(
      logs,
      ["resolution", "read", "integrity"].map((category) => [
        "Owned memory binary verification failed",
        { platform: key, category },
      ]),
    );
  }).pipe(Effect.provide(Layer.merge(logger, NodeServices.layer)));
});
