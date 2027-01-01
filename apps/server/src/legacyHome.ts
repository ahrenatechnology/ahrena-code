// oxlint-disable effecttsgo/node-builtin-import -- the standalone service launcher runs this migration and has no Effect runtime
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { instanceClaudeConfigDirs } from "./ahrena/readRoots.ts";
import { SERVICE_ENV_FILE } from "./cloud/serviceProtocol.ts";

const AHRENA_HOME_DIRECTORY = ".ahrena-code";
const LEGACY_HOME_DIRECTORY = ".t3";
export const LEGACY_HOME_JOURNAL_FILE = ".legacy-home-migration.json";
export const LEGACY_HOME_MIGRATED_FILE = ".legacy-home-migrated";
const PRE_MIGRATION_DIRECTORY = ".pre-migration";
const MIGRATION_LOCK_FILE = ".legacy-home-migration.lock";
const MIGRATION_LOCK_WAIT_MS = 60_000;
const SERVER_STATE_FILES = ["statev2.sqlite", "state.sqlite"] as const;
// Raised when the checkout repair learns something a home migrated by an earlier version lacks.
const CHECKOUT_REPAIR = 1;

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

/** Renames each `T3CODE_*` variable `pattern` names to `AHRENA_CODE_*` unless that is set too. */
function renameLegacyVariables(contents: string, pattern: RegExp): string {
  const named = new Set(Array.from(contents.matchAll(pattern), (match) => match[2]));
  return contents.replace(pattern, (match, lead: string, name: string) => {
    const renamed = name.replace(/^T3CODE_/, "AHRENA_CODE_");
    return renamed === name || named.has(renamed) ? match : `${lead}${renamed}`;
  });
}

/** A unit's text naming the `AHRENA_CODE_*` variables where an older Ahrena wrote T3 Code's. */
export const renameServiceUnitVariables = (contents: string): string =>
  renameLegacyVariables(contents, /(^Environment=|<key>)([A-Za-z_][A-Za-z0-9_]*)(?==|<\/key>)/gm);

// Only the old default moves: a port the user chose stays where they put it.
const LEGACY_DEFAULT_PORT_ENTRY = /^(\s*(?:T3CODE|AHRENA_CODE)_PORT\s*=\s*)3773(?=\s*$)/gm;
const DEFAULT_PORT = 3780;

/**
 * Renames the moved `service.env` to Ahrena's variables, so nothing reads `T3CODE_*` again, and
 * moves a port left at the old default 3773 to 3780.
 */
async function rehomeServiceEnvironment(home: string): Promise<void> {
  const file = NodePath.join(home, SERVICE_ENV_FILE);
  const contents = await NodeFSP.readFile(file, "utf8").catch((cause: unknown) => {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
    throw cause;
  });
  if (contents === undefined) return;
  const next = renameLegacyVariables(contents, /^(\s*)([A-Za-z_][A-Za-z0-9_]*)(?=\s*=)/gm).replace(
    LEGACY_DEFAULT_PORT_ENTRY,
    (_match, lead: string) => `${lead}${DEFAULT_PORT}`,
  );
  if (next !== contents) await NodeFSP.writeFile(file, next);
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
  /** The moved checkouts this run could not repair. */
  readonly skippedWorktrees?: ReadonlyArray<string>;
}

