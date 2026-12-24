import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as GitHubRest from "./GitHubRest.ts";
import * as GitHubRestReads from "./GitHubRestReads.ts";

function harness(respond: (request: HttpClientRequest.HttpClientRequest) => Response) {
  const requests: Array<HttpClientRequest.HttpClientRequest> = [];
  const credentials = Layer.succeed(
    GitHubCredentials.GitHubCredentials,
    GitHubCredentials.GitHubCredentials.of({
      get: (host) =>
        Effect.succeed({
          host,
          token: Redacted.make("token"),
          source: "gh" as const,
          fingerprint: "credential-a",
        }),
      saved: () => Effect.succeedNone,
      hasAccountRule: () => Effect.succeed(false),
      fingerprint: () => Effect.succeed("credential-a"),
      invalidate: () => Effect.void,
    }),
  );
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      requests.push(request);
      return Effect.succeed(HttpClientResponse.fromWeb(request, respond(request)));
    }),
  );
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- GitHubRest.test.ts's signed-out app.
  const appSignedOut = Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({
    enabled: false,
    token: () => Effect.succeedNone,
    invalidate: () => Effect.void,
  });
  const layer = GitHubRest.layer.pipe(
    Layer.provide(Layer.mergeAll(credentials, http, appSignedOut)),
    Layer.provide(GitHubQuota.layer),
    Layer.provide(SourceControlRateLimit.layer),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return { layer, requests };
}

const read = (path: string, ifNoneMatch?: string, maxResponseBytes?: number) =>
  Effect.gen(function* () {
    const reads = yield* GitHubRestReads.make;
    return yield* reads.get({
      host: "github.com",
      repository: "octo/hello",
      path,
      ...(ifNoneMatch === undefined ? {} : { ifNoneMatch }),
      ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }),
    });
  });

describe("GitHubRestReads", () => {
  it.effect("GETs the path and reports the ETag and the next page", () => {
    const fixture = harness(
      () =>
        new Response("[]", {
          headers: {
            etag: '"v1"',
            link: '<https://api.github.com/repos/octo/hello/pulls?per_page=1&page=3>; rel="next", <https://api.github.com/x?page=9>; rel="last"',
          },
        }),
    );
    return Effect.gen(function* () {
      const page = yield* read("repos/octo/hello/pulls?per_page=1&page=2");
      expect(page).toMatchObject({ notModified: false, body: "[]", etag: '"v1"', nextPage: 3 });
      expect(fixture.requests.map((request) => request.method)).toEqual(["GET"]);
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("sends the stored ETag and reports a 304 as unchanged", () => {
    const fixture = harness(() => new Response(null, { status: 304 }));
    return Effect.gen(function* () {
      const page = yield* read("repos/octo/hello", '"v1"');
      expect(page).toMatchObject({ notModified: true, body: "", nextPage: null });
      expect(fixture.requests[0]?.headers["if-none-match"]).toBe('"v1"');
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("drops a character the size limit cuts, and still refuses a binary body", () => {
    const fixture = harness((request) =>
      request.url.endsWith("/binary")
        ? new Response(new Uint8Array([0xff, 0x61, 0x61]))
        : new Response("aé"),
    );
    return Effect.gen(function* () {
      const cut = yield* read("repos/octo/hello/text", undefined, 2);
      const binary = yield* read("repos/octo/hello/binary", undefined, 2).pipe(Effect.flip);
      expect(cut).toMatchObject({ body: "a", truncated: true });
      expect(binary.detail).toContain("binary file");
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("tells a missing resource from a failed read", () => {
    const fixture = harness((request) =>
      request.url.endsWith("/missing")
        ? new Response('{"message":"Not Found"}', { status: 404 })
        : new Response('{"message":"Server Error"}', { status: 500 }),
    );
    return Effect.gen(function* () {
      const missing = yield* read("repos/octo/hello/missing").pipe(Effect.flip);
      const broken = yield* read("repos/octo/hello/broken").pipe(Effect.flip);
      expect([missing.reason, broken.reason]).toEqual(["not-found", "failed"]);
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("scopes a read by the credential's fingerprint, never its token", () => {
    const fixture = harness(() => new Response("{}"));
    return Effect.gen(function* () {
      const reads = yield* GitHubRestReads.make;
      expect(yield* reads.credentialScope("github.com", "octo/hello")).toBe("credential-a");
    }).pipe(Effect.provide(fixture.layer));
  });
});
