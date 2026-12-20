// oxlint-disable effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import * as NodeChildProcess from "node:child_process";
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
  // The home `~` stands for; the process home when absent.
  readonly home?: string | undefined;
}

export interface ReadPolicy {
  // True when the working directory is the checkout, so a command that reads it may run.
  readonly readsCwd: boolean;
  // True when the word names a path that may be read.
  readonly canRead: (word: string) => boolean;
  // True when the word names a directory that has no `.git` in it or above it: ripgrep applies no
  // ignore file there, so a search of it reads files a repository would have left out.
  readonly isDirectoryOutsideGit: (word: string) => boolean;
  // True when the word names a directory that git cannot list, or under which git lists an untracked,
  // not ignored file with a secret name or a `.git` segment: a search of it reads such a file.
  readonly directoryHoldsSecret: (word: string) => boolean;
}

interface Root {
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

const hasSecretSegment = (segments: ReadonlyArray<string>): boolean =>
  segments.some(isSecretName) || namesGitDirectory(segments);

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

// The nearest of `path` and its ancestors that holds a `.git` entry (a directory, or a file in a
// worktree): the top level of the work tree `path` is in, or null when it is in none.
function workTreeTop(path: string): string | null {
  for (let current = path; ; current = NodePath.dirname(current)) {
    if (exists(NodePath.join(current, ".git"))) return current;
    if (NodePath.dirname(current) === current) return null;
  }
}

function realRoot(logical: string): Root | null {
  try {
    return { logical, real: NodeFS.realpathSync.native(logical) };
  } catch {
    return null;
  }
}

// The top level of the git work tree the working directory is in is the root. A directory that is in
// no work tree has none, so a folder of repositories exposes none of them; and a top level that holds
// the home (the home itself, one of its ancestors or `/`) would put the whole home inside the root.
function checkoutRoot(cwd: string | null | undefined, home: string): Root | null {
  if (typeof cwd !== "string" || !NodePath.isAbsolute(cwd)) return null;
  const root = realRoot(cwd);
  if (root === null) return null;
  const top = workTreeTop(root.real);
  if (top === null) return null;
  const homeReal = realRoot(home)?.real ?? home;
  if (contains(top, homeReal)) return null;
  // The logical top drops as many trailing segments of the working directory as the real one does.
  const dropped = segmentsOf(root.real).length - segmentsOf(top).length;
  const kept = segmentsOf(cwd).slice(0, Math.max(0, segmentsOf(cwd).length - dropped));
  return { logical: `/${kept.join("/")}`, real: top };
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

// Entries `git ls-files` lists under `directory`, or null when git cannot list them. No shell, and no
// fsmonitor hook from the repository's own configuration.
function listFiles(directory: string, args: ReadonlyArray<string>): ReadonlyArray<string> | null {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[name];
  try {
    const output = NodeChildProcess.execFileSync(
      "git",
      ["-c", "core.fsmonitor=false", "-C", directory, "ls-files", "-z", ...args],
      {
        encoding: "utf8",
        env,
        maxBuffer: 256 * 1024 * 1024,
        timeout: 20_000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    return output.split("\0").filter((entry) => entry !== "");
  } catch {
    // Git failed or timed out: the caller refuses, and the error text is not kept.
    return null;
  }
}

// Git mode of a submodule entry in `ls-files --stage`.
const SUBMODULE_MODE = "160000";

// A search of a directory reads what rg does not skip: the untracked files git does not ignore, whatever
// their name, which the denylist on a path word never sees. A nested repository (listed with a trailing
// `/`) and a submodule hide their files from the parent's listing, so they are refused too.
function directoryReachesSecret(directory: string): boolean {
  const untracked = listFiles(directory, ["--others", "--exclude-standard"]);
  const staged = listFiles(directory, ["--stage"]);
  if (untracked === null || staged === null) return true;
  return (
    untracked.some((entry) => entry.endsWith("/") || namesSecret(entry)) ||
    staged.some((entry) => entry.startsWith(SUBMODULE_MODE))
  );
}

export function makeReadPolicy(options: ReadRootOptions = {}): ReadPolicy {
  const home = options.home ?? NodeOS.homedir();
  const checkout = checkoutRoot(options.cwd, home);
  const cwd = checkout === null ? null : (options.cwd ?? null);

  const realOf = (word: string): { logical: string; real: string } | null => {
    const logical = logicalPath(word, home, cwd);
    const real = logical === null ? null : resolveReal(logical);
    return logical === null || real === null ? null : { logical, real };
  };

  const canRead = (word: string): boolean => {
    const path = realOf(word);
    if (checkout === null || path === null || !contains(checkout.real, path.real)) return false;
    return !hasSecretSegment([
      ...belowRoot(path.logical, checkout.logical),
      ...belowRoot(path.real, checkout.real),
    ]);
  };

  const isDirectoryOutsideGit = (word: string): boolean => {
    const path = realOf(word);
    return path !== null && isDirectory(path.real) && workTreeTop(path.real) === null;
  };

  const directoryHoldsSecret = (word: string): boolean => {
    const path = realOf(word);
    return path !== null && isDirectory(path.real) && directoryReachesSecret(path.real);
  };

  return { readsCwd: checkout !== null, canRead, isDirectoryOutsideGit, directoryHoldsSecret };
}
