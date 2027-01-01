import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { homeDirectoriesOf, isLegacyHome, repairMigratedCheckouts } from "../legacyHome.ts";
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
  const { home, legacy } = homeDirectoriesOf(userHome);
  const warnSkipped = (skipped: ReadonlyArray<string> | undefined) =>
    skipped === undefined || skipped.length === 0
      ? Effect.void
      : Effect.logWarning(
          `Could not repair these checkouts after moving ${legacy} into ${home}:\n  ${skipped.join("\n  ")}`,
        );
  if (named) {
    const resolved = path.resolve(yield* expandHomePath(named));
    if (resolved === home) {
      // A failed repair must not keep the server from its home; the next start tries again.
      return yield* Effect.tryPromise({
        try: () => repairMigratedCheckouts(userHome),
        catch: (cause) => new ServerHomeMigrationError({ legacy, home, cause }),
      }).pipe(
        Effect.flatMap(warnSkipped),
        Effect.catch((error) =>
          Effect.logWarning(`Could not repair the checkouts under ${home}.`, error.cause),
        ),
      );
    }
    if (!isLegacyHome(userHome, resolved)) return;
  }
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
  yield* warnSkipped(migration.skippedWorktrees);
});
