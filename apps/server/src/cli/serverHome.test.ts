import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeSqlite from "node:sqlite";

import { resolveBaseDir } from "../os-jank.ts";
import { migrateDefaultServerHome } from "./serverHome.ts";

it.layer(NodeServices.layer)("server home migration", (it) => {
  const legacyHomeWithState = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userHome = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-server-home-" }),
    );
    const legacy = path.join(userHome, ".t3");
    yield* fileSystem.makeDirectory(path.join(legacy, "userdata"), { recursive: true });
    yield* fileSystem.writeFileString(path.join(legacy, "userdata", "statev2.sqlite"), "db");
    return { userHome, legacy, home: path.join(userHome, ".ahrena-code") };
  });
  // No HOME: the service units the migration looks for stay out of reach of the real user's.
  const inHome =
    (userHome: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(HostProcess.HomeDirectory, userHome),
        Effect.provideService(HostProcess.Environment, {}),
      );

  it.effect(
    "#1051/AC-1 migrates for no home or ~/.t3, leaves no ~/.t3, and never migrates for another named home",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const named = yield* legacyHomeWithState;
        yield* migrateDefaultServerHome(`${named.userHome}/elsewhere`).pipe(inHome(named.userHome));
        assert.isFalse(yield* fileSystem.exists(named.home));

        yield* migrateDefaultServerHome("~/.t3").pipe(inHome(named.userHome));
        assert.isFalse(yield* fileSystem.exists(named.legacy));
        assert.equal(
          yield* fileSystem.readFileString(`${named.home}/userdata/statev2.sqlite`),
          "db",
        );

        const unnamed = yield* legacyHomeWithState;
        yield* migrateDefaultServerHome(undefined).pipe(inHome(unnamed.userHome));
        assert.equal(
          yield* fileSystem.readFileString(`${unnamed.home}/userdata/statev2.sqlite`),
          "db",
        );
        assert.isFalse(yield* fileSystem.exists(unnamed.legacy));
      }),
  );

  it.effect(
    "#1051/AC-4 starts a server with no home on ~/.ahrena-code while ~/.t3 is held, and migrates on a later start",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const homes = yield* legacyHomeWithState;
        const owner = new NodeSqlite.DatabaseSync(`${homes.legacy}/userdata/server-owner.sqlite`);
        owner.exec("BEGIN EXCLUSIVE;");
        const served = yield* Effect.gen(function* () {
          yield* migrateDefaultServerHome(undefined);
          return yield* resolveBaseDir(undefined);
        }).pipe(inHome(homes.userHome), Effect.ensuring(Effect.sync(() => owner.close())));

        assert.equal(served, homes.home);
        assert.equal(
          yield* fileSystem.readFileString(`${homes.legacy}/userdata/statev2.sqlite`),
          "db",
        );
        assert.isFalse(yield* fileSystem.exists(`${homes.home}/.legacy-home-migrated`));
        assert.isFalse(yield* fileSystem.exists(`${homes.home}/userdata/statev2.sqlite`));

        yield* migrateDefaultServerHome(undefined).pipe(inHome(homes.userHome));
        assert.isFalse(yield* fileSystem.exists(homes.legacy));
        assert.equal(
          yield* fileSystem.readFileString(`${homes.home}/userdata/statev2.sqlite`),
          "db",
        );
      }),
  );
  it.effect(
    "#1361/AC-3 a server named on ~/.ahrena-code repairs a home migrated before the fix once, and moves no ~/.t3",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const homes = yield* legacyHomeWithState;
        const marker = `${homes.home}/.legacy-home-migrated`;
        yield* fileSystem.makeDirectory(homes.home, { recursive: true });
        yield* fileSystem.writeFileString(marker, "");

        yield* migrateDefaultServerHome("~/.ahrena-code").pipe(inHome(homes.userHome));

        assert.deepEqual(JSON.parse(yield* fileSystem.readFileString(marker)), {
          checkoutRepair: 1,
        });
        assert.equal(
          yield* fileSystem.readFileString(`${homes.legacy}/userdata/statev2.sqlite`),
          "db",
        );
      }),
  );
});
