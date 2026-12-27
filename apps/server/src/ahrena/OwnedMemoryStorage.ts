import type { OwnedMemoryMode } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import * as Preferences from "./OwnedMemoryPreferences.ts";
import * as OwnedMemory from "./OwnedMemory.ts";

export const make = Effect.fn("OwnedMemoryStorage.make")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(stateDir, "owned-memory");
  const preference = path.join(stateDir, "owned-memory-enabled");
  const prepare = Effect.gen(function* () {
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const parent = yield* fs.realPath(stateDir);
    const resolved = yield* fs.realPath(directory);
    if (resolved !== path.join(parent, "owned-memory"))
      return yield* Effect.fail("storage_unavailable" as const);
    yield* fs.chmod(directory, 0o700);
  });
  const inspect = Effect.gen(function* () {
    const info = yield* fs.lstat(preference).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    if (info && info.type !== "File") return yield* Effect.fail("storage_unavailable" as const);
    return info;
  });
  const save = Effect.fn("OwnedMemoryStorage.save")(
    function* (enabled: boolean, mode: OwnedMemoryMode = enabled ? "protected" : "disabled") {
      if (enabled !== (mode !== "disabled"))
        return yield* Effect.fail("storage_unavailable" as const);
      yield* inspect;
      if (enabled) yield* prepare;
      const staging = yield* fs.makeTempDirectoryScoped({
        directory: stateDir,
        prefix: "owned-memory-",
      });
      const temporary = path.join(staging, "enabled");
      yield* Effect.scoped(
        Effect.gen(function* () {
          const file = yield* fs.open(temporary, { flag: "wx", mode: 0o600 });
          yield* file.writeAll(new TextEncoder().encode(mode));
          yield* file.sync;
        }),
      );
      // Rename the entry itself. The shared atomic writer resolves destination symlinks.
      yield* inspect;
      yield* fs.rename(temporary, preference);
    },
    Effect.scoped,
    Effect.mapError(() => "storage_unavailable" as const),
  );
  const read = Effect.gen(function* () {
    const info = yield* inspect;
    if (info) {
      const file = yield* fs.open(preference, { flag: "r" });
      const opened = yield* file.stat;
      // Validate the opened handle before reading, including on platforms without O_NOFOLLOW.
      if (
        opened.type !== "File" ||
        opened.dev !== info.dev ||
        Option.isNone(info.ino) ||
        Option.isNone(opened.ino) ||
        opened.ino.value !== info.ino.value
      ) {
        return yield* Effect.fail("storage_unavailable" as const);
      }
      const bytes = new Uint8Array(9);
      const length = Number(yield* file.read(bytes));
      if (length !== Number(opened.size)) return yield* Effect.fail("storage_unavailable" as const);
      const value = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, length));
      if (
        value === "true" ||
        value === "false" ||
        value === "protected" ||
        value === "shared" ||
        value === "disabled"
      )
        return value;
      return yield* Effect.fail("storage_unavailable" as const);
    }
    return "protected" as const;
  }).pipe(Effect.scoped);
  const load = Effect.gen(function* () {
    const value = yield* read;
    if (value === "true" || value === "false") {
      const mode = value === "true" ? "protected" : "disabled";
      yield* save(value === "true", mode);
      return mode;
    }
    if (value !== "disabled") yield* prepare;
    return value;
  }).pipe(Effect.mapError(() => "storage_unavailable" as const));
  const preferences = yield* Preferences.make(stateDir, { supportsColdCompression: true });
  return OwnedMemory.Storage.of({ directory, load, save, preferences });
});

export const layer = Layer.effect(
  OwnedMemory.Storage,
  ServerConfig.ServerConfig.pipe(Effect.flatMap((config) => make(config.stateDir))),
);
