// oxlint-disable effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { homeDirectoriesOf } from "../legacyHome.ts";
import type { ReadRootOptions } from "./readRoots.ts";
import { resolveReal, segmentsOf } from "./readRoots.ts";

// Files that run something later or grant access, the person's live data, and other projects'
// memory: a direct answer writes one only when asked. Most of them no agent writes in any mode.

export type ProtectedPathOptions = ReadRootOptions;

export const expandHome = (word: string, home: string = NodeOS.homedir()): string =>
  word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => home);

const DENIED_ANYWHERE = new Set([".ssh", "launchagents", "launchdaemons"]);

// The installed Ahrena Code app, in /Applications or ~/Applications, and everything inside it: a copy
// over it replaces the app the person is running. Test builds run from their own output folder.
const INSTALLED_APP = /^ahrena code[^/]*\.app$/;

const HOME_FILE_NAMES = (
  ".zshrc .zshenv .zprofile .zlogin .zlogout .bashrc .bash_profile .bash_login .bash_logout " +
  ".profile .gitconfig .config/git/config .config/fish/config.fish " +
  ".claude.json .claude/CLAUDE.md .codex/config.toml"
).split(" ");
const HOME_FILES = new Set(HOME_FILE_NAMES.map((name) => name.toLowerCase()));

// Folders whose files start programs, each with everything under it.
const HOME_FOLDERS = [
  ".config/systemd/user",
  ".config/autostart",
  ".config/environment.d",
  ".local/share/systemd/user",
  "Library/LaunchAgents",
];

// Ahrena's live database and settings, in the home and in the legacy one it migrates from. Reading
// them stays free: the framework snapshot and attachments live there.
const userDataFolders = (home: string): ReadonlyArray<string> => {
  const { home: ahrena, legacy } = homeDirectoriesOf(home);
  return [ahrena, legacy].map((base) => NodePath.join(base, "userdata"));
};

// Directly in the Claude config directory, whatever its name. Its `projects` folder holds the
// memory, which Claude writes as routine work, so only that one asks rather than being denied.
const CONFIG_DIR_FILES = /^(settings[^/]*\.json$|hooks(\/|$)|claude\.md$|\.claude\.json$)/;
const CONFIG_DIR_MEMORY = /^projects(\/|$)/;

const within = (path: string, folder: string): boolean => {
  const relative = NodePath.relative(folder.toLowerCase(), path);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
};

// "deny" for the installed app, the live data, keys, and what starts programs or sets up a shell;
// "ask" for a project's own `.git`, `.claude` and `.mcp.json` and for Claude's project memory.
function protectionOf(
  path: string,
  homes: ReadonlyArray<string>,
  configDirs: ReadonlyArray<string>,
): "deny" | "ask" | null {
  const lower = path.toLowerCase();
  const names = segmentsOf(lower);
  const relativeToConfig = configDirs.map((dir) => NodePath.relative(dir.toLowerCase(), lower));
  const denied =
    names.some((name) => DENIED_ANYWHERE.has(name)) ||
    names.some((name, index) => names[index - 1] === "applications" && INSTALLED_APP.test(name)) ||
    homes.some((home) => {
      const relative = NodePath.relative(home.toLowerCase(), lower);
      return (
        HOME_FILES.has(relative) ||
        HOME_FOLDERS.some((folder) => within(lower, NodePath.join(home, folder))) ||
        userDataFolders(home).some((folder) => within(lower, folder))
      );
    }) ||
    relativeToConfig.some((relative) => CONFIG_DIR_FILES.test(relative));
  if (denied) return "deny";
  const claude = names.some((name, index) => {
    const next = names[index + 1] ?? "";
    return (
      name === ".claude" &&
      (next === "projects" || next === "hooks" || /^settings.*\.json$/.test(next))
    );
  });
  const asked =
    claude ||
    names.includes(".git") ||
    names.at(-1) === ".mcp.json" ||
    relativeToConfig.some((relative) => CONFIG_DIR_MEMORY.test(relative));
  return asked ? "ask" : null;
}

function protectionOfWord(word: string, options: ProtectedPathOptions): "deny" | "ask" | null {
  const home = options.home ?? NodeOS.homedir();
  const expanded = expandHome(word, home);
  const absolute = NodePath.isAbsolute(expanded)
    ? expanded
    : options.cwd
      ? `${options.cwd}/${expanded}`
      : expanded;
  const homes = [home, resolveReal(home) ?? home];
  const config = [NodePath.join(home, ".claude"), ...(options.claudeConfigDirs ?? [])];
  const configDirs = config.flatMap((dir) => [dir, resolveReal(dir) ?? dir]);
  // With no directory to start from, a relative path is judged by its name alone.
  const real = NodePath.isAbsolute(absolute) ? resolveReal(absolute) : null;
  const found = [NodePath.normalize(absolute), real ?? absolute].map((path) =>
    protectionOf(path, homes, configDirs),
  );
  return found.includes("deny") ? "deny" : found.includes("ask") ? "ask" : null;
}

/** True when `word`, as written or by its real path, names such a file. The case is ignored. */
export const namesProtectedPath = (word: string, options: ProtectedPathOptions = {}): boolean =>
  protectionOfWord(word, options) !== null;

/** True when `word` names a protected file no agent writes in any mode, bypass included. */
export const namesDeniedPath = (word: string, options: ProtectedPathOptions = {}): boolean =>
  protectionOfWord(word, options) === "deny";

/**
 * The denied files as Claude Code permission paths (`~/` the home, `//` the root), for the ones a
 * rule can spell. The PreToolUse check covers the rest, and any case.
 */
export const DENIED_PATH_PATTERNS: ReadonlyArray<string> = [
  "//Applications/Ahrena Code*.app/**",
  "~/Applications/Ahrena Code*.app/**",
  "~/.ssh/**",
  "~/.t3/userdata/**",
  "~/.ahrena-code/userdata/**",
  "//Library/LaunchAgents/**",
  "//Library/LaunchDaemons/**",
  ...HOME_FILE_NAMES.map((name) => `~/${name}`),
  ...HOME_FOLDERS.map((folder) => `~/${folder}/**`),
  "~/.claude/settings*.json",
  "~/.claude/hooks/**",
];
