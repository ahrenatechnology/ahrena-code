// oxlint-disable effecttsgo/node-builtin-import -- Node crypto hashes the executable incrementally.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const Manifest = Schema.Struct({
  version: Schema.Literal("3.7.3"),
  sha256: Schema.Record(Schema.String, Schema.String),
});

const isManifest = Schema.is(Manifest);

export class InvalidDesktopMemoryBinary extends Schema.TaggedError<InvalidDesktopMemoryBinary>()(
  "InvalidDesktopMemoryBinary",
  { file: Schema.String },
) {}

export const verifiedDesktopMemoryBinary = Effect.fn("verifiedDesktopMemoryBinary")(function* (
  root: string,
  key: string,
  manifest: unknown,
) {
  if (!isManifest(manifest) || !/^(darwin|linux|win32)-(arm64|x64)$/.test(key)) return undefined;
  const digest = manifest.sha256[key];
  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) return undefined;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const to = `ai-memory/${manifest.version}/${key}/ai-memory${key.startsWith("win32-") ? ".exe" : ""}`;
  const from = path.join(root, to);
  if (
    !path.isAbsolute(root) ||
    (yield* fs.lstat(from)).type !== "File" ||
    (yield* fs.realPath(from)) !== path.join(yield* fs.realPath(root), to)
  ) {
    return yield* new InvalidDesktopMemoryBinary({ file: from });
  }
  const hash = NodeCrypto.createHash("sha256");
  yield* Stream.runForEach(fs.stream(from), (chunk) =>
    Effect.sync(() => {
      hash.update(chunk);
    }),
  );
  if (hash.digest("hex") !== digest) return yield* new InvalidDesktopMemoryBinary({ file: from });
  return { from, to };
});
