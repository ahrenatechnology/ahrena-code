import {
  AutoIconError,
  type AutoIconGenerateRequest,
  type AutoIconMimeType,
  type AutoIconPreview,
  type ImageGenerationModel,
  type ImageModelCatalog,
  ImageModelFailure,
  resolveAutoDisplayName,
  type ServerSettingsFailure,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  AUTO_ICON_EXTENSIONS,
  autoIconPrompt,
  checkIconUpload,
  sniffIconImage,
} from "./autoIconImage.ts";
import * as ServerConfig from "./config.ts";
import * as ServerSettings from "./serverSettings.ts";

/** A model source failed; the adapter has already reduced the provider's reply to a reason. */
export class ImageModelError extends Schema.TaggedError<ImageModelError>()("ImageModelError", {
  reason: ImageModelFailure,
}) {}

/** The configured sources that generate images. */
export class ImageModels extends Context.Service<
  ImageModels,
  {
    /** Only configured sources appear; one that fails to list carries its failure. */
    readonly catalog: Effect.Effect<ImageModelCatalog>;
    readonly generate: (
      model: ImageGenerationModel,
      prompt: string,
    ) => Effect.Effect<Uint8Array, ImageModelError>;
  }
>()("ahrena-code/autoIcon/ImageModels") {}

export interface AutoIconImage {
  readonly mimeType: AutoIconMimeType;
  readonly bytes: Uint8Array;
}

export type AutoIconWriteError =
  | AutoIconError
  | ServerSettingsFailure
  | PlatformError.PlatformError;

export class AutoIconService extends Context.Service<
  AutoIconService,
  {
    readonly catalog: Effect.Effect<ImageModelCatalog>;
    /** A preview from the selected image model; the applied icon does not change. */
    readonly generate: (
      input: AutoIconGenerateRequest,
    ) => Effect.Effect<AutoIconPreview, AutoIconError | ServerSettingsFailure>;
    /** A preview of the person's own image; works with no image model. */
    readonly upload: (bytes: Uint8Array) => Effect.Effect<AutoIconPreview, AutoIconError>;
    /** Applies a preview and publishes a new `autoIconRevision`. */
    readonly accept: (previewId: string) => Effect.Effect<void, AutoIconWriteError>;
    /** Restores the default icon. */
    readonly remove: Effect.Effect<void, ServerSettingsFailure | PlatformError.PlatformError>;
    readonly current: Effect.Effect<AutoIconImage | null>;
  }
>()("ahrena-code/autoIcon/AutoIconService") {}

// Only the latest few previews can be accepted; each holds up to 2 MB in memory.
const MAX_PREVIEWS = 4;
const ICON_FILE_NAME = "auto-icon";

const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* ServerSettings.ServerSettingsService;
  const models = yield* ImageModels;
  const random = yield* SecureRandom.SecureRandom;
  const previews = yield* Ref.make<ReadonlyMap<string, AutoIconImage>>(new Map());
  const writes = yield* Semaphore.make(1);

  const iconPath = (mimeType: AutoIconMimeType) =>
    path.join(stateDir, `${ICON_FILE_NAME}.${AUTO_ICON_EXTENSIONS[mimeType]}`);
  const iconPaths = Object.keys(AUTO_ICON_EXTENSIONS).map((mimeType) =>
    iconPath(mimeType as AutoIconMimeType),
  );

  const remember = Effect.fn("AutoIconService.remember")(function* (image: AutoIconImage) {
    const previewId = yield* random.uuidV4();
    yield* Ref.update(previews, (current) => {
      const next = new Map(current);
      next.set(previewId, image);
      for (const key of next.keys()) {
        if (next.size <= MAX_PREVIEWS) break;
        next.delete(key);
      }
      return next;
    });
    return {
      previewId,
      mimeType: image.mimeType,
      dataBase64: Buffer.from(image.bytes).toString("base64"),
    } satisfies AutoIconPreview;
  });

  const generate: AutoIconService["Service"]["generate"] = Effect.fn("AutoIconService.generate")(
    function* (input) {
      const current = yield* settings.getSettings;
      const model = current.imageGenerationModel;
      if (model === null) return yield* new AutoIconError({ reason: "no-model" });
      const prompt = autoIconPrompt(resolveAutoDisplayName(current), input.description);
      const bytes = yield* models
        .generate(model, prompt)
        .pipe(Effect.mapError((error) => new AutoIconError({ reason: error.reason })));
      const check = checkIconUpload(bytes);
      if (check._tag === "Rejected") return yield* new AutoIconError({ reason: "unavailable" });
      return yield* remember({ mimeType: check.mimeType, bytes });
    },
  );

  const upload: AutoIconService["Service"]["upload"] = Effect.fn("AutoIconService.upload")(
    function* (bytes) {
      const check = checkIconUpload(bytes);
      if (check._tag === "Rejected") return yield* new AutoIconError({ reason: check.reason });
      return yield* remember({ mimeType: check.mimeType, bytes });
    },
  );

  const removeFiles = Effect.forEach(iconPaths, (file) => fs.remove(file, { force: true }), {
    discard: true,
  });

  const accept: AutoIconService["Service"]["accept"] = Effect.fn("AutoIconService.accept")(
    function* (previewId) {
      const image = (yield* Ref.get(previews)).get(previewId);
      if (image === undefined) return yield* new AutoIconError({ reason: "preview-expired" });
      const destination = iconPath(image.mimeType);
      const staging = `${destination}.staging-${process.pid}`;
      yield* writes.withPermits(1)(
        Effect.gen(function* () {
          yield* fs.remove(staging, { force: true });
          yield* fs.writeFile(staging, image.bytes, { flag: "wx" });
          yield* Effect.forEach(
            iconPaths.filter((file) => file !== destination),
            (file) => fs.remove(file, { force: true }),
            { discard: true },
          );
          yield* fs.rename(staging, destination);
          yield* settings.updateSettings({ autoIconRevision: yield* random.uuidV4() });
        }),
      );
      yield* Ref.update(previews, (current) => {
        const next = new Map(current);
        next.delete(previewId);
        return next;
      });
    },
  );

  const remove: AutoIconService["Service"]["remove"] = writes
    .withPermits(1)(
      Effect.gen(function* () {
        yield* removeFiles;
        yield* settings.updateSettings({ autoIconRevision: "" });
      }),
    )
    .pipe(Effect.withSpan("AutoIconService.remove"));

  const current: AutoIconService["Service"]["current"] = Effect.gen(function* () {
    for (const file of iconPaths) {
      const bytes = yield* fs.readFile(file).pipe(Effect.orElseSucceed(() => null));
      if (bytes === null) continue;
      const mimeType = sniffIconImage(bytes);
      if (mimeType !== null) return { mimeType, bytes };
    }
    return null;
  });

  return AutoIconService.of({
    catalog: Effect.suspend(() => models.catalog).pipe(Effect.withSpan("AutoIconService.catalog")),
    generate,
    upload,
    accept,
    remove,
    current,
  });
});

export const layer = Layer.effect(AutoIconService, make);
