import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { homeDirectoriesOf, isLegacyHome } from "../legacyHome.ts";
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
 * Before a server takes the default home, moves `~/.t3` into `~/.ahrena-code`. A named home
 * other than `~/.t3` is left as it is.
 */
export const migrateDefaultServerHome = Effect.fn("ServerHome.migrateDefaultServerHome")(function* (
  raw: string | undefined,
) {
  const userHome = yield* HostProcess.HomeDirectory;
  const path = yield* Path.Path;
  const named = raw?.trim();
  if (named && !isLegacyHome(userHome, path.resolve(yield* expandHomePath(named)))) return;
  const env = yield* HostProcess.Environment;
  const { home, legacy } = homeDirectoriesOf(userHome);
  const migration = yield* Effect.tryPromise({
    try: async () => {
      const { defaultServiceUnits, migrateServiceHome } = await import("../serviceLauncher.ts");
      return migrateServiceHome({ userHome, serviceUnits: await defaultServiceUnits(env) });
    },
    catch: (cause) => new ServerHomeMigrationError({ legacy, home, cause }),
  });
  if (migration.warning !== undefined) yield* Effect.logWarning(migration.warning);
  if (migration.status === "migrated") {
    yield* Effect.logInfo(`Moved ${legacy} into ${home}; ${legacy} now links to it.`);
  }
});
