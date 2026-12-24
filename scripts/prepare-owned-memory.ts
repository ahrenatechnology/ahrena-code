#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  InvalidMemoryBuild,
  readManifest,
  encodeMemoryManifest,
  verifyStagedMemory,
  resolveBinary,
  stageBinary,
  inspectBinary,
  type Manifest,
} from "@t3tools/shared/ownedMemoryBinary";

export const prepareOwnedMemory = Effect.fn("prepareOwnedMemory")(function* <E, R>(
  input: { serverDir: string; output: string; manifest: Manifest },
  sign: (key: string, file: string) => Effect.Effect<void, E, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { serverDir, output, manifest } = input;
  const keys = Object.keys(manifest.sha256);
  if (!keys.length) return yield* new InvalidMemoryBuild({ stage: "manifest" });
  if (yield* fs.exists(output)) return yield* new InvalidMemoryBuild({ stage: "output" });
  const tmp = yield* fs.makeTempDirectoryScoped({
    directory: path.dirname(output),
    prefix: ".memory-",
  });
  const prepared = path.join(tmp, "prepared");
  const contentDir = path.join(prepared, "resources");
  for (const key of keys) yield* stageBinary({ serverDir, contentDir, key }, manifest);
  const sha256: Record<string, string> = {};
  for (const key of keys) {
    const file = yield* resolveBinary({ moduleDir: contentDir, key }, manifest);
    if (!file) return yield* new InvalidMemoryBuild({ stage: "verify" });
    yield* sign(key, file);
    const info = yield* fs.lstat(file);
    if (
      info.type !== "File" ||
      info.size === 0n ||
      (yield* fs.realPath(file)) !==
        path.join(yield* fs.realPath(contentDir), path.relative(contentDir, file))
    )
      return yield* new InvalidMemoryBuild({ stage: "sign" });
    sha256[key] = (yield* inspectBinary(file)).digest;
  }
  const final = { version: manifest.version, sha256 };
  for (const key of keys) yield* verifyStagedMemory(contentDir, key, final);
  yield* fs.writeFileString(
    path.join(contentDir, "owned-memory-manifest.json"),
    yield* encodeMemoryManifest(final),
  );
  yield* fs.rename(prepared, output);
}, Effect.scoped);

const command = Command.make(
  "prepare-owned-memory",
  {
    source: Flag.String("source"),
    manifest: Flag.String("manifest"),
    output: Flag.String("output"),
    signer: Flag.String("signer").pipe(Flag.optional),
  },
  (config) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const manifest = yield* readManifest(config.manifest);
      yield* prepareOwnedMemory(
        { serverDir: path.resolve(config.source), output: path.resolve(config.output), manifest },
        (key, file) =>
          Effect.gen(function* () {
            if (Option.isNone(config.signer)) {
              if (key.startsWith("darwin-"))
                return yield* new InvalidMemoryBuild({ stage: "sign" });
              return;
            }
            const code = yield* spawner.exitCode(
              ChildProcess.make(path.resolve(config.signer.value), [key, file], {
                shell: false,
                stdout: "ignore",
                stderr: "ignore",
              }),
            );
            if (code !== 0) return yield* new InvalidMemoryBuild({ stage: "sign" });
          }),
      );
    }),
);
if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
