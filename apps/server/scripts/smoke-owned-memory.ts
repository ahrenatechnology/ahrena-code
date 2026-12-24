#!/usr/bin/env node
// oxlint-disable-next-line effecttsgo/node-builtin-import -- OwnedMemoryRuntime tracks the native child's spawn and exit events.
import * as NodeChildProcess from "node:child_process";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  readManifest,
  resolveBinary,
  InvalidMemoryBuild,
  verifyMemoryLicense,
} from "@t3tools/shared/ownedMemoryBinary";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Deferred from "effect/Deferred";
import * as Redacted from "effect/Redacted";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { Command, Flag } from "effect/cli";
import { make } from "../src/ahrena/OwnedMemoryRuntime.ts";
import { connectorFor } from "../src/ahrena/OwnedMemoryRuntimeConnector.ts";
import * as WindowsTcp from "../src/process/windowsTcpListeners.ts";

export const smokeOwnedMemory = Effect.fn("smokeOwnedMemory")(function* (
  runtime: ReturnType<typeof make>,
  directory: string,
  token: Redacted.Redacted<string>,
) {
  yield* Effect.acquireUseRelease(
    Effect.sync(() =>
      runtime.start({ directory, token, host: "127.0.0.1", inheritEnvironment: false }),
    ),
    (handle) =>
      Effect.gen(function* () {
        const client = yield* Deferred.await(handle.ready);
        yield* client.callTool("memory_status", {});
      }).pipe(Effect.timeout("45 seconds")),
    (handle) =>
      Effect.gen(function* () {
        handle.requestStop();
        yield* Deferred.await(handle.exited).pipe(
          Effect.interruptible,
          Effect.timeout("10 seconds"),
        );
      }),
  );
});

const command = Command.make(
  "smoke-owned-memory",
  { resources: Flag.String("resources") },
  ({ resources }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const key = platform + "-" + (yield* HostProcess.Architecture);
      const moduleDir = path.resolve(resources);
      yield* verifyMemoryLicense(moduleDir);
      const manifest = yield* readManifest(path.join(moduleDir, "owned-memory-manifest.json"));
      const file = yield* resolveBinary({ moduleDir, key }, manifest);
      if (!file) return yield* new InvalidMemoryBuild({ stage: "verify" });
      // Artifact downloads lose Unix mode bits.
      if (platform !== "win32") yield* fs.chmod(file, 0o700);
      const binding = platform === "win32" ? yield* WindowsTcp.NativeBinding : null;
      const runtime = make({
        platform,
        binary: async () => file,
        connect: connectorFor(platform, binding ? WindowsTcp.nativeQuery(binding) : null),
        isAbsolute: path.isAbsolute,
        spawn: NodeChildProcess.spawn,
        warn: () => {},
      });
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "memory-smoke-" });
      const bytes = yield* (yield* SecureRandom.SecureRandom).randomBytes(32);
      const token = Redacted.make(Buffer.from(bytes).toString("base64url"));
      yield* smokeOwnedMemory(runtime, directory, token);
    }).pipe(Effect.scoped),
);
if (import.meta.main)
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
    NodeRuntime.runMain,
  );
