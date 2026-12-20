// oxlint-disable effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// Where the read-only shell check lets a file command read. A path argument is allowed only when its
// real path (every symlink resolved) lies inside a read root and no segment of it, as written or
// resolved, carries a secret name. Anything that cannot be resolved is refused.

export interface ReadRootOptions {
  // The checkout the command runs in. Absent, a relative path and a command that reads the working
  // directory are refused.
  readonly cwd?: string | null | undefined;
  // The home `~` stands for; the process home when absent.
  readonly home?: string | undefined;
}

export interface ReadPolicy {
  // True when the working directory is a read root, so a command that reads it may run.
  readonly readsCwd: boolean;
  // True when the word names a path that may be read.
  readonly canRead: (word: string) => boolean;
  // True when the word names a directory that has no `.git` in it or above it: ripgrep applies no
  // ignore file there, so a search of it reads files a repository would have left out.
  readonly isDirectoryOutsideGit: (word: string) => boolean;
}

interface Root {
  readonly logical: string;
  readonly real: string;
}

// Secret names, read case-insensitively against each segment of a path.
const SECRET_NAMES: ReadonlyArray<RegExp> = [
  /^\.env(\..*)?$/,
  /credentials/,
  /secret/,
  /token/,
  /\.(pem|key|p12)$/,
  /^id_rsa/,
  /^id_ed25519/,
  /^\.(netrc|npmrc|pypirc)$/,
  /^\.(aws|ssh|gnupg)$/,
];

const isSecretName = (segment: string): boolean => {
  const name = segment.toLowerCase();
  return SECRET_NAMES.some((pattern) => pattern.test(name));
};

// A repository's own configuration holds remote URLs, which can carry a token. `.git` as the last
// segment is refused too, because a search of the directory reads `.git/config`.
function namesGitConfig(segments: ReadonlyArray<string>): boolean {
  return segments.some(
    (segment, index) =>
      segment.toLowerCase() === ".git" &&
      (index === segments.length - 1 || segments[index + 1]?.toLowerCase() === "config"),
  );
}

const hasSecretSegment = (segments: ReadonlyArray<string>): boolean =>
  segments.some(isSecretName) || namesGitConfig(segments);

// True when any segment of `text`, split at `/` and `:`, has a secret name. A git argument such as
// `HEAD:.env` or a pathspec is a path below a repository root this module cannot resolve, so only the
// names are judged.
export const namesSecret = (text: string): boolean =>
  hasSecretSegment(text.split(/[/:]/).filter((segment) => segment !== ""));

const contains = (root: string, path: string): boolean =>
  path === root || path.startsWith(root === "/" ? "/" : `${root}/`);

const segmentsOf = (path: string): ReadonlyArray<string> =>
  path.split("/").filter((segment) => segment !== "");

function isMissing(error: unknown): boolean {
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

// The real path of `path`, resolving the nearest existing ancestor and appending the rest; null when
// it cannot be resolved (a dangling link, a loop, a `..` past what exists). The native `realpath` is
// used because the JS one folds `link/..` lexically before it follows the link.
function resolveReal(path: string): string | null {
  const parts = path.split("/");
  const tail: Array<string> = [];
  for (let end = parts.length; end > 0; end -= 1) {
    const prefix = parts.slice(0, end).join("/") || "/";
    try {
      return NodePath.join(NodeFS.realpathSync.native(prefix), ...tail);
    } catch (error) {
      if (!isMissing(error) || exists(prefix)) return null;
    }
    const last = parts[end - 1] ?? "";
    if (last === "..") return null;
    if (last !== "" && last !== ".") tail.unshift(last);
  }
  return null;
}

function isDirectory(path: string): boolean {
  try {
    return NodeFS.statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// True when `path` or one of its ancestors holds a `.git` entry (a directory, or a file in a worktree).
function hasGitAbove(path: string): boolean {
  for (let current = path; ; current = NodePath.dirname(current)) {
    if (exists(NodePath.join(current, ".git"))) return true;
    if (NodePath.dirname(current) === current) return false;
  }
}

function realRoot(logical: string): Root | null {
  try {
    return { logical, real: NodeFS.realpathSync.native(logical) };
  } catch {
    return null;
  }
}

// The working directory counts as a root unless it holds the home (the home itself, one of its
// ancestors or `/`), which would put the whole home inside a root.
function checkoutRoot(cwd: string | null | undefined, home: string): Root | null {
  if (typeof cwd !== "string" || !NodePath.isAbsolute(cwd)) return null;
  const root = realRoot(cwd);
  if (root === null) return null;
  const homeReal = realRoot(home)?.real ?? home;
  return contains(root.real, homeReal) ? null : root;
}

// The segments of `path` below `root`, or all of them when it is not under it.
function belowRoot(path: string, root: string): ReadonlyArray<string> {
  return contains(root, path) ? segmentsOf(path.slice(root.length)) : segmentsOf(path);
}

// The absolute path a word names before any link is resolved, or null when it names none: `~` and
// `~/x` stand for the home, `~user` is another account's home, a relative word needs the checkout.
function logicalPath(word: string, home: string, cwd: string | null): string | null {
  if (word === "" || word.includes("\0")) return null;
  if (word === "~" || word.startsWith("~/")) return `${home}${word.slice(1)}`;
  if (word.startsWith("~")) return null;
  if (word.startsWith("/")) return word;
  return cwd === null ? null : `${cwd}/${word}`;
}

export function makeReadPolicy(options: ReadRootOptions = {}): ReadPolicy {
  const home = options.home ?? NodeOS.homedir();
  const checkout = checkoutRoot(options.cwd, home);
  const fixed = [
    NodePath.join(home, "Workspace"),
    NodePath.join(home, ".ahrena-code", "userdata", "logs"),
    NodePath.join(home, ".ahrena-code", "userdata", "attachments"),
    "/var/log",
  ].map(realRoot);
  const roots = [checkout, ...fixed].filter((root): root is Root => root !== null);

  const canRead = (word: string): boolean => {
    const logical = logicalPath(word, home, checkout?.logical ?? null);
    const real = logical === null ? null : resolveReal(logical);
    if (logical === null || real === null) return false;
    const root = roots.find((candidate) => contains(candidate.real, real));
    if (root === undefined) return false;
    const names = [...belowRoot(logical, root.logical), ...belowRoot(real, root.real)];
    return !hasSecretSegment(names);
  };

  const isDirectoryOutsideGit = (word: string): boolean => {
    const logical = logicalPath(word, home, checkout?.logical ?? null);
    const real = logical === null ? null : resolveReal(logical);
    return real !== null && isDirectory(real) && !hasGitAbove(real);
  };

  return { readsCwd: checkout !== null, canRead, isDirectoryOutsideGit };
}
