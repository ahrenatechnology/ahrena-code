// oxlint-disable-next-line effecttsgo/node-builtin-import -- Digest.digestHex buffers the whole executable. Hash it incrementally.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Config from "effect/Config";
import * as Option from "effect/Option";

export const ManifestSchema = Schema.Struct({
  version: Schema.Literal("3.7.3"),
  sha256: Schema.Record(Schema.String, Schema.String),
});
export type Manifest = typeof ManifestSchema.Type;

class InvalidBinary extends Schema.TaggedError<InvalidBinary>()("OwnedMemoryInvalidBinary", {
  category: Schema.Literals(["integrity", "resolution"]),
}) {}

function relativeBinary(key: string, manifest: Manifest): string | undefined {
  if (manifest.version !== "3.7.3" || !/^(darwin|linux|win32)-(x64|arm64)$/.test(key))
    return undefined;
  return `ai-memory/3.7.3/${key}/ai-memory${key.startsWith("win32-") ? ".exe" : ""}`;
}

const verify = Effect.fnUntraced(function* (root: string, relative: string, digest: string) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  if (!/^[a-f0-9]{64}$/.test(digest)) return yield* new InvalidBinary({ category: "integrity" });
  if (!path.isAbsolute(root)) return yield* new InvalidBinary({ category: "resolution" });
  const file = path.join(root, relative);
  const info = yield* fs.lstat(file);
  if (
    info.type !== "File" ||
    (yield* fs.realPath(file)) !== path.join(yield* fs.realPath(root), relative)
  )
    return yield* new InvalidBinary({ category: "resolution" });
  if ((yield* inspectBinary(file)).digest !== digest)
    return yield* new InvalidBinary({ category: "integrity" });
  return file;
});

export const resolveBinary = Effect.fn("OwnedMemoryRuntime.resolveBinary")(function* (
  input: {
    readonly moduleDir: string;
    readonly key: string;
    readonly hint?: string | undefined;
  },
  manifest: Manifest,
) {
  const path = yield* Path.Path;
  const relative = relativeBinary(input.key, manifest);
  const digest = manifest.sha256[input.key];
  if (!relative || digest === undefined) return undefined;
  const report = (category: "resolution" | "integrity" | "read") =>
    Effect.logWarning("Owned memory binary verification failed", {
      platform: input.key,
      category,
    }).pipe(Effect.as(undefined));
  const resources = path.resolve(input.moduleDir, "../../../..");
  const archive = input.key.startsWith("win32-") ? "server.asar" : "app.asar";
  const desktop = input.moduleDir === path.join(resources, archive, "apps/server/dist");
  if (
    !desktop &&
    input.moduleDir.split(path.sep).some((part) => part.toLowerCase().endsWith(".asar"))
  )
    return yield* report("resolution");
  const root = desktop ? resources : input.moduleDir;
  if ((desktop || input.hint !== undefined) && input.hint !== path.join(root, relative))
    return yield* report("resolution");
  return yield* verify(root, relative, digest).pipe(
    Effect.catch((error) =>
      report(error._tag === "OwnedMemoryInvalidBinary" ? error.category : "read"),
    ),
  );
});

export const stageBinary = Effect.fn("OwnedMemoryRuntime.stageBinary")(function* (
  input: {
    readonly serverDir: string;
    readonly contentDir: string;
    readonly key: string;
  },
  manifest: Manifest,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = manifest.sha256[input.key];
  if (digest === undefined) return;
  const relative = relativeBinary(input.key, manifest);
  if (!relative) return yield* new InvalidBinary({ category: "resolution" });
  const source = yield* verify(path.join(input.serverDir, "resources"), relative, digest);
  const target = path.join(input.contentDir, relative);
  yield* fs.makeDirectory(path.dirname(target), { recursive: true });
  yield* fs.copyFile(source, target);
  yield* fs.chmod(target, 0o755);
  yield* verify(input.contentDir, relative, digest);
});

export class InvalidMemoryBuild extends Schema.TaggedError<InvalidMemoryBuild>()(
  "InvalidMemoryBuild",
  {
    stage: Schema.Literals(["manifest", "output", "sign", "verify"]),
  },
) {}

export const encodeMemoryManifest = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const decode = Schema.decodeEffect(Schema.fromJsonString(ManifestSchema));

