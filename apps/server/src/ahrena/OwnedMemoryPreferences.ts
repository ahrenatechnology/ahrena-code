import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const Preferences = Schema.Struct({
  localEmbeddings: Schema.Boolean,
  semanticDedup: Schema.Boolean,
  coldCompression: Schema.Boolean,
  observationRetentionDays: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
  maintenance: Schema.Literals(["daily", "weekly", "manual"]),
});

export type OwnedMemoryPreferences = typeof Preferences.Type;

const unavailable = () => "storage_unavailable" as const;
const isSingleFile = (info: FileSystem.File.Info) =>
  info.type === "File" && Option.contains(info.nlink, 1n);

export const make = Effect.fn("OwnedMemoryPreferences.make")(function* (
  stateDir: string,
  { supportsColdCompression }: { readonly supportsColdCompression: boolean },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(stateDir, "owned-memory-preferences.json");
  const schema = Schema.fromJsonString(
    Preferences.check(
      Schema.makeFilter(
        (value) =>
          (!value.semanticDedup || value.localEmbeddings) &&
          (!value.coldCompression || supportsColdCompression),
      ),
    ),
  );
  const decode = Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" });
  const encode = Schema.encodeEffect(schema, { onExcessProperty: "error" });

  const inspect = Effect.gen(function* () {
    const info = yield* fs.lstat(target).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    if (info && !isSingleFile(info)) return yield* Effect.fail(unavailable());
    return info;
  });

  const load = Effect.gen(function* () {
    const info = yield* inspect;
    if (!info)
      return {
        localEmbeddings: false,
        semanticDedup: false,
        coldCompression: supportsColdCompression,
        observationRetentionDays: null,
        maintenance: "daily",
      } satisfies OwnedMemoryPreferences;
    const file = yield* fs.open(target, { flag: "r" });
    const opened = yield* file.stat;
    if (
      !isSingleFile(opened) ||
      opened.dev !== info.dev ||
      Option.isNone(info.ino) ||
      !Option.contains(opened.ino, info.ino.value) ||
      opened.size > 4096n
    ) {
      return yield* Effect.fail(unavailable());
    }
    const bytes = new Uint8Array(Number(opened.size));
    if ((yield* file.read(bytes)) !== bytes.length) return yield* Effect.fail(unavailable());
    return yield* decode(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
  }).pipe(Effect.scoped, Effect.mapError(unavailable));

  const save = Effect.fn("OwnedMemoryPreferences.save")(
    function* (value: OwnedMemoryPreferences) {
      const encoded = yield* encode(value);
      const previous = yield* load;
      const staging = yield* fs.makeTempDirectoryScoped({
        directory: stateDir,
        prefix: "owned-memory-",
      });
      const temporary = path.join(staging, "preferences");
      yield* Effect.scoped(
        Effect.gen(function* () {
          const file = yield* fs.open(temporary, { flag: "wx", mode: 0o600 });
          yield* file.writeAll(new TextEncoder().encode(encoded));
          yield* file.sync;
        }),
      );
      // Rename the entry itself. The shared atomic writer resolves destination symlinks.
      yield* inspect;
      yield* fs.rename(temporary, target);
      return previous;
    },
    Effect.scoped,
    Effect.mapError(unavailable),
  );
  return { load, save };
});
