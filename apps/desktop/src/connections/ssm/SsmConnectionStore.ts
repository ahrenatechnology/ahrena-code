import { DesktopSsmConnectionConfig } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";

export class SsmConnectionStoreError extends Schema.TaggedError<SsmConnectionStoreError>()(
  "SsmConnectionStoreError",
  {
    reason: Schema.Literals(["io", "corrupt"]),
    /** The `_tag` of the platform failure behind an `io` reason; its message is never kept. */
    platformReason: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    return `The SSM connection store could not be used (${this.reason}).`;
  }
}

/** The saved SSM connections. A connection holds no credential: only where to connect. */
export class SsmConnectionStore extends Context.Service<
  SsmConnectionStore,
  {
    readonly load: Effect.Effect<
      ReadonlyArray<DesktopSsmConnectionConfig>,
      SsmConnectionStoreError
    >;
    readonly save: (
      connections: ReadonlyArray<DesktopSsmConnectionConfig>,
    ) => Effect.Effect<void, SsmConnectionStoreError>;
  }
>()("@t3tools/desktop/connections/ssm/SsmConnectionStore") {}

const MAX_CONNECTIONS = 64;

const Document = Schema.Struct({
  version: Schema.Literal(1),
  connections: Schema.Array(DesktopSsmConnectionConfig).check(Schema.isMaxLength(MAX_CONNECTIONS)),
});
const DocumentJson = Schema.fromJsonString(Document);
const decodeDocument = Schema.decodeEffect(DocumentJson);
const encodeDocument = Schema.encodeEffect(DocumentJson);

const io = (error: { readonly reason: { readonly _tag: string } }) =>
  new SsmConnectionStoreError({ reason: "io", platformReason: error.reason._tag });

export const makeSsmConnectionStore = Effect.fn("SsmConnectionStore.make")(function* (
  directory: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(directory, "ssm-connections.json");
  const temporary = `${target}.tmp`;
  const load = Effect.gen(function* () {
    const text = yield* fileSystem
      .readFileString(target)
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound" ? Effect.succeed(null) : Effect.fail(io(error)),
        ),
      );
    if (text === null) return [] as ReadonlyArray<DesktopSsmConnectionConfig>;
    const document = yield* decodeDocument(text).pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- a decode failure echoes the stored document, so only the reason is kept
      Effect.mapError(() => new SsmConnectionStoreError({ reason: "corrupt" })),
    );
    return document.connections;
  });
  const save = Effect.fn("SsmConnectionStore.save")(function* (
    connections: ReadonlyArray<DesktopSsmConnectionConfig>,
  ) {
    const json = yield* encodeDocument({ version: 1, connections }).pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- an encode failure echoes the connections being saved, so only the reason is kept
      Effect.mapError(() => new SsmConnectionStoreError({ reason: "corrupt" })),
    );
    yield* fileSystem.makeDirectory(directory, { recursive: true }).pipe(Effect.mapError(io));
    yield* fileSystem
      .writeFileString(temporary, json, { mode: 0o600 })
      .pipe(
        Effect.andThen(fileSystem.rename(temporary, target)),
        Effect.ensuring(fileSystem.remove(temporary, { force: true }).pipe(Effect.ignore)),
        Effect.mapError(io),
      );
  });
  return SsmConnectionStore.of({ load, save });
});

export const layer = Layer.effect(
  SsmConnectionStore,
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* makeSsmConnectionStore(environment.stateDir);
  }),
);
