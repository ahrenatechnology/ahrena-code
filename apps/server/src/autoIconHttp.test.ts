// oxlint-disable effecttsgo/global-fetch -- real HTTP boundary test.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthSessionId,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentAutoIconHttpApi,
  AutoIconPreview,
  type ImageModelFailure,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as NetAddress from "effect/net/NetAddress";

import * as AutoIcon from "./autoIcon.ts";
import { autoIconHttpApiLayer } from "./autoIconHttp.ts";
import * as ServerConfig from "./config.ts";
import { ServerSettingsService } from "./serverSettings.ts";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
const decodeSessionId = Schema.decodeUnknownSync(AuthSessionId);
const decodePreview = Schema.decodeUnknownSync(AutoIconPreview);

const principal = (...scopes: Array<AuthEnvironmentScope>) =>
  Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
    effect.pipe(
      Effect.provideService(EnvironmentAuthenticatedPrincipal, {
        sessionId: decodeSessionId("auto-icon-test"),
        subject: "test",
        method: "bearer-access-token",
        scopes: new Set(scopes),
      }),
    ),
  );

interface Options {
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly settings?: Parameters<typeof ServerSettingsService.layerTest>[0];
  readonly modelFailure?: ImageModelFailure;
}

const routes = (options: Options) =>
  HttpApiBuilder.layer(HttpApi.make("environment").add(EnvironmentAutoIconHttpApi)).pipe(
    Layer.provide(autoIconHttpApiLayer),
    Layer.provide(
      AutoIcon.layer.pipe(
        Layer.provide(
          Layer.succeed(
            AutoIcon.ImageModels,
            AutoIcon.ImageModels.of({
              catalog: Effect.succeed({
                sources: [{ source: "xai", models: [], failure: "unavailable" }],
              }),
              generate: () =>
                options.modelFailure === undefined
                  ? Effect.succeed(PNG)
                  : Effect.fail(new AutoIcon.ImageModelError({ reason: options.modelFailure })),
            }),
          ),
        ),
        Layer.provideMerge(ServerSettingsService.layerTest(options.settings ?? {})),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-auto-icon-http-" })),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Layer.provide(principal(...options.scopes)),
  );

/** Serves the Auto icon API and hands the body a fetch against its base URL. */
const withApi = <A, E, R>(
  options: Options,
  body: (call: (path: string, init?: RequestInit) => Promise<Response>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    yield* Layer.build(
      HttpRouter.serve(routes(options), { disableLogger: true, disableListenLog: true }),
    );
    const server = yield* HttpServer.HttpServer;
    const address = server.address as NetAddress.InetAddress;
    const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
    const base = `http://${host}:${address.port}/api/auto-icon/`;
    return yield* body((path, init) => fetch(new URL(path, base), init));
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));

const json = (payload: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(payload),
});
const bytes = (payload: Uint8Array): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/octet-stream" },
  body: payload,
});

const writer = [AuthSettingsWriteScope, AuthOrchestrationOperateScope] as const;

describe("Ahrena Auto icon API", () => {
  it.live(
    "#1193/AC-1 Given no image model, generate is refused while upload, accept, image and remove work",
    () =>
      withApi({ scopes: writer }, (call) =>
        Effect.promise(async () => {
          const generate = await call("generate", json({}));
          assert.equal(generate.status, 422);
          assert.include(await generate.json(), { _tag: "AutoIconError", reason: "no-model" });

          const upload = await call("upload", bytes(PNG));
          assert.equal(upload.status, 200);
          const preview = decodePreview(await upload.json());
          assert.equal(preview.mimeType, "image/png");
          assert.equal((await call("image")).status, 404);

          assert.equal((await call("accept", json({ previewId: preview.previewId }))).status, 204);
          const image = await call("image");
          assert.equal(image.headers.get("content-type"), "image/png");
          assert.deepStrictEqual(new Uint8Array(await image.arrayBuffer()), PNG);

          assert.equal((await call("remove", { method: "POST" })).status, 204);
          assert.equal((await call("image")).status, 404);
        }),
      ),
  );

  it.live("#1193/AC-2 Given a source that fails to list, the catalog names its failure", () =>
    withApi({ scopes: writer }, (call) =>
      Effect.promise(async () => {
        const catalog = await call("models");
        assert.deepStrictEqual(await catalog.json(), {
          sources: [{ source: "xai", models: [], failure: "unavailable" }],
        });
      }),
    ),
  );

  it.live("#1193/AC-3 Given a model, generate previews and changes no applied icon", () =>
    withApi(
      {
        scopes: writer,
        settings: { imageGenerationModel: { source: "openai", model: "gpt-image-1" } },
      },
      (call) =>
        Effect.promise(async () => {
          const generate = await call("generate", json({ description: "an owl" }));
          assert.equal(generate.status, 200);
          const preview = decodePreview(await generate.json());
          assert.equal(preview.dataBase64, Buffer.from(PNG).toString("base64"));
          assert.equal((await call("image")).status, 404);
        }),
    ),
  );

  it.live(
    "#1193/AC-4 Given a quota failure, the caller gets the typed reason and no icon change",
    () =>
      withApi(
        {
          scopes: writer,
          settings: { imageGenerationModel: { source: "openai", model: "gpt-image-1" } },
          modelFailure: "quota",
        },
        (call) =>
          Effect.promise(async () => {
            const generate = await call("generate", json({}));
            assert.equal(generate.status, 422);
            assert.deepStrictEqual(await generate.json(), {
              _tag: "AutoIconError",
              reason: "quota",
            });
            assert.equal((await call("image")).status, 404);
          }),
      ),
  );

  it.live("#1193/AC-5 Given a PDF or a body over 2 MB, upload is a typed rejection", () =>
    withApi({ scopes: writer }, (call) =>
      Effect.promise(async () => {
        const pdf = await call("upload", bytes(new TextEncoder().encode("%PDF-1.7")));
        assert.equal(pdf.status, 422);
        assert.include(await pdf.json(), { reason: "invalid-type" });
        const huge = new Uint8Array(3 * 1024 * 1024);
        huge.set(PNG);
        const large = await call("upload", bytes(huge));
        assert.equal(large.status, 422);
        assert.include(await large.json(), { reason: "too-large" });
        assert.equal((await call("image")).status, 404);
      }),
    ),
  );

  it.live("refuses to change the icon without the settings scope", () =>
    withApi({ scopes: [AuthOrchestrationOperateScope] }, (call) =>
      Effect.promise(async () => {
        assert.equal((await call("upload", bytes(PNG))).status, 403);
        assert.equal((await call("remove", { method: "POST" })).status, 403);
        assert.equal((await call("image")).status, 404);
      }),
    ),
  );
});