export interface LegacyHomeMigrationOptions {
  readonly userHome: string;
  /** Whether a server or boot service holds the legacy home. */
  readonly legacyHeld: (legacy: string) => Promise<boolean>;
  readonly lockWaitMs?: number;
  /** The launcher's environment, whose `CLAUDE_CONFIG_DIR` names the default Claude home. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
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

interface ClaudeProjectClash {
  readonly from: string;
  readonly to: string;
}

interface MigrationRecord {
  readonly checkoutRepair?: number;
  readonly skippedWorktrees?: ReadonlyArray<string>;
  readonly claudeProjectClashes?: ReadonlyArray<ClaudeProjectClash>;
}

async function readMigrationRecord(home: string): Promise<MigrationRecord | undefined> {
  const text = await NodeFSP.readFile(NodePath.join(home, LEGACY_HOME_MIGRATED_FILE), "utf8").catch(
    (cause: unknown) => {
      if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
      throw cause;
    },
  );
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object") return {};
    const { checkoutRepair, claudeProjectClashes } = parsed as Record<string, unknown>;
    return {
      ...(typeof checkoutRepair === "number" ? { checkoutRepair } : {}),
      // Carried back as the earlier version wrote them.
      ...(Array.isArray(claudeProjectClashes)
        ? { claudeProjectClashes: claudeProjectClashes as ReadonlyArray<ClaudeProjectClash> }
        : {}),
    };
  } catch {
    // An earlier version marked a clean migration with an empty file.
    return {};
  }
}

async function recordMigrated(
  home: string,
  skippedWorktrees: ReadonlyArray<string>,
  claudeProjectClashes: ReadonlyArray<ClaudeProjectClash> = [],
): Promise<void> {
  await NodeFSP.mkdir(home, { recursive: true });
  const record = {
    checkoutRepair: CHECKOUT_REPAIR,
    ...(skippedWorktrees.length === 0 ? {} : { skippedWorktrees }),
    ...(claudeProjectClashes.length === 0 ? {} : { claudeProjectClashes }),
  };
  await NodeFSP.writeFile(
    NodePath.join(home, LEGACY_HOME_MIGRATED_FILE),
    `${JSON.stringify(record)}\n`,
  );
}

const SQLITE_HEADER = "SQLite format 3\0";

async function isSqliteDatabase(file: string): Promise<boolean> {
  const handle = await NodeFSP.open(file, "r").catch(() => undefined);
  if (handle === undefined) return false;
  try {
    const header = Buffer.alloc(SQLITE_HEADER.length);
    await handle.read(header, 0, header.length, 0);
    return header.toString("latin1") === SQLITE_HEADER;
  } finally {
    await handle.close();
  }
}

/** Points every path into `legacy` at the same path under `home`; any other value is kept. */
function rehome(value: unknown, legacy: string, home: string): unknown {
  if (typeof value === "string") {
    return value === legacy || value.startsWith(legacy + NodePath.sep)
      ? home + value.slice(legacy.length)
      : value;
  }
  if (Array.isArray(value)) return value.map((entry) => rehome(entry, legacy, home));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, rehome(entry, legacy, home)]),
    );
  }
  return value;
}

function rehomeStoredValue(stored: string, legacy: string, home: string): string {
  const plain = rehome(stored, legacy, home) as string;
  if (plain !== stored) return plain;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return stored;
  }
  if (parsed === null || typeof parsed !== "object") return stored;
  const rehomed = JSON.stringify(rehome(parsed, legacy, home));
  return rehomed === JSON.stringify(parsed) ? stored : rehomed;
}

type StateDatabase = InstanceType<typeof import("node:sqlite").DatabaseSync>;

/**
 * The plain tables whose text the migration may rewrite. Virtual tables reject a direct write and
 * their shadow tables belong to them: the server's triggers re-index what changes beneath them. A
 * table whose trigger refuses updates is an append-only record and keeps its history as written.
 */
function rehomeableTables(db: StateDatabase) {
  const tables = db
    .prepare(`SELECT name, type, wr FROM pragma_table_list WHERE schema = 'main'`)
    .all()
    .map((row) => ({ name: String(row.name), type: String(row.type), withoutRowid: row.wr === 1 }));
  const virtual = tables.filter((table) => table.type === "virtual").map((table) => table.name);
  const refusing = new Set(
    db
      .prepare(
        `SELECT tbl_name FROM sqlite_schema WHERE type = 'trigger' AND sql LIKE '%BEFORE UPDATE%' AND sql LIKE '%RAISE(%'`,
      )
      .all()
      .map((row) => String(row.tbl_name)),
  );
  return tables.filter(
    (table) =>
      table.type === "table" &&
      !table.name.startsWith("sqlite_") &&
      !virtual.some((name) => table.name.startsWith(`${name}_`)) &&
      !refusing.has(table.name),
  );
}

const quoteIdentifier = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * Rewrites the stored paths into the legacy home in every text column, in one transaction. A
 * value already rewritten no longer names `legacy`, so a rerun after a crash changes nothing twice.
 */
