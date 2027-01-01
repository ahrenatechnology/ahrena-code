import {
  AUTO_ICON_MAX_BYTES,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
  AutoIconError,
  EnvironmentAutoIconBodyLimit,
  EnvironmentHttpApi,
  type ServerSettingsFailure,
} from "@t3tools/contracts";
import { logServerSettingsFailure } from "@t3tools/shared/serverSettingsFailureLog";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as PlatformError from "effect/PlatformError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  currentEnvironmentTraceId,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "./auth/http.ts";
import * as AutoIcon from "./autoIcon.ts";

// Room for the largest accepted icon, so one just past the limit reaches the typed check.
const MAX_UPLOAD_BODY_BYTES = AUTO_ICON_MAX_BYTES + 64 * 1024;

const bodyLimit = Layer.succeed(EnvironmentAutoIconBodyLimit, (effect) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (Number(request.headers["content-length"]) > MAX_UPLOAD_BODY_BYTES) {
      return yield* new AutoIconError({ reason: "too-large" });
    }
    return yield* effect.pipe(
      Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(MAX_UPLOAD_BODY_BYTES)),
    );
  }),
);

/** The settings path and cause tag go to the log under the trace id; the caller gets the generic error. */
const failSettingsFailure = (failure: ServerSettingsFailure) =>
  currentEnvironmentTraceId.pipe(
    Effect.flatMap((traceId) =>
      logServerSettingsFailure(failure, traceId === "unavailable" ? undefined : traceId),
    ),
    Effect.andThen(failEnvironmentInternal("internal_error")),
  );

const failStorage = (error: PlatformError.PlatformError) =>
  failEnvironmentInternal("internal_error", error);

const imageResponse = (icon: AutoIcon.AutoIconImage | null) =>
  icon === null
    ? HttpServerResponse.empty({ status: 404 })
    : HttpServerResponse.uint8Array(icon.bytes, {
        contentType: icon.mimeType,
        headers: { "cache-control": "private, no-cache", "x-content-type-options": "nosniff" },
      });

const guard = Effect.fnUntraced(function* (endpoint: string, scope: AuthEnvironmentScope) {
  yield* annotateEnvironmentRequest(endpoint);
  yield* requireEnvironmentScope(scope);
});

export const autoIconHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "autoIcon",
  Effect.fnUntraced(function* (handlers) {
    const icons = yield* AutoIcon.AutoIconService;
    return handlers
      .handle(
        "imageModels",
        Effect.fn("environment.autoIcon.imageModels")(function* (args) {
          yield* guard(args.endpoint.identifier, AuthSettingsWriteScope);
          return yield* icons.catalog;
        }),
      )
      .handle(
        "generate",
        Effect.fn("environment.autoIcon.generate")(function* (args) {
          yield* guard(args.endpoint.identifier, AuthSettingsWriteScope);
          return yield* icons
            .generate(args.payload)
            .pipe(Effect.catchTags({ ServerSettingsFailure: failSettingsFailure }));
        }),
      )
      .handle(
        "upload",
        Effect.fn("environment.autoIcon.upload")(function* (args) {
          yield* guard(args.endpoint.identifier, AuthSettingsWriteScope);
          return yield* icons.upload(args.payload);
        }),
      )
      .handle(
        "accept",
        Effect.fn("environment.autoIcon.accept")(function* (args) {
          yield* guard(args.endpoint.identifier, AuthSettingsWriteScope);
          yield* icons.accept(args.payload.previewId).pipe(
            Effect.catchTags({
              ServerSettingsFailure: failSettingsFailure,
              PlatformError: failStorage,
            }),
          );
        }),
      )
      .handle(
        "remove",
        Effect.fn("environment.autoIcon.remove")(function* (args) {
          yield* guard(args.endpoint.identifier, AuthSettingsWriteScope);
          yield* icons.remove.pipe(
            Effect.catchTags({
              ServerSettingsFailure: failSettingsFailure,
              PlatformError: failStorage,
            }),
          );
        }),
      )
      .handleRaw(
        "image",
        Effect.fn("environment.autoIcon.image")(function* (args) {
          // Every client that draws the Auto portrait reads the icon.
          yield* guard(args.endpoint.identifier, AuthOrchestrationOperateScope);
          return imageResponse(yield* icons.current);
        }),
      )
      .handle(
        "agentUpload",
        Effect.fn("environment.autoIcon.agentUpload")(function* (args) {
          yield* guard(args.endpoint.identifier, AuthSettingsWriteScope);
          return yield* icons.upload(args.payload);
        }),
      )
      .handle(
        "agentAccept",
        Effect.fn("environment.autoIcon.agentAccept")(function* (args) {
          yield* guard(args.endpoint.identifier, AuthSettingsWriteScope);
          yield* icons.acceptAgentAvatar(args.params.agent, args.payload.previewId).pipe(
            Effect.catchTags({
              ServerSettingsFailure: failSettingsFailure,
              PlatformError: failStorage,
            }),
          );
        }),
      )
      .handle(
        "agentRemove",
        Effect.fn("environment.autoIcon.agentRemove")(function* (args) {
          yield* guard(args.endpoint.identifier, AuthSettingsWriteScope);
          yield* icons.removeAgentAvatar(args.params.agent).pipe(
            Effect.catchTags({
              ServerSettingsFailure: failSettingsFailure,
              PlatformError: failStorage,
            }),
          );
        }),
      )
      .handleRaw(
        "agentImage",
        Effect.fn("environment.autoIcon.agentImage")(function* (args) {
          yield* guard(args.endpoint.identifier, AuthOrchestrationOperateScope);
          return imageResponse(yield* icons.agentAvatar(args.params.agent));
        }),
      );
  }),
).pipe(Layer.provide(bodyLimit));
