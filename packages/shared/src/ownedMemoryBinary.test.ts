import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  verifyBundleManifest,
  recordExecutableManifest,
  verifyExecutableManifest,
  encodeMemoryManifest,
} from "./ownedMemoryBinary.ts";

it.effect(
  "#430/AC-1 rejects missing and divergent embedded manifests and stale pre-signing evidence",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = path.resolve(
        yield* fs.makeTempDirectoryScoped({ directory: ".", prefix: "bundle-" }),
      );
      const exe = path.join(dir, "t3");
      const bundle = path.join(dir, "binMain.mjs");
      const copy = path.join(dir, "copy");
      const key = "darwin-arm64";
      const manifest = { version: "3.7.3" as const, sha256: { [key]: "a".repeat(64) } };
      const other = { version: "3.7.3" as const, sha256: { [key]: "b".repeat(64) } };
      const embedded = btoa(yield* encodeMemoryManifest(manifest));
      const verify = verifyBundleManifest([bundle], manifest);
      yield* fs.writeFileString(bundle, "export default {}");
      assert.isTrue(yield* Effect.isFailure(verify));
      yield* fs.writeFileString(bundle, 'export default JSON.parse(atob("' + embedded + '"))');
      yield* verify;
      assert.isTrue(yield* Effect.isFailure(verifyBundleManifest([bundle], other)));
      yield* fs.writeFileString(exe, "missing");
      assert.isTrue(yield* Effect.isFailure(recordExecutableManifest(exe, manifest)));
      yield* fs.writeFileString(exe, "SEA" + embedded);
      yield* fs.copyFile(exe, copy);
      const check = verifyExecutableManifest(exe, copy, key, manifest);
      assert.isTrue(yield* Effect.isFailure(check));
      yield* recordExecutableManifest(exe, manifest);
      yield* check;
      assert.isTrue(yield* Effect.isFailure(verifyExecutableManifest(exe, copy, key, other)));
      yield* fs.writeFileString(copy, "replaced" + embedded);
      assert.isTrue(yield* Effect.isFailure(check));
      yield* fs.writeFileString(exe, "replaced" + embedded);
      assert.isTrue(yield* Effect.isFailure(check));
    }).pipe(Effect.provide(NodeServices.layer)),
);
