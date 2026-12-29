// oxlint-disable effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { ReadRootOptions } from "./readRoots.ts";
import { resolveReal, segmentsOf } from "./readRoots.ts";

// Files that run something later or grant access, and other projects' memory: a direct answer writes
// one only when asked.

export type ProtectedPathOptions = ReadRootOptions;

export const expandHome = (word: string, home: string = NodeOS.homedir()): string =>
  word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => home);

const ANYWHERE = new Set([".git", ".ssh", "launchagents", "launchdaemons"]);

// The installed Ahrena Code app, in /Applications or ~/Applications, and everything inside it: a copy
// over it replaces the app the person is running. Test builds run from their own output folder.
const INSTALLED_APP = /^ahrena code[^/]*\.app$/;

const HOME_FILES = new Set(
  (
    ".zshrc .zshenv .zprofile .zlogin .zlogout .bashrc .bash_profile .bash_login .bash_logout " +
    ".profile .gitconfig .config/git/config .config/fish/config.fish " +
    ".claude.json .claude/claude.md .codex/config.toml"
  ).split(" "),
);

// Folders whose files start programs, each with everything under it.
const HOME_FOLDERS = [
  ".config/systemd/user",
  ".config/autostart",
  ".config/environment.d",
  ".local/share/systemd/user",
];

// Directly in the Claude config directory, whatever its name: the one that holds the memory's root.
const CONFIG_DIR_FILES =
  /^(projects(\/|$)|settings[^/]*\.json$|hooks(\/|$)|claude\.md$|\.claude\.json$)/;

function isProtected(
  path: string,
  homes: ReadonlyArray<string>,
  configDirs: ReadonlyArray<string>,
): boolean {
  const lower = path.toLowerCase();
  const names = segmentsOf(lower);
  const claude = names.some((name, index) => {
    const next = names[index + 1] ?? "";
    return (
      name === ".claude" &&
      (next === "projects" || next === "hooks" || /^settings.*\.json$/.test(next))
    );
  });
  return (
    claude ||
    names.some((name) => ANYWHERE.has(name)) ||
    names.some((name, index) => names[index - 1] === "applications" && INSTALLED_APP.test(name)) ||
    names.at(-1) === ".mcp.json" ||
    homes.some((home) => {
      const relative = NodePath.relative(home.toLowerCase(), lower);
      return (
        HOME_FILES.has(relative) ||
        HOME_FOLDERS.some((folder) => relative === folder || relative.startsWith(`${folder}/`))
      );
    }) ||
    configDirs.some((dir) => CONFIG_DIR_FILES.test(NodePath.relative(dir.toLowerCase(), lower)))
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
  const config = options.claudeConfigDirs ?? [];
  const configDirs = config.flatMap((dir) => [dir, resolveReal(dir) ?? dir]);
  // With no directory to start from, a relative path is judged by its name alone.
  const real = NodePath.isAbsolute(absolute) ? resolveReal(absolute) : null;
  return [NodePath.normalize(absolute), real ?? absolute].some((path) =>
    isProtected(path, homes, configDirs),
  );
}
