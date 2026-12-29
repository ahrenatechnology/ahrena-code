// oxlint-disable effecttsgo/node-builtin-import -- the standalone service launcher runs this migration and has no Effect runtime
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const AHRENA_HOME_DIRECTORY = ".ahrena-code";
const LEGACY_HOME_DIRECTORY = ".t3";
export const LEGACY_HOME_JOURNAL_FILE = ".legacy-home-migration.json";
export const LEGACY_HOME_MIGRATED_FILE = ".legacy-home-migrated";
const PRE_MIGRATION_DIRECTORY = ".pre-migration";
const MIGRATION_LOCK_FILE = ".legacy-home-migration.lock";
const MIGRATION_LOCK_WAIT_MS = 60_000;
const SERVER_STATE_FILES = ["statev2.sqlite", "state.sqlite"] as const;

export const homeDirectoriesOf = (userHome: string) => ({
  home: NodePath.join(userHome, AHRENA_HOME_DIRECTORY),
  legacy: NodePath.join(userHome, LEGACY_HOME_DIRECTORY),
});

/** Whether `directory` names `~/.t3`, which an explicit setting treats as the legacy default. */
export const isLegacyHome = (userHome: string, directory: string): boolean =>
  NodePath.resolve(directory) === homeDirectoriesOf(userHome).legacy;

const homeHasServerState = (directory: string): boolean =>
  SERVER_STATE_FILES.some((file) => NodeFS.existsSync(NodePath.join(directory, "userdata", file)));

/** With no home named, Ahrena serves from `~/.ahrena-code`: `~/.t3` may be T3 Code's own home. */
export const defaultHomeOf = (userHome: string): string => homeDirectoriesOf(userHome).home;

/**
 * The home a named `~/.t3` resolves to without migrating: `~/.ahrena-code` once migrated, when it
 * holds server state or when no legacy home exists, otherwise `~/.t3`. The SSH launch script
 * applies the same rule.
 */
export function namedLegacyHomeOf(userHome: string): string {
  const { home, legacy } = homeDirectoriesOf(userHome);
  if (
    NodeFS.existsSync(NodePath.join(home, LEGACY_HOME_MIGRATED_FILE)) ||
    homeHasServerState(home) ||
    NodeFS.existsSync(NodePath.join(home, LEGACY_HOME_JOURNAL_FILE)) ||
    !NodeFS.existsSync(legacy)
  ) {
    return home;
  }
  return sameDirectory(legacy, home) ? home : legacy;
}

function sameDirectory(left: string, right: string): boolean {
  try {
    return NodeFS.realpathSync(left) === NodeFS.realpathSync(right);
  } catch {
    return false;
  }
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A unit's text with every path into the legacy home moved under the new one. */
export function rewriteServiceUnitHome(contents: string, legacy: string, home: string): string {
  return contents.replace(
    new RegExp(`${escapeRegExp(legacy)}(?=[\\\\/"'<\\s]|$)`, "gm"),
    () => home,
  );
}

export type LegacyHomeMigrationStatus =
  | "no-legacy-home"
  | "already-migrated"
  | "migrated"
  | "legacy-held";

export interface LegacyHomeMigration {
  readonly status: LegacyHomeMigrationStatus;
  /** The home to serve from. */
  readonly home: string;
  readonly legacy: string;
}

export interface LegacyHomeMigrationOptions {
  readonly userHome: string;
  /** Whether a server or boot service holds the legacy home. */
  readonly legacyHeld: (legacy: string) => Promise<boolean>;
  readonly lockWaitMs?: number;
}

async function lstatOrUndefined(target: string): Promise<NodeFS.Stats | undefined> {
  try {
    return await NodeFSP.lstat(target);
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
    throw cause;
  }
}

// An exclusive SQLite transaction: the OS drops it when its holder dies, so a crash never blocks.
// The journal stays in memory, so a lock file the migration moves leaves no journal behind.
async function tryAcquireSqliteLock(
  lockPath: string,
  busyTimeoutMs: number,
): Promise<{ readonly close: () => void } | undefined> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(lockPath);
  try {
    db.exec(
      `PRAGMA busy_timeout = ${busyTimeoutMs}; PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE;`,
    );
    return db;
  } catch (cause) {
    db.close();
    if (cause instanceof Error && "errcode" in cause && cause.errcode === 5) return undefined;
    throw cause;
  }
}

async function moveEntry(source: string, destination: string): Promise<void> {
  try {
    await NodeFSP.rename(source, destination);
    return;
  } catch (cause) {
    if (!(cause instanceof Error && "code" in cause && cause.code === "EXDEV")) throw cause;
  }
  // Across devices the copy lands under a temporary name, so the destination only ever holds a
  // complete entry, and the source goes only once that entry is in place.
  const staging = NodePath.join(
    NodePath.dirname(destination),
    `.migrating-${NodePath.basename(destination)}`,
  );
  await NodeFSP.rm(staging, { recursive: true, force: true });
  await NodeFSP.cp(source, staging, {
    recursive: true,
    preserveTimestamps: true,
    verbatimSymlinks: true,
  });
  await NodeFSP.rename(staging, destination);
  await NodeFSP.rm(source, { recursive: true, force: true });
}

