import { assert, describe, it } from "@effect/vitest";
import { SshHttpBridgeError } from "@t3tools/ssh/errors";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { DesktopSshPasswordPromptCancelledType } from "@t3tools/contracts";

import * as DesktopSshEnvironment from "../../ssh/DesktopSshEnvironment.ts";
import { DesktopSshAwsSessionExpiredError } from "../../ssh/DesktopSshSsmSignIn.ts";
import {
  DesktopSshEnvironmentRequestError,
  ensureSshEnvironment,
  fetchSshEnvironmentDescriptor,
} from "./sshEnvironment.ts";

function jsonResponse(request: HttpClientRequest.HttpClientRequest, body: unknown, status = 200) {
  return HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

function layerHttpClient(
  handler: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, never>,
) {
  return Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => handler(request)),
  );
}

describe("SSH environment IPC", () => {
  it.effect("rejects non-loopback HTTP endpoints before issuing a request", () => {
    let requestCount = 0;
    const layer = layerHttpClient((request) =>
      Effect.sync(() => {
        requestCount += 1;
        return jsonResponse(request, {});
      }),
    );

    return Effect.gen(function* () {
      const exit = yield* Effect.exit(
        fetchSshEnvironmentDescriptor.handler({
          httpBaseUrl: "http://remote.example.com:41773/",
        }),
      );
      assert(Exit.isFailure(exit));
      const failure = Cause.findErrorOption(exit.cause);
      assert(Option.isSome(failure));
      const error = failure.value;

      assert.instanceOf(error, DesktopSshEnvironmentRequestError);
      assert.instanceOf(error.cause, SshHttpBridgeError);
      assert.equal(requestCount, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "#548/AC-2 ends a cancelled AWS sign-in as the cancelled result, which the web waits on instead of retrying",
    () => {
      const message =
        "AWS sign-in cancelled: the session for profile ahrena-workstation has expired.";
      const layer = Layer.succeed(
        DesktopSshEnvironment.DesktopSshEnvironment,
        {
          ensureEnvironment: () =>
            Effect.fail(
              new DesktopSshAwsSessionExpiredError({ profile: "ahrena-workstation", message }),
            ),
        } as unknown as DesktopSshEnvironment.DesktopSshEnvironment["Service"], // The handler asks the service for ensureEnvironment only.
      );
      return Effect.gen(function* () {
        const result = yield* ensureSshEnvironment.handler({
          target: { alias: "ssm-box", hostname: "ssm-box", username: null, port: null },
        });
        assert.deepStrictEqual(result, { type: DesktopSshPasswordPromptCancelledType, message });
      }).pipe(Effect.provide(layer));
    },
  );
});
