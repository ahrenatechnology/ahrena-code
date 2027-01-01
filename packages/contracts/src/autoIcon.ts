import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** A configured cloud key that can generate images. Each one lists its own models at runtime. */
export const ImageModelSource = Schema.Literals(["openai", "xai", "openrouter"]);
export type ImageModelSource = typeof ImageModelSource.Type;
export const IMAGE_MODEL_SOURCES: ReadonlyArray<ImageModelSource> = ["openai", "xai", "openrouter"];

export const ImageModelId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));

export const ImageGenerationModel = Schema.Struct({
  source: ImageModelSource,
  model: ImageModelId,
});
export type ImageGenerationModel = typeof ImageGenerationModel.Type;

export const ImageModelFailure = Schema.Literals(["unavailable", "refused", "quota"]);
export type ImageModelFailure = typeof ImageModelFailure.Type;

export const ImageModel = Schema.Struct({ id: ImageModelId, name: Schema.String });
export type ImageModel = typeof ImageModel.Type;

/** One configured source: its image models, or why it could not list them. */
export const ImageModelCatalogSource = Schema.Struct({
  source: ImageModelSource,
  models: Schema.Array(ImageModel),
  failure: Schema.optionalKey(ImageModelFailure),
});
export type ImageModelCatalogSource = typeof ImageModelCatalogSource.Type;

export const ImageModelCatalog = Schema.Struct({ sources: Schema.Array(ImageModelCatalogSource) });
export type ImageModelCatalog = typeof ImageModelCatalog.Type;

export const AUTO_ICON_MAX_BYTES = 2 * 1024 * 1024;
export const AUTO_ICON_DESCRIPTION_MAX_LENGTH = 500;

export const AutoIconMimeType = Schema.Literals(["image/png", "image/jpeg", "image/webp"]);
export type AutoIconMimeType = typeof AutoIconMimeType.Type;

export const AutoIconGenerateRequest = Schema.Struct({
  description: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(AUTO_ICON_DESCRIPTION_MAX_LENGTH)),
  ),
});
export type AutoIconGenerateRequest = typeof AutoIconGenerateRequest.Type;

/** A candidate icon. Clients show it square, centre-cropped; it is not applied until accepted. */
export const AutoIconPreview = Schema.Struct({
  previewId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  mimeType: AutoIconMimeType,
  dataBase64: Schema.String,
});
export type AutoIconPreview = typeof AutoIconPreview.Type;

export const AutoIconAcceptRequest = Schema.Struct({ previewId: AutoIconPreview.fields.previewId });
export type AutoIconAcceptRequest = typeof AutoIconAcceptRequest.Type;

/**
 * Every agent the app draws an avatar for: the names of `apps/web/public/agents/cartoon/*.jpg`,
 * retired agents included. Auto keeps its own icon.
 */
export const AGENT_AVATAR_NAMES = [
  "aglaia",
  "apollo",
  "argos",
  "ariadne",
  "athena",
  "atlas",
  "chronos",
  "claudionor",
  "clio",
  "daedalus",
  "erodos",
  "gaia",
  "helios",
  "hephaestus",
  "hyperion",
  "iris",
  "janus",
  "mnemosyne",
  "ouranos",
  "proteus",
  "pythia",
  "talos",
  "themis",
] as const;

/** The agents that can carry a custom avatar; a name outside the list never reaches storage. */
export const AgentAvatarName = Schema.Literals(AGENT_AVATAR_NAMES);
export type AgentAvatarName = typeof AgentAvatarName.Type;

export const AgentAvatarStyle = Schema.Literals(["characters", "animals", "custom"]);
export type AgentAvatarStyle = typeof AgentAvatarStyle.Type;

export const AutoIconErrorReason = Schema.Literals([
  "no-model",
  "unavailable",
  "refused",
  "quota",
  "invalid-type",
  "too-large",
  "preview-expired",
]);
export type AutoIconErrorReason = typeof AutoIconErrorReason.Type;

/** Every Auto icon failure leaves the applied icon as it was. */
export class AutoIconError extends Schema.TaggedError<AutoIconError>()(
  "AutoIconError",
  { reason: AutoIconErrorReason },
  { httpApiStatus: 422 },
) {
  override get message(): string {
    switch (this.reason) {
      case "no-model":
        return "Choose an image model in Settings → Labs first.";
      case "unavailable":
        return "The image model is unavailable right now. Try again, or upload an image.";
      case "refused":
        return "The image model refused this request. Change the description, or upload an image.";
      case "quota":
        return "The image model's quota or rate limit was reached. Try later, or upload an image.";
      case "invalid-type":
        return "Upload a PNG, JPEG or WebP image.";
      case "too-large":
        return "The image is larger than 2 MB.";
      case "preview-expired":
        return "This preview expired. Generate or upload the icon again.";
    }
  }
}
