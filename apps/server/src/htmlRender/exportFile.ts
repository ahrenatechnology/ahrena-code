// oxlint-disable effecttsgo/node-builtin-import -- Effect's FileSystem has no exclusive create that refuses a symlink.
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as NodeFS from "node:fs";

export class HtmlExportOutputExistsError extends Schema.TaggedError<HtmlExportOutputExistsError>()(
  "HtmlExportOutputExistsError",
  { path: Schema.String },
) {
  override get message(): string {
    return `${this.path} already exists. An export never replaces a file or follows a link; pick a new name.`;
  }
}

export class HtmlExportWriteError extends Schema.TaggedError<HtmlExportWriteError>()(
  "HtmlExportWriteError",
  { path: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `${this.path} could not be written.`;
  }
}

// O_EXCL fails on anything at the path, a dangling symlink included; O_NOFOLLOW is the second lock.
const NEW_FILE_FLAGS =
  NodeFS.constants.O_WRONLY |
  NodeFS.constants.O_CREAT |
  NodeFS.constants.O_EXCL |
  (NodeFS.constants.O_NOFOLLOW ?? 0);

const errorCode = (cause: unknown): unknown =>
  Predicate.hasProperty(cause, "code") ? cause.code : undefined;

/** Creates `path` only when nothing is there, and writes `bytes` to it. */
export const createNewFile = Effect.fn("exportFile.createNewFile")(function* (
  path: string,
  bytes: Uint8Array,
) {
  const handle = yield* Effect.tryPromise({
    try: () => NodeFS.promises.open(path, NEW_FILE_FLAGS, 0o600),
    catch: (cause) => {
      const code = errorCode(cause);
      return code === "EEXIST" || code === "ELOOP"
        ? new HtmlExportOutputExistsError({ path })
        : new HtmlExportWriteError({ path, cause });
    },
  });
  // This call created the file, so it alone may remove a half-written one.
  yield* Effect.tryPromise({
    try: () => handle.writeFile(bytes),
    catch: (cause) => new HtmlExportWriteError({ path, cause }),
  }).pipe(
    Effect.tapError(() =>
      Effect.promise(() => NodeFS.promises.rm(path, { force: true })).pipe(Effect.ignore),
    ),
    Effect.ensuring(Effect.promise(() => handle.close()).pipe(Effect.ignore)),
  );
});

/**
 * Renders into memory first and creates the output last, so a file that appears while the render
 * runs is found, never replaced, and a failed render leaves nothing behind.
 */
export const renderToNewFile = Effect.fn("exportFile.renderToNewFile")(function* <E, R>(input: {
  readonly render: Effect.Effect<Uint8Array, E, R>;
  readonly outputPath: string;
}) {
  const bytes = yield* input.render;
  yield* createNewFile(input.outputPath, bytes);
  return { path: input.outputPath, bytes: bytes.byteLength };
});
