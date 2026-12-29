import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { readSsoCache, ssoCacheFileName } from "./AwsSsoCache.ts";

const KEY = { kind: "sso-session", name: "ops", startUrl: null } as const;

const withHome = <A, E, R>(
  use: (
    home: string,
    put: (name: string, body: string) => Effect.Effect<void>,
  ) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fileSystem.makeTempDirectoryScoped();
    const dir = path.join(home, ".aws", "sso", "cache");
    yield* fileSystem.makeDirectory(dir, { recursive: true });
    const put = (name: string, body: string) =>
      fileSystem.writeFileString(path.join(dir, name), body).pipe(Effect.orDie);
    return yield* use(home, put);
  }).pipe(Effect.scoped);

it.layer(NodeServices.layer)("AwsSsoCache", (it) => {
  it.effect("#549/AC-4 returns the expiry and nothing else of a cache file full of secrets", () =>
    withHome((home, put) =>
      Effect.gen(function* () {
        yield* put(
          ssoCacheFileName(KEY),
          JSON.stringify({
            accessToken: "SECRET-ACCESS-TOKEN",
            refreshToken: "SECRET-REFRESH-TOKEN",
            clientSecret: "SECRET-CLIENT-SECRET",
            expiresAt: "2026-01-01T00:00:00UTC",
          }),
        );
        const reading = yield* readSsoCache(home, KEY);
        assert.deepStrictEqual(reading, {
          exists: true,
          expiresAt: "2026-01-01T00:00:00.000Z",
          refreshable: false,
        });
        assert.notInclude(JSON.stringify(reading), "SECRET");
      }),
    ),
  );

  it.effect("tells a missing file from one that holds no usable expiry", () =>
    withHome((home, put) =>
      Effect.gen(function* () {
        const nothing = { expiresAt: null, refreshable: false } as const;
        assert.deepStrictEqual(yield* readSsoCache(home, KEY), { exists: false, ...nothing });
        yield* put(ssoCacheFileName(KEY), "{ not json");
        assert.deepStrictEqual(yield* readSsoCache(home, KEY), { exists: true, ...nothing });
        yield* put(ssoCacheFileName(KEY), `{"expiresAt":"${"x".repeat(100_000)}"}`);
        assert.deepStrictEqual(yield* readSsoCache(home, KEY), { exists: true, ...nothing });
      }),
    ),
  );

  it.effect(
    "#1017/AC-2 reports a refreshable token as a boolean and no token value leaves the reader",
    () =>
      withHome((home, put) =>
        Effect.gen(function* () {
          const secrets = {
            accessToken: "SECRET-ACCESS-TOKEN",
            refreshToken: "SECRET-REFRESH-TOKEN",
            clientId: "SECRET-CLIENT-ID",
            clientSecret: "SECRET-CLIENT-SECRET",
            expiresAt: "1970-01-01T00:05:00Z",
          };
          yield* put(
            ssoCacheFileName(KEY),
            JSON.stringify({ ...secrets, registrationExpiresAt: "1970-04-01T00:00:00Z" }),
          );
          const refreshable = yield* readSsoCache(home, KEY);
          assert.deepStrictEqual(refreshable, {
            exists: true,
            expiresAt: "1970-01-01T00:05:00.000Z",
            refreshable: true,
          });
          assert.notInclude(JSON.stringify(refreshable), "SECRET");
          yield* put(
            ssoCacheFileName(KEY),
            JSON.stringify({ ...secrets, registrationExpiresAt: "1969-12-31T00:00:00Z" }),
          );
          assert.isFalse((yield* readSsoCache(home, KEY)).refreshable);
          const { refreshToken: _dropped, ...withoutRefresh } = secrets;
          yield* put(
            ssoCacheFileName(KEY),
            JSON.stringify({ ...withoutRefresh, registrationExpiresAt: "1970-04-01T00:00:00Z" }),
          );
          const notRefreshable = yield* readSsoCache(home, KEY);
          assert.isFalse(notRefreshable.refreshable);
          assert.notInclude(JSON.stringify(notRefreshable), "SECRET");
        }),
      ),
  );

  it("names the file the way the CLI does: the session name, or the start URL of a legacy profile", () => {
    assert.strictEqual(
      ssoCacheFileName({ kind: "sso-session", name: "ops", startUrl: "https://ignored.example" }),
      "c62973cc56845b0e473e9e3c40b6e1f0a84662ef.json",
    );
    assert.strictEqual(
      ssoCacheFileName({ kind: "legacy", name: "old", startUrl: "https://a.awsapps.com/start" }),
      "254784cd8283bad6d3651b7b0e6d75a70cc632ab.json",
    );
  });
});