/**
 * Moves every entry of `source` into `destination`. Directories on both sides merge; on any other
 * clash the legacy entry wins and the destination's goes under `.pre-migration`. Each step reads
 * the disk rather than the journal, so an interrupted run resumes by running again.
 */
async function mergeInto(
  source: string,
  destination: string,
  aside: string,
  relative: string,
): Promise<void> {
  for (const name of await NodeFSP.readdir(source)) {
    const from = NodePath.join(source, name);
    const to = NodePath.join(destination, name);
    const existing = await lstatOrUndefined(to);
    if (existing === undefined) {
      await moveEntry(from, to);
      continue;
    }
    const incoming = await NodeFSP.lstat(from);
    if (incoming.isDirectory() && existing.isDirectory()) {
      await mergeInto(from, to, aside, NodePath.join(relative, name));
      await NodeFSP.rmdir(from);
      continue;
    }
    const kept = NodePath.join(aside, relative, name);
    if ((await lstatOrUndefined(kept)) === undefined) {
      await NodeFSP.mkdir(NodePath.dirname(kept), { recursive: true });
      await NodeFSP.rename(to, kept);
    } else {
      // The destination's own entry is already aside, so this one is an earlier run's copy.
      await NodeFSP.rm(to, { recursive: true, force: true });
    }
    await moveEntry(from, to);
  }
}

async function writeJournal(journalPath: string, legacy: string, home: string): Promise<void> {
  const staging = `${journalPath}.tmp`;
  await NodeFSP.writeFile(staging, `${JSON.stringify({ from: legacy, to: home })}\n`);
  await NodeFSP.rename(staging, journalPath);
}

async function recordMigrated(home: string): Promise<void> {
  await NodeFSP.mkdir(home, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(home, LEGACY_HOME_MIGRATED_FILE), "");
}

/**
 * Moves every entry of `~/.t3` into `~/.ahrena-code` once, removes the emptied `~/.t3`, and
 * records it so no later start looks at `~/.t3` again. A held `~/.t3` is left unrecorded for a
 * later start, and a journal lets the next start finish an interrupted run.
 */
export async function migrateLegacyHome(
  options: LegacyHomeMigrationOptions,
): Promise<LegacyHomeMigration> {
  const { home, legacy } = homeDirectoriesOf(options.userHome);
  const journalPath = NodePath.join(home, LEGACY_HOME_JOURNAL_FILE);
  const outcome = (status: LegacyHomeMigrationStatus) => ({ status, home, legacy });
  const finish = async (status: LegacyHomeMigrationStatus) => {
    await recordMigrated(home);
    await NodeFSP.rm(journalPath, { force: true });
    return outcome(status);
  };
  const pending = async () => {
    if ((await lstatOrUndefined(NodePath.join(home, LEGACY_HOME_MIGRATED_FILE))) !== undefined) {
      await NodeFSP.rm(journalPath, { force: true });
      return outcome("already-migrated");
    }
    if ((await lstatOrUndefined(journalPath)) === undefined && !NodeFS.existsSync(legacy)) {
      const link = await lstatOrUndefined(legacy);
      if (link !== undefined) await NodeFSP.unlink(legacy);
      return finish("no-legacy-home");
    }
    return undefined;
  };

  const settled = await pending();
  if (settled !== undefined) return settled;
  await NodeFSP.mkdir(home, { recursive: true });
  const migrationLock = await tryAcquireSqliteLock(
    NodePath.join(home, MIGRATION_LOCK_FILE),
    options.lockWaitMs ?? MIGRATION_LOCK_WAIT_MS,
  );
  if (migrationLock === undefined) return outcome("legacy-held");
  try {
    // Another start may have finished the migration while this one waited for the lock.
    const finished = await pending();
    if (finished !== undefined) return finished;
    const link = await lstatOrUndefined(legacy);
    if (link === undefined) return await finish("migrated");
    // A link an earlier version left to this home holds nothing of its own.
    if (link.isSymbolicLink() && sameDirectory(legacy, home)) {
      await NodeFSP.unlink(legacy);
      return await finish("migrated");
    }
    if (await options.legacyHeld(legacy)) return outcome("legacy-held");
    const source = await NodeFSP.realpath(legacy);
    const ownerLockDir = NodePath.join(source, "userdata");
    let ownerLock = NodeFS.existsSync(ownerLockDir)
      ? await tryAcquireSqliteLock(NodePath.join(ownerLockDir, "server-owner.sqlite"), 0)
      : undefined;
    if (NodeFS.existsSync(ownerLockDir) && ownerLock === undefined) return outcome("legacy-held");
    try {
      await writeJournal(journalPath, legacy, home);
      // Windows cannot rename a directory holding an open file.
      // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
      if (process.platform === "win32") {
        ownerLock?.close();
        ownerLock = undefined;
      }
      await mergeInto(source, home, NodePath.join(home, PRE_MIGRATION_DIRECTORY), "");
      if (link.isSymbolicLink()) await NodeFSP.unlink(legacy);
      await NodeFSP.rmdir(source);
    } finally {
      ownerLock?.close();
    }
    return await finish("migrated");
  } finally {
    migrationLock.close();
  }
}