export const readManifest = Effect.fn("readManifest")(function* (file: string, allowEmpty = false) {
  const fs = yield* FileSystem.FileSystem;
  const manifest = yield* decode(yield* fs.readFileString(file));
  const keys = Object.keys(manifest.sha256);
  if (
    (!keys.length && !allowEmpty) ||
    keys.some(
      (key) =>
        !/^(darwin|linux|win32)-(arm64|x64)$/.test(key) ||
        !/^[a-f0-9]{64}$/.test(manifest.sha256[key] ?? ""),
    )
  )
    return yield* new InvalidMemoryBuild({ stage: "manifest" });
  return manifest;
});

export const readBuildMemory = Effect.fn("readBuildMemory")(function* (serverDir: string) {
  const path = yield* Path.Path;
  const build = yield* Config.String("AHRENA_OWNED_MEMORY_BUILD_DIR").pipe(Config.option);
  if (Option.isNone(build))
    return {
      serverDir,
      manifest: yield* readManifest(
        path.join(serverDir, "resources/owned-memory-manifest.json"),
        true,
      ),
    };
  if (!path.isAbsolute(build.value)) return yield* new InvalidMemoryBuild({ stage: "manifest" });
  return {
    serverDir: build.value,
    manifest: yield* readManifest(path.join(build.value, "resources/owned-memory-manifest.json")),
  };
});

export const verifyStagedMemory = Effect.fn("verifyStagedMemory")(function* (
  moduleDir: string,
  key: string,
  manifest: Manifest,
) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* resolveBinary({ moduleDir, key }, manifest);
  if (!file || (!key.startsWith("win32-") && ((yield* fs.stat(file)).mode & 0o111) === 0))
    return yield* new InvalidMemoryBuild({ stage: "verify" });
});

export const inspectBinary = Effect.fn("inspectBinary")(function* (file: string, payload?: string) {
  const fs = yield* FileSystem.FileSystem;
  const hash = NodeCrypto.createHash("sha256");
  let found = false;
  let tail = Buffer.alloc(0);
  yield* Stream.runForEach(fs.stream(file), (chunk) =>
    Effect.sync(() => {
      hash.update(chunk);
      if (payload && !found) {
        const bytes = Buffer.concat([tail, chunk]);
        found = bytes.includes(payload);
        tail = bytes.subarray(Math.max(0, bytes.length - payload.length + 1));
      }
    }),
  );
  return { digest: hash.digest("hex"), found };
});

export const verifyBundleManifest = Effect.fn("verifyBundleManifest")(function* (
  files: readonly string[],
  manifest: Manifest,
) {
  if (!Object.keys(manifest.sha256).length) return;
  const payload = btoa(yield* encodeMemoryManifest(manifest));
  for (const file of files) if ((yield* inspectBinary(file, payload)).found) return;
  return yield* new InvalidMemoryBuild({ stage: "manifest" });
});

const marker = (file: string) => file + ".owned-memory.json";

export const recordExecutableManifest = Effect.fn("recordExecutableManifest")(function* (
  file: string,
  manifest: Manifest,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(marker(file), { force: true });
  if (!Object.keys(manifest.sha256).length) return;
  const payload = btoa(yield* encodeMemoryManifest(manifest));
  const { digest, found } = yield* inspectBinary(file, payload);
  if (!found) return yield* new InvalidMemoryBuild({ stage: "manifest" });
  yield* fs.writeFileString(marker(file), yield* encodeMemoryManifest({ digest, payload }));
});

// The staged copy must match the SEA before platform signing changes its bytes.
export const verifyExecutableManifest = Effect.fn("verifyExecutableManifest")(function* (
  file: string,
  copy: string,
  key: string,
  manifest: Manifest,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(marker(file))) && !Object.keys(manifest.sha256).length) return;
  if (!manifest.sha256[key]) return yield* new InvalidMemoryBuild({ stage: "manifest" });
  const payload = btoa(yield* encodeMemoryManifest(manifest));
  const { digest, found } = yield* inspectBinary(copy, payload);
  if (
    !found ||
    (yield* fs.readFileString(marker(file))) !== (yield* encodeMemoryManifest({ digest, payload }))
  )
    return yield* new InvalidMemoryBuild({ stage: "manifest" });
});

export const memoryLicense = "ai-memory/3.7.3/LICENSE";
export const verifyMemoryLicense = Effect.fn("verifyMemoryLicense")(function* (root: string) {
  const path = yield* Path.Path;
  if (
    (yield* inspectBinary(path.join(root, memoryLicense))).digest !==
    "18332c61780ce8e694d4fa330770cd4d8c85e33f47ac13a80d72d70bb032ae72"
  )
    return yield* new InvalidMemoryBuild({ stage: "verify" });
});