async function rehomeStoredPaths(home: string, legacy: string): Promise<void> {
  const file = NodePath.join(home, "userdata", "statev2.sqlite");
  if (!(await isSqliteDatabase(file))) return;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file);
  const needle = JSON.stringify(legacy).slice(1, -1);
  try {
    db.exec("BEGIN IMMEDIATE");
    for (const table of rehomeableTables(db)) {
      const name = quoteIdentifier(table.name);
      const columns = db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table.name);
      for (const { name: columnName } of columns) {
        const column = quoteIdentifier(String(columnName));
        const matching = `typeof(${column}) = 'text' AND instr(${column}, ?) > 0`;
        // A table without rowids is addressed by the value itself; equal values rewrite alike.
        const key = table.withoutRowid ? column : "rowid";
        const update = db.prepare(`UPDATE ${name} SET ${column} = ? WHERE ${key} = ?`);
        const rows = db
          .prepare(
            `SELECT DISTINCT ${key} AS id, ${column} AS stored FROM ${name} WHERE ${matching}`,
          )
          .all(needle);
        for (const row of rows) {
          const stored = String(row.stored);
          const rehomed = rehomeStoredValue(stored, legacy, home);
          if (rehomed !== stored) update.run(rehomed, row.id as string | number);
        }
      }
    }
    db.exec("COMMIT");
  } catch (cause) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw cause;
  } finally {
    db.close();
  }
}

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const gitEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));

/**
 * The linked worktrees under `worktrees` at any depth, such as `<project>/<session>/<repository>`.
 * A checkout's own tree, submodules included, is never walked.
 */
async function linkedWorktreesUnder(worktrees: string): Promise<ReadonlyArray<string>> {
  const found: Array<string> = [];
  const visit = async (directory: string) => {
    const dotGit = await lstatOrUndefined(NodePath.join(directory, ".git"));
    if (dotGit?.isFile()) found.push(directory);
    if (dotGit !== undefined) return;
    const entries = await NodeFSP.readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) await visit(NodePath.join(directory, entry.name));
    }
  };
  await visit(worktrees);
  return found.toSorted();
}

/** The git dirs of a checkout's submodules, nested ones included, under `<admin>/modules`. */
async function submoduleGitDirsUnder(modules: string): Promise<ReadonlyArray<string>> {
  const found: Array<string> = [];
  const visit = async (directory: string) => {
    const entries = await NodeFSP.readdir(directory, { withFileTypes: true }).catch(() => []);
    if (entries.some((entry) => entry.isFile() && entry.name === "config")) {
      found.push(directory);
      await visit(NodePath.join(directory, "modules"));
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) await visit(NodePath.join(directory, entry.name));
    }
  };
  await visit(modules);
  return found;
}

/**
 * Points each submodule whose `core.worktree` resolves into `legacy` at the same place under
 * `home`, in the form git wrote it; `git worktree repair` leaves submodules alone.
 */
async function rehomeSubmoduleWorktrees(
  adminDirectory: string,
  legacy: string,
  home: string,
): Promise<void> {
  for (const gitDir of await submoduleGitDirsUnder(NodePath.join(adminDirectory, "modules"))) {
    const config = NodePath.join(gitDir, "config");
    // Run from the home: inside the git dir, its stale core.worktree stops git before it reads.
    const git = (...args: ReadonlyArray<string>) =>
      execFile("git", ["config", "--file", config, ...args], { cwd: home, env: gitEnv() });
    const value = await git("--get", "core.worktree").then(
      ({ stdout }) => stdout.trim(),
      () => undefined,
    );
    if (value === undefined || value === "") continue;
    const target = NodePath.resolve(gitDir, value);
    const moved = rehome(target, legacy, home) as string;
    if (moved === target) continue;
    const next = NodePath.isAbsolute(value)
      ? moved
      : NodePath.relative(gitDir, moved).split(NodePath.sep).join("/");
    await git("core.worktree", next);
  }
}

/**
 * Points each moved worktree's repository back at it with `git worktree repair`, and its
 * submodules at their new place. A worktree whose repository is gone, or whose repair fails, is
 * returned so the record names it.
 */
