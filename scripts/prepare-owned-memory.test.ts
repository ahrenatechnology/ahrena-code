import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { prepareOwnedMemory } from "./prepare-owned-memory.ts";
import {
  readBuildMemory,
  verifyStagedMemory,
  stageBinary,
} from "@t3tools/shared/ownedMemoryBinary";
it.effect("#430/AC-1 verifies before signing and only promotes complete signed resources", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.resolve(
      yield* fs.makeTempDirectoryScoped({ directory: ".", prefix: "memory-prepare-" }),
    );
    const key = "darwin-arm64";
    const relative = "ai-memory/3.7.3/darwin-arm64/ai-memory";
    const source = path.join(root, "resources", relative);
    const output = path.join(root, "prepared");
    const contentDir = path.join(root, "archive");
    const manifest = {
      version: "3.7.3" as const,
      sha256: { [key]: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" },
    };
    yield* fs.makeDirectory(path.dirname(source), { recursive: true });
    yield* fs.writeFileString(source, "bad");
    const calls: string[] = [];
    const prepare = (fail: boolean) =>
      prepareOwnedMemory({ serverDir: root, output, manifest }, (target, file) =>
        Effect.gen(function* () {
          calls.push(target);
          assert.strictEqual(yield* fs.readFileString(file), "abc");
          yield* fs.writeFileString(file, "signed");
          if (fail) return yield* Effect.fail("signing failed");
        }),
      );
    assert.isTrue(yield* Effect.isFailure(prepare(false)));
    assert.deepEqual(calls, []);
    assert.isFalse(yield* fs.exists(output));
    yield* fs.writeFileString(source, "abc");
    assert.isTrue(yield* Effect.isFailure(prepare(true)));
    assert.isFalse(yield* fs.exists(output));
    yield* prepare(false);
    assert.strictEqual(yield* fs.readFileString(source), "abc");
    const build = yield* readBuildMemory(root).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { AHRENA_OWNED_MEMORY_BUILD_DIR: output } }),
        ),
      ),
    );
    assert.strictEqual(build.serverDir, output);
    yield* stageBinary({ serverDir: build.serverDir, contentDir, key }, build.manifest);
    const verify = verifyStagedMemory(contentDir, key, build.manifest);
    yield* verify;
    assert.strictEqual(yield* fs.readFileString(path.join(contentDir, relative)), "signed");
    yield* fs.writeFileString(path.join(contentDir, relative), "resigned");
    assert.isTrue(yield* Effect.isFailure(verify));
    assert.isTrue(yield* Effect.isFailure(prepare(false)));
  }).pipe(Effect.provide(NodeServices.layer)),
);
