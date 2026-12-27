// oxlint-disable effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import type { ProviderInstanceConfig } from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// Where the read-only shell check lets a command read: inside the git checkout the command runs in
// (the top level of its work tree), and nowhere else. A path argument is allowed only when its real path (every symlink resolved) lies
// inside the checkout and no segment of it, as written or resolved, carries a secret name or is
// `.git`. Anything that cannot be resolved is refused.

export interface ReadRootOptions {
  // The directory the command runs in. Absent, or when it is not inside a git work tree, a relative
  // path and a command that reads the working directory are refused.
  readonly cwd?: string | null | undefined;
  readonly attachmentsDir?: string | undefined;
  readonly claudeConfigDirs?: ReadonlyArray<string> | null | undefined;
  // The home `~` stands for; the process home when absent.
  readonly home?: string | undefined;
}

export interface ReadPolicy {
  // True when the working directory is the checkout, so a command that reads it may run.
  readonly readsCwd: boolean;
  // True when the word names a path that may be read.
  readonly canRead: (word: string) => boolean;
}

export interface Root {
  readonly logical: string;
  readonly real: string;
}

// Secret names, read case-insensitively against each segment of a path.
const SECRET_NAMES: ReadonlyArray<RegExp> = [
  /^\.env(\..*)?$/,
  /^\.envrc$/,
  /credentials/,
  /secret/,
  /token/,
  /\.(pem|key|p12|pfx|jks|keystore)$/,
  /\.tfstate(\.backup)?$/,
  /\.tfvars(\.json)?$/,
  /kubeconfig/,
  /^\.(pgpass)$/,
  /^\.dev\.vars$/,
  /^id_rsa/,
  /^id_ed25519/,
  /^\.(netrc|npmrc|pypirc)$/,
  /^\.(aws|ssh|gnupg)$/,
];

const isSecretName = (segment: string): boolean => {
  const name = segment.toLowerCase();
  return SECRET_NAMES.some((pattern) => pattern.test(name));
};

// A repository's own directory holds remote URLs, which can carry a token, in `.git/config` and in
// `.git/modules/<submodule>/config`. A path with a `.git` segment, followed by anything or by nothing,
// is refused whole.
const namesGitDirectory = (segments: ReadonlyArray<string>): boolean =>
  segments.some((segment) => segment.toLowerCase() === ".git");

export const hasSecretSegment = (segments: ReadonlyArray<string>): boolean =>
  segments.some(isSecretName) || namesGitDirectory(segments);

// True when any segment of `text`, split at `/` and `:`, has a secret name. A git argument such as
// `HEAD:.env` or a pathspec is a path below a repository root this module cannot resolve, so only the
// names are judged.
export const namesSecret = (text: string): boolean =>
  hasSecretSegment(text.split(/[/:]/).filter((segment) => segment !== ""));

export function contains(
  root: string,
  path: string,
  paths: NodePath.PlatformPath = NodePath,
): boolean {
  if (paths.sep === "/") return path === root || path.startsWith(root === "/" ? "/" : root + "/");
  const relative = paths.relative(root, path);
  return relative !== ".." && !relative.startsWith(".." + paths.sep) && !paths.isAbsolute(relative);
}

export const segmentsOf = (
  path: string,
  paths: NodePath.PlatformPath = NodePath,
): ReadonlyArray<string> =>
  path.split(paths.sep === "\\" ? /[\\/]/ : "/").filter((segment) => segment !== "");

export function isMissing(error: unknown): boolean {
  const code = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
}

