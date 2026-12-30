import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { vi } from "vite-plus/test";

import { ImageModels } from "./autoIcon.ts";
import * as ImageModelsLayer from "./imageModels.ts";
import * as ServerSettings from "./serverSettings.ts";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
const KEY = "test-key-not-a-secret";

// Keys in these tests are plain values, so nothing is resolved from a secret provider.
const read = vi.fn(() => Effect.die("no secret reference in these tests"));
const invalidate = vi.fn(() => Effect.die("no secret reference in these tests"));

const withModels = <A, E>(
  keys: { readonly openai?: string; readonly xai?: string; readonly openrouter?: string },
  upstream: typeof fetch,
  body: Effect.Effect<A, E, ImageModels>,
) =>
  body.pipe(
    Effect.provide(
      ImageModelsLayer.layer.pipe(
        Layer.provide(NodeServices.layer),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(
          ServerSettings.ServerSettingsService.layerTest({ cloudSpeechCredentials: keys }),
        ),
        Layer.provide(
          Layer.succeed(
            SecretResolver.SecretResolver,
            SecretResolver.SecretResolver.of({
              read,
              label: () => Effect.succeed("Work"),
              invalidate,
            }),
          ),
        ),
      ),
    ),
    Effect.provideService(FetchHttpClient.Fetch, upstream),
  );

describe("image models", () => {
  it.effect(
    "#1193/AC-1 #1193/AC-2 lists nothing and calls nobody when no source is configured",
    () => {
      const upstream = vi.fn<typeof fetch>(async () => Response.json({}));
      return withModels(
        {},
        upstream,
        Effect.gen(function* () {
          const models = yield* ImageModels;
          assert.deepStrictEqual(yield* models.catalog, { sources: [] });
          assert.equal(upstream.mock.calls.length, 0);
        }),
      );
    },
  );

  it.effect(
    "#1193/AC-2 lists only image-capable models of each configured source, and a failing source alone",
    () => {
      const upstream = vi.fn<typeof fetch>(async (input) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.startsWith("https://api.openai.com/v1/models")) {
          return Response.json({
            data: [
              { id: "gpt-4o" },
              { id: "gpt-image-1" },
              { id: "whisper-1" },
              { id: "dall-e-3" },
            ],
          });
        }
        if (url.startsWith("https://openrouter.ai/api/v1/models")) {
          assert.include(url, "output_modalities=image");
          return new Response("upstream detail", { status: 500 });
        }
        return new Response("unexpected", { status: 404 });
      });
      return withModels(
        { openai: KEY, openrouter: KEY },
        upstream,
        Effect.gen(function* () {
          const models = yield* ImageModels;
          assert.deepStrictEqual(yield* models.catalog, {
            sources: [
              {
                source: "openai",
                models: [
                  { id: "gpt-image-1", name: "gpt-image-1" },
                  { id: "dall-e-3", name: "dall-e-3" },
                ],
              },
              { source: "openrouter", models: [], failure: "unavailable" },
            ],
          });
        }),
      );
    },
  );

  it.effect("#1193/AC-3 returns the image the selected model generated", () => {
    const upstream = vi.fn<typeof fetch>(async () =>
      Response.json({
        choices: [
          {
            message: {
              images: [
                {
                  image_url: {
                    url: `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`,
                  },
                },
              ],
            },
          },
        ],
      }),
    );
    return withModels(
      { openrouter: KEY },
      upstream,
      Effect.gen(function* () {
        const models = yield* ImageModels;
        const bytes = yield* models.generate(
          { source: "openrouter", model: "google/gemini-2.5-flash-image" },
          "an owl",
        );
        assert.deepStrictEqual(bytes, PNG);
      }),
    );
  });

  it.effect.each([
    [429, "quota"],
    [402, "quota"],
    [400, "refused"],
    [503, "unavailable"],
  ] as const)(
    "#1193/AC-4 maps a %s reply to %s without the key or the upstream text",
    ([status, reason]) => {
      const upstream = vi.fn<typeof fetch>(
        async () => new Response(`secret upstream detail ${KEY}`, { status }),
      );
      return withModels(
        { openai: KEY },
        upstream,
        Effect.gen(function* () {
          const models = yield* ImageModels;
          const failure = yield* Effect.flip(
            models.generate({ source: "openai", model: "gpt-image-1" }, "an owl"),
          );
          assert.equal(failure.reason, reason);
          assert.notInclude(JSON.stringify(failure), "upstream detail");
          assert.notInclude(JSON.stringify(failure), KEY);
        }),
      );
    },
  );

  it.effect("#1193/AC-4 fails as unavailable when the source has no key", () =>
    withModels(
      {},
      vi.fn<typeof fetch>(async () => Response.json({})),
      Effect.gen(function* () {
        const models = yield* ImageModels;
        const failure = yield* Effect.flip(
          models.generate({ source: "xai", model: "grok-2-image" }, "an owl"),
        );
        assert.equal(failure.reason, "unavailable");
      }),
    ),
  );
});
