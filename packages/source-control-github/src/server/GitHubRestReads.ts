import {
  SourceControlRestReadError,
  type SourceControlRestReads,
} from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";

import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

const nextPageOf = (link: string | undefined) => {
  const next = link?.split(",").find((part) => part.includes('rel="next"'));
  const page = next?.match(/[?&]page=(\d+)/)?.[1];
  return page === undefined ? null : Number(page);
};

export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;

  const get: SourceControlRestReads["get"] = Effect.fn("GitHubRestReads.get")(function* (input) {
    const response = yield* api
      .withRepositoryAccount(
        input,
        api.rest({
          host: input.host,
          operation: "restRead",
          path: input.path,
          ...(input.ifNoneMatch === undefined ? {} : { ifNoneMatch: input.ifNoneMatch }),
          ...(input.maxResponseBytes === undefined
            ? {}
            : { maxResponseBytes: input.maxResponseBytes }),
        }),
      )
      .pipe(
        Effect.mapError(
          (error) =>
            new SourceControlRestReadError({
              host: input.host,
              reason: error._tag === "GitHubApiNotFoundError" ? "not-found" : "failed",
              detail: error.message,
            }),
        ),
      );
    if (response.invalidUtf8) {
      return yield* new SourceControlRestReadError({
        host: input.host,
        reason: "failed",
        detail: "GitHub answered with a binary file, which cannot be returned as text.",
      });
    }
    const notModified = response.status === 304;
    return {
      notModified,
      body: notModified ? "" : response.body,
      etag: response.headers["etag"] ?? null,
      nextPage: nextPageOf(response.headers["link"]),
      truncated: response.truncated,
    };
  });

  return {
    credentialScope: (host, repository) =>
      policy.credential(host, { repository }).pipe(
        Effect.map((held) => held.fingerprint),
        Effect.orElseSucceed(() => ""),
      ),
    get,
  } satisfies SourceControlRestReads;
});
