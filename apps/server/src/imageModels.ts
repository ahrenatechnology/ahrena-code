import {
  CloudSpeechApiKey,
  IMAGE_MODEL_SOURCES,
  type ImageGenerationModel,
  type ImageModel,
  type ImageModelCatalogSource,
  type ImageModelFailure,
  type ImageModelSource,
  isSecretReference,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { ImageModelError, ImageModels } from "./autoIcon.ts";
import { requireSettingsSecret } from "./secrets/settingsSecretValue.ts";
import * as ServerSettings from "./serverSettings.ts";

const isApiKey = Schema.is(CloudSpeechApiKey);

const ModelList = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) })),
});
const XaiModelList = Schema.Struct({
  models: Schema.Array(Schema.Struct({ id: Schema.String })),
});
const ImagesReply = Schema.Struct({
  data: Schema.NonEmptyArray(Schema.Struct({ b64_json: Schema.String })),
});
const OpenRouterImageReply = Schema.Struct({
  choices: Schema.NonEmptyArray(
    Schema.Struct({
      message: Schema.Struct({
        images: Schema.NonEmptyArray(
          Schema.Struct({ image_url: Schema.Struct({ url: Schema.String }) }),
        ),
      }),
    }),
  ),
});

// OpenAI's model list has no modality field; its image models carry these prefixes.
const isOpenAiImageModel = (id: string) => id.startsWith("gpt-image") || id.startsWith("dall-e");

/** Reduces a provider's status to a reason; its body, which may echo the request, is never read. */
export function imageModelFailureFor(status: number): ImageModelFailure {
  if (status === 402 || status === 429) return "quota";
  if (status === 400 || status === 422) return "refused";
  return "unavailable";
}

const fail = (reason: ImageModelFailure) => new ImageModelError({ reason });

const decodeBase64 = (base64: string) => Uint8Array.from(Buffer.from(base64, "base64"));

const dataUrlBase64 = (url: string) => {
  const comma = url.indexOf(",");
  return url.startsWith("data:") && url.slice(0, comma).endsWith(";base64")
    ? url.slice(comma + 1)
    : null;
};

const MAX_REPLY_BYTES = 32 * 1024 * 1024;