async function repairMovedWorktrees(home: string, legacy: string): Promise<ReadonlyArray<string>> {
  const skipped: Array<string> = [];
  for (const worktree of await linkedWorktreesUnder(NodePath.join(home, "worktrees"))) {
    const pointer = await NodeFSP.readFile(NodePath.join(worktree, ".git"), "utf8");
    const adminDirectory = NodePath.resolve(worktree, pointer.replace(/^gitdir:\s*/, "").trim());
    const backLink = await NodeFSP.readFile(NodePath.join(adminDirectory, "gitdir"), "utf8").catch(
      () => undefined,
    );
    if (backLink === undefined) {
      skipped.push(worktree);
      continue;
    }
    // A failed repair must not hold the home back; the record names the worktree instead.
    const repaired = await (
      rehome(backLink.trim(), legacy, home) === backLink.trim()
        ? Promise.resolve()
        : execFile("git", ["worktree", "repair"], { cwd: worktree, env: gitEnv() })
    )
      .then(() => rehomeSubmoduleWorktrees(adminDirectory, legacy, home))
      .then(
        () => true,
        () => false,
      );
    if (!repaired) skipped.push(worktree);
  }
  return skipped;
}

/**
 * Repairs the moved checkouts once more on a home an earlier version migrated, which missed
 * deeper checkouts and submodules, and records it so no later start walks them again. Returns the
 * checkouts it could not repair, or `undefined` when there was nothing to do.
 */
async function repairMigratedHome(
  home: string,
  legacy: string,
  lockWaitMs: number,
): Promise<ReadonlyArray<string> | undefined> {
  const outdated = async () => {
    const record = await readMigrationRecord(home);
    return record !== undefined && (record.checkoutRepair ?? 0) < CHECKOUT_REPAIR
      ? record
      : undefined;
  };
  if ((await outdated()) === undefined) return undefined;
  const lock = await tryAcquireSqliteLock(NodePath.join(home, MIGRATION_LOCK_FILE), lockWaitMs);
  if (lock === undefined) return undefined;
  try {
    const record = await outdated();
    if (record === undefined) return undefined;
    const skippedWorktrees = await repairMovedWorktrees(home, legacy);
    await recordMigrated(home, skippedWorktrees, record.claudeProjectClashes);
    return skippedWorktrees;
  } finally {
    lock.close();
  }
}

/**
 * On a home an earlier version migrated, repairs the moved checkouts it missed, once. A server
 * started on `~/.ahrena-code` by name runs this, since it never runs the migration itself.
 */
export async function repairMigratedCheckouts(
  userHome: string,
): Promise<ReadonlyArray<string> | undefined> {
  const { home, legacy } = homeDirectoriesOf(userHome);
  return repairMigratedHome(home, legacy, MIGRATION_LOCK_WAIT_MS);
}

/** The folder name Claude Code keeps a cwd's transcripts under, in `<config dir>/projects`. */
const claudeProjectFolderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

