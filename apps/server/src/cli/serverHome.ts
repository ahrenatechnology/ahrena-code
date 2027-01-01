import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { closePreMigration, homeDirectoriesOf, isLegacyHome } from "../legacyHome.ts";
import { expandHomePath } from "../os-jank.ts";

export class ServerHomeMigrationError extends Schema.TaggedError<ServerHomeMigrationError>()(
  "ServerHomeMigrationError",
  { legacy: Schema.String, home: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not move ${this.legacy} into ${this.home}. Nothing was deleted, and the next start resumes the move.`;
  }
}

/**
 * Closes `~/.ahrena-code/.pre-migration` to other users and reports the owned-memory copies kept
 * there. A failure is logged and never stops the server.
 */
const closeDefaultPreMigration = Effect.fn("ServerHome.closeDefaultPreMigration")(function* (
  home: string,
) {
  const closed = yield* Effect.promise(() =>
    closePreMigration(home).then(
      (copies) => ({ copies, code: undefined }),
      (cause: unknown) => ({
        copies: [],
        code: cause instanceof Error && "code" in cause ? String(cause.code) : "unknown",
      }),
    ),
  );
  if (closed.code !== undefined) {
    yield* Effect.logWarning("could not close the pre-migration copy to other users", {
      home,
      code: closed.code,
    });
  }
  for (const copy of closed.copies) {
    yield* Effect.logWarning(
      "a legacy owned-memory copy is kept aside; move it back over userdata/owned-memory to recover it",
      { copy },
    );
  }
});

/**
 * Before a server takes the default home, moves `~/.t3` into `~/.ahrena-code`. A named home
 * other than `~/.t3` is left as it is; `.pre-migration` is closed on every start either way.
 */
export const migrateDefaultServerHome = Effect.fn("ServerHome.migrateDefaultServerHome")(function* (
  raw: string | undefined,
) {
  const userHome = yield* HostProcess.HomeDirectory;
  const path = yield* Path.Path;
  const { home, legacy } = homeDirectoriesOf(userHome);
  const named = raw?.trim();
  if (!named || isLegacyHome(userHome, path.resolve(yield* expandHomePath(named)))) {
    const env = yield* HostProcess.Environment;
    const migration = yield* Effect.tryPromise({
      try: async () => {
        const { defaultServiceUnits, migrateServiceHome } = await import("../serviceLauncher.ts");
        return migrateServiceHome({
          userHome,
          serviceUnits: await defaultServiceUnits(env),
          legacyServiceUnits: await defaultServiceUnits(env, true),
        });
      },
      catch: (cause) => new ServerHomeMigrationError({ legacy, home, cause }),
    });
    if (migration.status === "migrated") yield* Effect.logInfo(`Moved ${legacy} into ${home}.`);
  }
  yield* closeDefaultPreMigration(home);
});