export const layer = Layer.effect(
  ImageModels,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const http = yield* HttpClient.HttpClient;

    /** The source's key, or null when it is not configured or cannot be read. */
    const keyFor = Effect.fn("ImageModels.key")(function* (source: ImageModelSource) {
      const stored = (yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null)))
        ?.cloudSpeechCredentials[source];
      if (!stored) return null;
      if (isSecretReference(stored)) yield* resolver.invalidate([stored]);
      const key = yield* requireSettingsSecret(resolver, stored).pipe(
        Effect.orElseSucceed(() => null),
      );
      return key !== null && isApiKey(key) ? Redacted.make(key) : null;
    });

    const send = (request: HttpClientRequest.HttpClientRequest, key: Redacted.Redacted<string>) =>
      http.execute(HttpClientRequest.bearerToken(request, key)).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_REPLY_BYTES)),
        Effect.mapError(() => fail("unavailable")),
        Effect.filterOrFail(
          (response) => response.status >= 200 && response.status < 300,
          (response) => fail(imageModelFailureFor(response.status)),
        ),
      );

    const decode =
      <S extends Schema.Top>(schema: S) =>
      (response: HttpClientResponse.HttpClientResponse) =>
        HttpClientResponse.schemaBodyJson(schema)(response).pipe(
          Effect.mapError(() => fail("unavailable")),
        );

    const listers: Record<
      ImageModelSource,
      (key: Redacted.Redacted<string>) => Effect.Effect<ReadonlyArray<ImageModel>, ImageModelError>
    > = {
      openai: (key) =>
        send(HttpClientRequest.get("https://api.openai.com/v1/models"), key).pipe(
          Effect.flatMap(decode(ModelList)),
          Effect.map(({ data }) =>
            data.filter(({ id }) => isOpenAiImageModel(id)).map(({ id }) => ({ id, name: id })),
          ),
        ),
      xai: (key) =>
        send(HttpClientRequest.get("https://api.x.ai/v1/image-generation-models"), key).pipe(
          Effect.flatMap(decode(XaiModelList)),
          Effect.map(({ models }) => models.map(({ id }) => ({ id, name: id }))),
        ),
      openrouter: (key) =>
        send(
          HttpClientRequest.get("https://openrouter.ai/api/v1/models?output_modalities=image"),
          key,
        ).pipe(
          Effect.flatMap(decode(ModelList)),
          Effect.map(({ data }) => data.map(({ id, name }) => ({ id, name: name?.trim() || id }))),
        ),
    };

    const generators: Record<
      ImageModelSource,
      (
        key: Redacted.Redacted<string>,
        model: string,
        prompt: string,
      ) => Effect.Effect<Uint8Array, ImageModelError>
    > = {
      openai: (key, model, prompt) =>
        send(
          HttpClientRequest.post("https://api.openai.com/v1/images/generations").pipe(
            HttpClientRequest.bodyJsonUnsafe({
              model,
              prompt,
              n: 1,
              size: "1024x1024",
              // GPT Image models always return base64 and refuse this parameter.
              ...(model.startsWith("dall-e") ? { response_format: "b64_json" } : {}),
            }),
          ),
          key,
        ).pipe(
          Effect.flatMap(decode(ImagesReply)),
          Effect.map(({ data }) => decodeBase64(data[0].b64_json)),
        ),
      xai: (key, model, prompt) =>
        send(
          HttpClientRequest.post("https://api.x.ai/v1/images/generations").pipe(
            HttpClientRequest.bodyJsonUnsafe({ model, prompt, n: 1, response_format: "b64_json" }),
          ),
          key,
        ).pipe(
          Effect.flatMap(decode(ImagesReply)),
          Effect.map(({ data }) => decodeBase64(data[0].b64_json)),
        ),
      openrouter: (key, model, prompt) =>
        send(
          HttpClientRequest.post("https://openrouter.ai/api/v1/chat/completions").pipe(
            HttpClientRequest.bodyJsonUnsafe({
              model,
              messages: [{ role: "user", content: prompt }],
              modalities: ["image", "text"],
            }),
          ),
          key,
        ).pipe(
          Effect.flatMap(decode(OpenRouterImageReply)),
          Effect.flatMap(({ choices }) => {
            const base64 = dataUrlBase64(choices[0].message.images[0].image_url.url);
            return base64 === null
              ? Effect.fail(fail("unavailable"))
              : Effect.succeed(decodeBase64(base64));
          }),
        ),
    };

    const listSource = Effect.fn("ImageModels.listSource")(function* (source: ImageModelSource) {
      const key = yield* keyFor(source);
      if (key === null) return [];
      const listed = yield* listers[source](key).pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () => Effect.fail(fail("unavailable")),
        }),
        Effect.result,
      );
      const entry: ImageModelCatalogSource =
        listed._tag === "Success"
          ? { source, models: listed.success }
          : { source, models: [], failure: listed.failure.reason };
      if (listed._tag === "Failure") {
        yield* Effect.logWarning("image model source could not list its models", {
          source,
          reason: listed.failure.reason,
        });
      }
      return [entry];
    });

    return ImageModels.of({
      catalog: Effect.forEach(IMAGE_MODEL_SOURCES, listSource, { concurrency: "unbounded" }).pipe(
        Effect.map((sources) => ({ sources: sources.flat() })),
        Effect.withSpan("ImageModels.catalog"),
      ),
      generate: Effect.fn("ImageModels.generate")(function* (
        { source, model }: ImageGenerationModel,
        prompt: string,
      ) {
        const key = yield* keyFor(source);
        if (key === null) return yield* fail("unavailable");
        return yield* generators[source](key, model, prompt).pipe(
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () => Effect.fail(fail("unavailable")),
          }),
        );
      }),
    });
  }),
);
