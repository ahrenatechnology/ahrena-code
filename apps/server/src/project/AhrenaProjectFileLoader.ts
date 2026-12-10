import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  LEGACY_PROJECT_FILE_NAME,
  AHRENA_PROJECT_FILE_NAME,
  type AhrenaProjectFile,
} from "@t3tools/contracts";
import { AhrenaProjectFileFromJson } from "@t3tools/shared/ahrenaProjectFile";

const decodeAhrenaProjectFileJson = Schema.decodeEffect(AhrenaProjectFileFromJson);

export class AhrenaProjectFileLoadError extends Schema.TaggedError<AhrenaProjectFileLoadError>()(
  "AhrenaProjectFileLoadError",
  {
    operation: Schema.Literals(["read", "decode"]),
    workspaceRoot: Schema.String,
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} ${AHRENA_PROJECT_FILE_NAME} at ${this.filePath}.`;
  }
}

export class AhrenaProjectFileLoader extends Context.Service<
  AhrenaProjectFileLoader,
  {
    /** Never fails; missing/unreadable/invalid files return none, with warnings for invalid files. */
    readonly load: (workspaceRoot: string) => Effect.Effect<Option.Option<AhrenaProjectFile>>;
  }
>()("ahrena-code/project/AhrenaProjectFileLoader") {}

const logAhrenaProjectFileLoadError = (error: AhrenaProjectFileLoadError) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      operation: error.operation,
      workspaceRoot: error.workspaceRoot,
      filePath: error.filePath,
      errorTag: error._tag,
    }),
  );

/** Canonical configuration wins; unreadable canonical files must not select legacy policy. */
export const resolveProjectFilePath = Effect.fn("AhrenaProjectFileLoader.resolvePath")(function* (
  fileSystem: FileSystem.FileSystem,
  workspaceRoot: string,
) {
  const canonicalPath = `${workspaceRoot}/${AHRENA_PROJECT_FILE_NAME}`;
  return (yield* fileSystem.exists(canonicalPath).pipe(Effect.orElseSucceed(() => true)))
    ? canonicalPath
    : `${workspaceRoot}/${LEGACY_PROJECT_FILE_NAME}`;
});

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const load: AhrenaProjectFileLoader["Service"]["load"] = Effect.fn(
    "AhrenaProjectFileLoader.load",
  )(function* (workspaceRoot) {
    const filePath = yield* resolveProjectFilePath(fileSystem, workspaceRoot);
    const raw = yield* fileSystem.readFileString(filePath).pipe(
      Effect.asSome,
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed(Option.none<string>())
            : logAhrenaProjectFileLoadError(
                new AhrenaProjectFileLoadError({
                  operation: "read",
                  workspaceRoot,
                  filePath,
                  cause: error,
                }),
              ).pipe(Effect.as(Option.none<string>())),
      }),
    );
    if (Option.isNone(raw)) {
      return Option.none<AhrenaProjectFile>();
    }
    return yield* decodeAhrenaProjectFileJson(raw.value).pipe(
      Effect.asSome,
      Effect.catchTags({
        SchemaError: (error) =>
          logAhrenaProjectFileLoadError(
            new AhrenaProjectFileLoadError({
              operation: "decode",
              workspaceRoot,
              filePath,
              cause: error,
            }),
          ).pipe(Effect.as(Option.none<AhrenaProjectFile>())),
      }),
    );
  });

  return AhrenaProjectFileLoader.of({ load });
});

export const layer = Layer.effect(AhrenaProjectFileLoader, make);
