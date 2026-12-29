// oxlint-disable effecttsgo/node-builtin-import -- the standalone service launcher runs this migration and has no Effect runtime
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const AHRENA_HOME_DIRECTORY = ".ahrena-code";
const LEGACY_HOME_DIRECTORY = ".t3";
export const LEGACY_HOME_JOURNAL_FILE = ".legacy-home-migration.json";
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

/**
 * The default home without migrating: `~/.ahrena-code` when it holds server state or no legacy
 * home exists, otherwise `~/.t3`. The SSH launch script applies the same rule.
 */
export function defaultHomeOf(userHome: string): string {
  const { home, legacy } = homeDirectoriesOf(userHome);
  if (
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
  | "kept-both"
  | "legacy-held";

export interface LegacyHomeMigration {
  readonly status: LegacyHomeMigrationStatus;
  /** The home to serve from. */
  readonly home: string;
  readonly legacy: string;
  readonly warning?: string;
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
async function tryAcquireSqliteLock(
  lockPath: string,
  busyTimeoutMs: number,
): Promise<{ readonly close: () => void } | undefined> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(lockPath);
  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}; BEGIN EXCLUSIVE;`);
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

async function linkLegacyHome(legacy: string, home: string): Promise<void> {
  const link = await lstatOrUndefined(legacy);
  if (link?.isSymbolicLink()) await NodeFSP.unlink(legacy);
  else if (link !== undefined) await NodeFSP.rmdir(legacy);
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  await NodeFSP.symlink(home, legacy, process.platform === "win32" ? "junction" : "dir");
}

/**
 * Moves `~/.t3` into `~/.ahrena-code` once and leaves `~/.t3` as a link to it. It runs only while
 * no server or boot service holds `~/.t3`, under that home's ownership lock, and a journal
 * written before the first move lets the next start finish an interrupted run.
 */
export async function migrateLegacyHome(
  options: LegacyHomeMigrationOptions,
): Promise<LegacyHomeMigration> {
  const { home, legacy } = homeDirectoriesOf(options.userHome);
  const journalPath = NodePath.join(home, LEGACY_HOME_JOURNAL_FILE);
  const outcome = (status: LegacyHomeMigrationStatus, served = home, warning?: string) => ({
    status,
    home: served,
    legacy,
    ...(warning === undefined ? {} : { warning }),
  });
  const pending = async () => {
    const link = await lstatOrUndefined(legacy);
    const journaled = (await lstatOrUndefined(journalPath)) !== undefined;
    if (link?.isSymbolicLink() && sameDirectory(legacy, home)) {
      // A run that stopped after linking only has its journal left to remove.
      if (journaled) await NodeFSP.rm(journalPath, { force: true });
      return outcome("already-migrated");
    }
    if (!journaled) {
      if (link === undefined) return outcome("no-legacy-home");
      if (homeHasServerState(home)) {
        return homeHasServerState(legacy)
          ? outcome(
              "kept-both",
              home,
              `Both ${legacy} and ${home} hold Ahrena Code server state. Using ${home}; ${legacy} was left untouched and nothing was merged.`,
            )
          : outcome("no-legacy-home");
      }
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
  if (migrationLock === undefined) return outcome("legacy-held", defaultHomeOf(options.userHome));
  try {
    // Another start may have finished the migration while this one waited for the lock.
    const finished = await pending();
    if (finished !== undefined) return finished;
    const link = await lstatOrUndefined(legacy);
    if (link !== undefined && (await options.legacyHeld(legacy))) {
      return outcome("legacy-held", legacy);
    }
    const source = link === undefined ? undefined : await NodeFSP.realpath(legacy);
    const ownerLockDir = source === undefined ? undefined : NodePath.join(source, "userdata");
    let ownerLock =
      ownerLockDir !== undefined && NodeFS.existsSync(ownerLockDir)
        ? await tryAcquireSqliteLock(NodePath.join(ownerLockDir, "server-owner.sqlite"), 0)
        : undefined;
    if (ownerLockDir !== undefined && NodeFS.existsSync(ownerLockDir) && ownerLock === undefined) {
      return outcome("legacy-held", legacy);
    }
    try {
      await writeJournal(journalPath, legacy, home);
      // Windows cannot rename a directory holding an open file.
      // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher has no Effect runtime.
      if (process.platform === "win32") {
        ownerLock?.close();
        ownerLock = undefined;
      }
      if (source !== undefined && source !== home) {
        await mergeInto(source, home, NodePath.join(home, PRE_MIGRATION_DIRECTORY), "");
        if (source !== legacy) await NodeFSP.rmdir(source).catch(() => undefined);
      }
      await linkLegacyHome(legacy, home);
    } finally {
      ownerLock?.close();
    }
    await NodeFSP.rm(journalPath, { force: true });
    return outcome("migrated");
  } finally {
    migrationLock.close();
  }
}