function exists(path: string): boolean {
  try {
    NodeFS.lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function realPrefix(prefix: string): string | null | undefined {
  try {
    return NodeFS.realpathSync.native(prefix);
  } catch (error) {
    return isMissing(error) && !exists(prefix) ? undefined : null;
  }
}

// The real path of `path`, resolving the nearest existing ancestor and appending the rest; null when
// it cannot be resolved (a dangling link, a loop, a `..` past what exists). The native `realpath` is
// used because the JS one folds `link/..` lexically before it follows the link.
export function resolveReal(
  path: string,
  paths: NodePath.PlatformPath = NodePath,
  lookup = realPrefix,
): string | null {
  const tail: Array<string> = [];
  for (let prefix = path; ; prefix = paths.dirname(prefix)) {
    const real = lookup(prefix);
    if (real === null) return null;
    if (real !== undefined) return paths.join(real, ...tail);
    const last = paths.basename(prefix);
    if (last === ".." || paths.dirname(prefix) === prefix) return null;
    if (last !== "" && last !== ".") tail.unshift(last);
  }
}

// The nearest of `path` and its ancestors that holds a `.git` entry (a directory, or a file in a
// worktree): the top level of the work tree `path` is in, or null when it is in none.
export function workTreeTop(path: string): string | null {
  for (let current = path; ; current = NodePath.dirname(current)) {
    if (exists(NodePath.join(current, ".git"))) return current;
    if (NodePath.dirname(current) === current) return null;
  }
}

export function realRoot(logical: string): Root | null {
  try {
    return { logical, real: NodeFS.realpathSync.native(logical) };
  } catch {
    return null;
  }
}

// The top level of the git work tree the working directory is in is the root. A directory that is in
// no work tree has none, so a folder of repositories exposes none of them; and a top level that holds
// the home (the home itself, one of its ancestors or `/`) would put the whole home inside the root.
export function checkoutRoot(cwd: string | null | undefined, home: string): Root | null {
  if (typeof cwd !== "string" || !NodePath.isAbsolute(cwd)) return null;
  const root = realRoot(cwd);
  if (root === null) return null;
  const top = workTreeTop(root.real);
  if (top === null) return null;
  const homeReal = realRoot(home)?.real ?? home;
  if (contains(top, homeReal)) return null;
  // The logical top drops as many trailing segments of the working directory as the real one does.
  const dropped = segmentsOf(root.real).length - segmentsOf(top).length;
  let logical = cwd;
  for (let i = 0; i < dropped; i++) logical = NodePath.dirname(logical);
  return { logical, real: top };
}

// The segments of `path` below `root`, or all of them when it is not under it.
export function belowRoot(path: string, root: string): ReadonlyArray<string> {
  const segments = segmentsOf(path);
  const prefix = segmentsOf(root);
  return prefix.every((part, index) =>
    NodePath.sep === "\\"
      ? part.toLowerCase() === segments[index]?.toLowerCase()
      : part === segments[index],
  )
    ? segments.slice(prefix.length)
    : segments;
}

// The absolute path a word names before any link is resolved, or null when it names none: `~` and
// `~/x` stand for the home, `~user` is another account's home, a relative word needs the checkout.
export function logicalPath(
  word: string,
  home: string,
  cwd: string | null,
  paths: NodePath.PlatformPath = NodePath,
): string | null {
  if (word === "" || word.includes("\0")) return null;
  if (word === "~" || word.startsWith("~/") || word.startsWith("~" + paths.sep))
    return home + word.slice(1);
  if (word.startsWith("~")) return null;
  if (paths.isAbsolute(word)) {
    if (paths.sep === "\\" && paths.parse(word).root.length === 1)
      return cwd === null ? null : paths.resolve(cwd, word);
    return word;
  }
  if (paths.sep === "\\" && paths.parse(word).root) return null;
  return cwd === null ? null : cwd + paths.sep + word;
}

export function instanceClaudeConfigDirs(
  instances: ReadonlyArray<ProviderInstanceConfig>,
  home: string,
  windows = NodePath.sep === "\\",
): ReadonlyArray<string> | null {
  const dirs = new Set<string>();
  for (const { driver, config, environment } of instances) {
    if (driver !== "claudeAgent") continue;
    const path =
      typeof config === "object" && config !== null && "homePath" in config
        ? config.homePath
        : undefined;
    if (typeof path === "string" && path.trim())
      dirs.add(NodePath.resolve(expandHomePath(path.trim(), home)));
    const value = environment?.findLast(
      ({ name }) => (windows ? name.toUpperCase() : name) === "CLAUDE_CONFIG_DIR",
    )?.value;
    if (value === undefined) continue;
    if (typeof value !== "string") return null;
    if (value.trim()) dirs.add(expandHomePath(value.trim(), home));
  }
  return [...dirs];
}

// A Claude home can link into a checkout. Keep both spellings even when a child links back out.
export function privateReadRoots(
  options: ReadRootOptions,
  home: string,
  checkout: Root | null,
): ReadonlyArray<string> {
  const roots = new Set<string>();
  const protect = (path: string) => {
    roots.add(path);
    roots.add(resolveReal(path) ?? path);
  };
  protect(NodePath.join(home, ".claude", "projects"));
  for (const dir of [process.env.CLAUDE_CONFIG_DIR?.trim(), ...(options.claudeConfigDirs ?? [])]) {
    if (dir) protect(NodePath.resolve(options.cwd ?? ".", dir, "projects"));
  }
  if (options.attachmentsDir !== undefined) {
    const state = NodePath.dirname(options.attachmentsDir);
    protect(NodePath.join(state, "owned-memory"));
    protect(NodePath.join(state, "owned-memory-enabled"));
    protect(NodePath.join(state, "owned-memory-preferences.json"));
  }
  if (checkout !== null) {
    const local = NodePath.join(checkout.real, ".claude", "projects");
    if (exists(local)) protect(local);
  }
  return [...roots];
}

export function makeReadPolicy(options: ReadRootOptions = {}): ReadPolicy {
  if (options.claudeConfigDirs === null) return { readsCwd: false, canRead: () => false };
  const home = options.home ?? NodeOS.homedir();
  const checkout = checkoutRoot(options.cwd, home);
  const cwd = checkout === null ? null : (options.cwd ?? null);

  const privateRoots = privateReadRoots(options, home, checkout);
  const realOf = (word: string): { logical: string; real: string } | null => {
    const logical = logicalPath(word, home, cwd);
    const real = logical === null ? null : resolveReal(logical);
    return logical === null || real === null ? null : { logical, real };
  };

  const canRead = (word: string): boolean => {
    const path = realOf(word);
    if (checkout === null || path === null || !contains(checkout.real, path.real)) return false;
    if (
      [NodePath.resolve(path.logical), path.real].some((candidate) =>
        privateRoots.some((root) => contains(root, candidate) || contains(candidate, root)),
      )
    )
      return false;
    return !hasSecretSegment([
      ...belowRoot(path.logical, checkout.logical),
      ...belowRoot(path.real, checkout.real),
    ]);
  };

  return { readsCwd: canRead("."), canRead };
}
