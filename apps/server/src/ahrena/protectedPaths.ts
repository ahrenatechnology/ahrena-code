// oxlint-disable effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { isForeignMemoryWrite } from "./autoMemory.ts";
import { resolveReal, segmentsOf } from "./readRoots.ts";

// Files that run something later or grant access, and other projects' memory: a direct answer writes
// one only when asked.

export interface ProtectedPathOptions {
  readonly cwd?: string | null | undefined;
  readonly home?: string | undefined;
  readonly memoryRoot?: string | undefined;
  readonly memoryProject?: string | undefined;
}

export const expandHome = (word: string, home: string = NodeOS.homedir()): string =>
  word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => home);

const ANYWHERE = new Set([".git", ".ssh", "launchagents", "launchdaemons"]);

const HOME_FILES = new Set(
  (
    ".zshrc .zshenv .zprofile .zlogin .zlogout .bashrc .bash_profile .bash_login .bash_logout " +
    ".profile .gitconfig .config/git/config .config/fish/config.fish"
  ).split(" "),
);

function isProtected(path: string, homes: ReadonlyArray<string>): boolean {
  const lower = path.toLowerCase();
  const names = segmentsOf(lower);
  const claude = names.some((name, index) => {
    const next = names[index + 1] ?? "";
    return name === ".claude" && (next === "hooks" || /^settings.*\.json$/.test(next));
  });
  return (
    claude ||
    names.some((name) => ANYWHERE.has(name)) ||
    names.at(-1) === ".mcp.json" ||
    homes.some((home) => HOME_FILES.has(NodePath.relative(home.toLowerCase(), lower)))
  );
}

/** True when `word`, as written or by its real path, names such a file. The case is ignored. */
export function namesProtectedPath(word: string, options: ProtectedPathOptions = {}): boolean {
  const home = options.home ?? NodeOS.homedir();
  const expanded = expandHome(word, home);
  const absolute = NodePath.isAbsolute(expanded)
    ? expanded
    : options.cwd
      ? `${options.cwd}/${expanded}`
      : expanded;
  const homes = [home, resolveReal(home) ?? home];
  // With no directory to start from, a relative path is judged by its name alone.
  const real = NodePath.isAbsolute(absolute) ? resolveReal(absolute) : null;
  return (
    [NodePath.normalize(absolute), real ?? absolute].some((path) => isProtected(path, homes)) ||
    (NodePath.isAbsolute(absolute) &&
      isForeignMemoryWrite(options.memoryRoot, options.memoryProject, absolute))
  );
}