const avatar = (agent: string, action: string) => `/api/agent-avatars/${agent}/${action}`;

describe("Agent avatar API", () => {
  it.live(
    "#P1/AC-2 Given an agent, upload previews, accept applies and serves it, and remove clears it",
    () =>
      withApi({ scopes: writer }, (call) =>
        Effect.promise(async () => {
          const upload = await call(avatar("athena", "upload"), bytes(PNG));
          assert.equal(upload.status, 200);
          const preview = decodePreview(await upload.json());
          assert.equal((await call(avatar("athena", "image"))).status, 404);

          const accept = await call(
            avatar("athena", "accept"),
            json({ previewId: preview.previewId }),
          );
          assert.equal(accept.status, 204);
          const image = await call(avatar("athena", "image"));
          assert.equal(image.headers.get("content-type"), "image/png");
          assert.equal(image.headers.get("x-content-type-options"), "nosniff");
          assert.deepStrictEqual(new Uint8Array(await image.arrayBuffer()), PNG);
          assert.equal((await call(avatar("argos", "image"))).status, 404);
          assert.equal((await call("image")).status, 404);

          assert.equal((await call(avatar("athena", "remove"), { method: "POST" })).status, 204);
          assert.equal((await call(avatar("athena", "image"))).status, 404);

          // An agent outside the catalog that still has an avatar in the app takes an upload too.
          const atlas = decodePreview(
            await (await call(avatar("atlas", "upload"), bytes(PNG))).json(),
          );
          assert.equal(
            (await call(avatar("atlas", "accept"), json({ previewId: atlas.previewId }))).status,
            204,
          );
          assert.deepStrictEqual(
            new Uint8Array(await (await call(avatar("atlas", "image"))).arrayBuffer()),
            PNG,
          );
        }),
      ),
  );

  it.live("#P1/AC-3 Given a PDF or a body over 2 MB, an agent upload is a typed rejection", () =>
    withApi({ scopes: writer }, (call) =>
      Effect.promise(async () => {
        const pdf = await call(avatar("iris", "upload"), bytes(new TextEncoder().encode("%PDF")));
        assert.equal(pdf.status, 422);
        assert.deepStrictEqual(await pdf.json(), { _tag: "AutoIconError", reason: "invalid-type" });
        const huge = new Uint8Array(3 * 1024 * 1024);
        huge.set(PNG);
        const large = await call(avatar("iris", "upload"), bytes(huge));
        assert.equal(large.status, 422);
        assert.include(await large.json(), { reason: "too-large" });
        assert.equal((await call(avatar("iris", "image"))).status, 404);
      }),
    ),
  );

  it.live(
    "#P1/AC-4 Given an unknown or malformed agent name, every avatar endpoint refuses it",
    () =>
      withApi({ scopes: writer }, (call) =>
        Effect.promise(async () => {
          for (const agent of ["auto", "nobody", "..%2F..%2Fsettings", "ATHENA"]) {
            assert.equal((await call(avatar(agent, "upload"), bytes(PNG))).status, 400, agent);
            assert.equal((await call(avatar(agent, "remove"), { method: "POST" })).status, 400);
            assert.equal((await call(avatar(agent, "image"))).status, 400);
          }
          // The URL parser resolves a dot segment before routing, so no avatar route matches.
          assert.equal((await call(avatar("%2E%2E", "upload"), bytes(PNG))).status, 404);
        }),
      ),
  );

  it.live("refuses to change an agent's avatar without the settings scope", () =>
    withApi({ scopes: [AuthOrchestrationOperateScope] }, (call) =>
      Effect.promise(async () => {
        assert.equal((await call(avatar("athena", "upload"), bytes(PNG))).status, 403);
        assert.equal((await call(avatar("athena", "remove"), { method: "POST" })).status, 403);
        assert.equal((await call(avatar("athena", "image"))).status, 404);
      }),
    ),
  );
});