/** `~/.claude`, the launcher's `CLAUDE_CONFIG_DIR`, and each Claude instance's home in settings. */
async function claudeConfigDirs(
  userHome: string,
  home: string,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<ReadonlyArray<string>> {
  const dirs = [NodePath.join(userHome, ".claude")];
  const inherited = environment.CLAUDE_CONFIG_DIR?.trim();
  if (inherited) dirs.push(inherited);
  const settings = await NodeFSP.readFile(NodePath.join(home, "userdata", "settings.json"), "utf8")
    .then((text) => JSON.parse(text) as unknown)
    .catch(() => undefined);
  const instances =
    settings !== null && typeof settings === "object" && "providerInstances" in settings
      ? settings.providerInstances
      : undefined;
  if (instances !== null && typeof instances === "object") {
    // A malformed entry or a secret it cannot read leaves that home out rather than the migration.
    try {
      dirs.push(...(instanceClaudeConfigDirs(Object.values(instances), userHome) ?? []));
    } catch {}
  }
  const unique = new Map<string, string>();
  for (const dir of dirs) {
    const resolved = NodePath.resolve(userHome, dir);
    unique.set(await NodeFSP.realpath(resolved).catch(() => resolved), resolved);
  }
  return [...unique.values()];
}

/**
 * Renames each Claude home's transcript folder of a moved worktree to the folder of its new path,
 * so resuming its session finds it. A folder already under the new name is never overwritten; the
 * pair is returned so the record names it.
 */
async function carryClaudeProjects(
  userHome: string,
  home: string,
  legacy: string,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<ReadonlyArray<ClaudeProjectClash>> {
  const worktrees = await linkedWorktreesUnder(NodePath.join(home, "worktrees"));
  if (worktrees.length === 0) return [];
  // Claude names the folder from the real cwd, which differs when the user home is a link.
  const realUserHome = await NodeFSP.realpath(userHome).catch(() => userHome);
  const moves = worktrees.flatMap((worktree) => {
    const relative = NodePath.relative(home, worktree);
    const homes = new Set([userHome, realUserHome]);
    return [...homes].map((base) => ({
      from: claudeProjectFolderOf(
        NodePath.join(base, NodePath.relative(userHome, legacy), relative),
      ),
      to: claudeProjectFolderOf(NodePath.join(base, NodePath.relative(userHome, home), relative)),
    }));
  });
  const clashes: Array<ClaudeProjectClash> = [];
  for (const configDir of await claudeConfigDirs(userHome, home, environment)) {
    const projects = NodePath.join(configDir, "projects");
    for (const move of moves) {
      const from = NodePath.join(projects, move.from);
      if ((await lstatOrUndefined(from)) === undefined) continue;
      const to = NodePath.join(projects, move.to);
      if ((await lstatOrUndefined(to)) !== undefined) {
        clashes.push({ from, to });
        continue;
      }
      await NodeFSP.rename(from, to);
    }
  }
  return clashes;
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
  const lockWaitMs = options.lockWaitMs ?? MIGRATION_LOCK_WAIT_MS;
  const outcome = (
    status: LegacyHomeMigrationStatus,
    skippedWorktrees: ReadonlyArray<string> = [],
  ): LegacyHomeMigration => ({ status, home, legacy, skippedWorktrees });
  const finish = async (
    status: LegacyHomeMigrationStatus,
    skippedWorktrees: ReadonlyArray<string> = [],
    claudeProjectClashes: ReadonlyArray<ClaudeProjectClash> = [],
  ) => {
    await recordMigrated(home, skippedWorktrees, claudeProjectClashes);
    await NodeFSP.rm(journalPath, { force: true });
    return outcome(status, skippedWorktrees);
  };
  // Under the migration lock a marker is final: the repair of an outdated one takes that lock.
  const pending = async (underLock: boolean) => {
    if ((await lstatOrUndefined(NodePath.join(home, LEGACY_HOME_MIGRATED_FILE))) !== undefined) {
      await NodeFSP.rm(journalPath, { force: true });
      const skipped = underLock ? undefined : await repairMigratedHome(home, legacy, lockWaitMs);
      return outcome("already-migrated", skipped);
    }
    if ((await lstatOrUndefined(journalPath)) === undefined && !NodeFS.existsSync(legacy)) {
      const link = await lstatOrUndefined(legacy);
      if (link !== undefined) await NodeFSP.unlink(legacy);
      return finish("no-legacy-home");
    }
    return undefined;
  };

  const settled = await pending(false);
  if (settled !== undefined) return settled;
  await NodeFSP.mkdir(home, { recursive: true });
  const migrationLock = await tryAcquireSqliteLock(
    NodePath.join(home, MIGRATION_LOCK_FILE),
    lockWaitMs,
  );
  if (migrationLock === undefined) return outcome("legacy-held");
  // Runs after the move and before any server opens state; a resumed run repeats it harmlessly.
  const rehomeMoved = async () => {
    await rehomeStoredPaths(home, legacy);
    await rehomeServiceEnvironment(home);
    const skippedWorktrees = await repairMovedWorktrees(home, legacy);
    const clashes = await carryClaudeProjects(
      options.userHome,
      home,
      legacy,
      options.environment ?? {},
    );
    return finish("migrated", skippedWorktrees, clashes);
  };
  try {
    // Another start may have finished the migration while this one waited for the lock.
    const finished = await pending(true);
    if (finished !== undefined) return finished;
    const link = await lstatOrUndefined(legacy);
    if (link === undefined) return await rehomeMoved();
    // A link an earlier version left to this home holds nothing of its own.
    if (link.isSymbolicLink() && sameDirectory(legacy, home)) {
      await NodeFSP.unlink(legacy);
      return await rehomeMoved();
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
    return await rehomeMoved();
  } finally {
    migrationLock.close();
  }
}
