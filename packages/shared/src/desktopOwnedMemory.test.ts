// oxlint-disable effecttsgo/node-builtin-import -- Hash only fixture bytes with the Node SHA-256 implementation.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { verifiedDesktopMemoryBinary } from "./desktopOwnedMemory.ts";

it.layer(NodeServices.layer)("desktop owned memory", (it) => {
  it.effect("accepts only regular resources pinned by their final bytes (#696/AC-1)", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const bytes = "fixture only";
      const digest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
      for (const key of ["darwin-arm64", "linux-x64", "win32-x64"]) {
        const to = `ai-memory/3.7.3/${key}/ai-memory${key === "win32-x64" ? ".exe" : ""}`;
        const from = path.join(root, to);
        const resolve = (hash: string) =>
          verifiedDesktopMemoryBinary(root, key, { version: "3.7.3", sha256: { [key]: hash } });
        yield* fs.makeDirectory(path.dirname(from), { recursive: true });
        yield* fs.writeFileString(from, bytes);
        assert.deepEqual(yield* resolve(digest), { from, to });
        assert.isUndefined(
          yield* verifiedDesktopMemoryBinary(root, key, { version: "3.7.3", sha256: {} }),
        );
        assert.isUndefined(yield* resolve(digest.toUpperCase()));
        yield* fs.writeFileString(from, "changed after signing");
        assert.isTrue(yield* Effect.isFailure(resolve(digest)));
        yield* fs.remove(from);
        if (path.sep === "/") {
          const target = path.join(root, key);
          yield* fs.writeFileString(target, bytes);
          yield* fs.symlink(target, from);
          assert.isTrue(yield* Effect.isFailure(resolve(digest)));
          yield* fs.remove(from);
        }
        yield* fs.makeDirectory(from);
        assert.isTrue(yield* Effect.isFailure(resolve(digest)));
      }
    }),
  );
});
