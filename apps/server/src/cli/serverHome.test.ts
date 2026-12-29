import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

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
});
