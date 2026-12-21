import { assert, describe, it } from "@effect/vitest";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as NodePath from "@effect/platform-node/NodePath";
import * as Layer from "effect/Layer";

import { readSsoCache, ssoCacheFileName } from "./AwsSsoCache.ts";

const notFound = () =>
  Effect.fail(
    PlatformError.systemError({ _tag: "NotFound", module: "FileSystem", method: "read" }),
  );

const cache = (files: Readonly<Record<string, string>>) =>
  Layer.mergeAll(
    FileSystem.layerNoop({
      readFileString: (path) => {
        const body = files[path];
        return body === undefined ? notFound() : Effect.succeed(body);
      },
      stat: (path) =>
        files[path] === undefined
          ? notFound()
          : Effect.succeed({
              size: ByteSize.bytes(files[path]?.length ?? 0),
            } as FileSystem.File.Info),
    }),
    NodePath.layerPosix,
  );

describe("AwsSsoCache", () => {
  it("names the cache file after the sha1 of the session name or, for a legacy profile, of the start URL", () => {
    assert.match(
      ssoCacheFileName({ kind: "sso-session", name: "barte", startUrl: "x" }),
      /^[0-9a-f]{40}\.json$/,
    );
    assert.notStrictEqual(
      ssoCacheFileName({ kind: "sso-session", name: "barte", startUrl: "https://a" }),
      ssoCacheFileName({ kind: "legacy", name: "barte", startUrl: "https://a" }),
    );
  });

  it.effect("#518/AC-2 reads only expiresAt, never the token, whatever else the file holds", () =>
    Effect.gen(function* () {
      const key = {
        kind: "sso-session",
        name: "barte",
        startUrl: "https://barte.awsapps.com/start",
      } as const;
      const path = `/home/ada/.aws/sso/cache/${ssoCacheFileName(key)}`;
      const reading = yield* readSsoCache("/home/ada", key).pipe(
        Effect.provide(
          cache({
            [path]: JSON.stringify({
              accessToken: "SECRET-TOKEN-VALUE",
              expiresAt: "2026-12-20T10:00:00Z",
            }),
          }),
        ),
      );
      assert.deepStrictEqual(reading, { exists: true, expiresAt: "2026-12-20T10:00:00.000Z" });
      assert.notInclude(JSON.stringify(reading), "SECRET");
    }),
  );

  it.effect("#518/AC-2 tells a missing file from one without a readable expiresAt", () =>
    Effect.gen(function* () {
      const key = {
        kind: "sso-session",
        name: "barte",
        startUrl: "https://barte.awsapps.com/start",
      } as const;
      const path = `/home/ada/.aws/sso/cache/${ssoCacheFileName(key)}`;
      const missing = yield* readSsoCache("/home/ada", key).pipe(Effect.provide(cache({})));
      assert.deepStrictEqual(missing, { exists: false, expiresAt: null });
      const garbled = yield* readSsoCache("/home/ada", key).pipe(
        Effect.provide(cache({ [path]: "not json" })),
      );
      assert.deepStrictEqual(garbled, { exists: true, expiresAt: null });
    }),
  );

  it.effect("accepts the CLI's `UTC` suffix", () =>
    Effect.gen(function* () {
      const key = {
        kind: "legacy",
        name: "old",
        startUrl: "https://old.awsapps.com/start",
      } as const;
      const path = `/home/ada/.aws/sso/cache/${ssoCacheFileName(key)}`;
      const reading = yield* readSsoCache("/home/ada", key).pipe(
        Effect.provide(cache({ [path]: JSON.stringify({ expiresAt: "2026-12-20T10:00:00UTC" }) })),
      );
      assert.strictEqual(reading.expiresAt, "2026-12-20T10:00:00.000Z");
    }),
  );
});
