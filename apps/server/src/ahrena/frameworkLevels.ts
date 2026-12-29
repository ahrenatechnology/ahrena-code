// oxlint-disable effecttsgo/node-builtin-import -- Promise-only filesystem resolution; callers own the Effect lifecycle.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export type FrameworkLevelName = "bundled" | "global" | "project" | "local";
/** A folder laid out like the bundle; an artifact's id is its path relative to `root`. */
export interface FrameworkLevel {
  readonly name: FrameworkLevelName;
  readonly root: string;
  /** A top-level folder of `root` that belongs to a higher level and is never read here. */
  readonly skip?: string;
}
export interface ResolvedFrameworkArtifact {
  readonly path: string;
  readonly level: FrameworkLevelName;
}

const FOLDER = ".ahrena";
const LOCAL = "local";

/** The framework levels, lowest precedence first; project and local exist only with a project root. */
export function frameworkLevels(roots: {
  readonly bundledRoot: string;
  readonly home: string;
  readonly projectRoot?: string | undefined;
}): ReadonlyArray<FrameworkLevel> {
  const levels: FrameworkLevel[] = [
    { name: "bundled", root: roots.bundledRoot },
    { name: "global", root: NodePath.join(roots.home, FOLDER) },
  ];
  if (roots.projectRoot === undefined) return levels;
  const project = NodePath.join(roots.projectRoot, FOLDER);
  levels.push(
    { name: "project", root: project, skip: LOCAL },
    { name: "local", root: NodePath.join(project, LOCAL) },
  );
  return levels;
}

function isValidRelativePath(relativePath: string): boolean {
  if (relativePath === "" || NodePath.isAbsolute(relativePath) || relativePath.startsWith("/"))
    return false;
  return relativePath.split(/[\\/]/).every((part) => part !== "" && part !== ".." && part !== ".");
}

async function realPathOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await NodeFSP.realpath(path);
  } catch {
    // A missing file or level, or a dangling or looping link, defines nothing at this level.
    return undefined;
  }
}

/** The path of `relativePath` at `level` when it is a regular file whose real path stays inside it. */
async function artifactAt(
  level: FrameworkLevel,
  relativePath: string,
): Promise<string | undefined> {
  const segments = relativePath.split(/[\\/]/);
  if (level.skip !== undefined && segments[0] === level.skip) return undefined;
  const path = NodePath.join(level.root, ...segments);
  const [realRoot, realPath] = [
    await realPathOrUndefined(level.root),
    await realPathOrUndefined(path),
  ];
  if (realRoot === undefined || realPath === undefined) return undefined;
  const inside = NodePath.relative(realRoot, realPath);
  const [first] = inside.split(NodePath.sep);
  if (inside === "" || first === ".." || NodePath.isAbsolute(inside)) return undefined;
  if (level.skip !== undefined && first === level.skip) return undefined;
  const stat = await NodeFSP.stat(realPath).catch(() => undefined);
  return stat?.isFile() ? path : undefined;
}

/**
 * The file that defines `relativePath` at the highest level, or null. It is only located here; a
 * caller reads it as text and never executes or installs it.
 */
export async function resolveFrameworkArtifact(
  relativePath: string,
  levels: ReadonlyArray<FrameworkLevel>,
): Promise<ResolvedFrameworkArtifact | null> {
  if (!isValidRelativePath(relativePath)) throw new Error("Invalid framework artifact path");
  for (const level of [...levels].toReversed()) {
    const path = await artifactAt(level, relativePath);
    if (path !== undefined) return { path, level: level.name };
  }
  return null;
}

/** The work tree top and the common git directory of the repository holding `directory`. */
async function repositoryOf(
  directory: string,
): Promise<{ readonly top: string; readonly commonDir: string } | undefined> {
  for (let top = directory; ; top = NodePath.dirname(top)) {
    const dotGit = NodePath.join(top, ".git");
    const stat = await NodeFSP.stat(dotGit).catch(() => undefined);
    if (stat?.isDirectory()) return { top, commonDir: dotGit };
    if (stat?.isFile()) {
      // A linked worktree: `.git` names its own git dir, whose `commondir` names the shared one.
      const match = /^gitdir:\s*(.+?)\s*$/m.exec(await NodeFSP.readFile(dotGit, "utf8"));
      if (!match?.[1]) return undefined;
      const gitDir = NodePath.resolve(top, match[1]);
      const common = await NodeFSP.readFile(NodePath.join(gitDir, "commondir"), "utf8").catch(
        () => undefined,
      );
      return { top, commonDir: common ? NodePath.resolve(gitDir, common.trim()) : gitDir };
    }
    if (NodePath.dirname(top) === top) return undefined;
  }
}

/**
 * Keeps the local level out of git without touching committed files: when
 * `<projectRoot>/.ahrena/local/` exists inside a repository, adds its anchored path to the
 * repository's `info/exclude` once. Returns whether the line was added.
 */
export async function excludeLocalFrameworkLevel(projectRoot: string): Promise<boolean> {
  const local = NodePath.join(projectRoot, FOLDER, LOCAL);
  const localStat = await NodeFSP.stat(local).catch(() => undefined);
  if (!localStat?.isDirectory()) return false;
  const project = await NodeFSP.realpath(projectRoot);
  const repository = await repositoryOf(project);
  if (repository === undefined) return false;
  const fromTop = NodePath.relative(repository.top, project).split(NodePath.sep).join("/");
  const line = `/${fromTop === "" ? "" : `${fromTop}/`}${FOLDER}/${LOCAL}/`;
  const exclude = NodePath.join(repository.commonDir, "info", "exclude");
  const existing = await NodeFSP.readFile(exclude, "utf8").catch(() => "");
  if (existing.split(/\r?\n/).some((entry) => entry.trim() === line)) return false;
  await NodeFSP.mkdir(NodePath.dirname(exclude), { recursive: true });
  const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
  await NodeFSP.appendFile(exclude, `${separator}${line}\n`);
  return true;
}
