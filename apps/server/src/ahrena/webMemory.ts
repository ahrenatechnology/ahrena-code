// The memory text a turn holds, as Auto's web-fetch checks learn of it: the indexes a session loads
// by itself, and the results of calls that read a memory file.

// oxlint-disable effecttsgo/node-builtin-import -- Read synchronously inside a tool-call hook.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  canAccessMemoryFile,
  claudeProjectFolder,
  isAiMemoryReadTool,
  isMemoryEntryPath,
} from "./autoMemory.ts";
import { logicalPath, realRoot } from "./readRoots.ts";

const MEMORY_FILE_LIMIT = 1_000_000;

export function readMemoryFile(path: string): string | null {
  try {
    const stat = NodeFS.statSync(path);
    return stat.isFile() && stat.size <= MEMORY_FILE_LIMIT
      ? NodeFS.readFileSync(path, "utf8")
      : null;
  } catch {
    return null;
  }
}

// Claude Code names the memory folder of a linked worktree after its repository, not the worktree.
function repositoryRoot(cwd: string): string | null {
  for (let folder = NodePath.resolve(cwd); ; folder = NodePath.dirname(folder)) {
    const dotGit = NodePath.join(folder, ".git");
    if (NodeFS.existsSync(dotGit)) {
      const gitDir = readMemoryFile(dotGit)?.match(/^gitdir: (.+)$/m)?.[1];
      if (gitDir === undefined) return folder;
      const linked = NodePath.resolve(folder, gitDir);
      const common = readMemoryFile(NodePath.join(linked, "commondir"));
      return common === null ? folder : NodePath.dirname(NodePath.resolve(linked, common.trim()));
    }
    if (folder === NodePath.dirname(folder)) return null;
  }
}

/** The `MEMORY.md` indexes the session loads without a tool call. */
export function loadedMemoryIndexes(options: {
  readonly cwd: string | null;
  readonly memoryRoot?: string | undefined;
  readonly memoryProject?: string | undefined;
}): string[] {
  const { cwd, memoryRoot, memoryProject } = options;
  if (memoryRoot === undefined) return [];
  const root = cwd === null ? null : repositoryRoot(cwd);
  const projects = new Set([memoryProject, root === null ? undefined : claudeProjectFolder(root)]);
  return [...projects].flatMap((project) => {
    if (project === undefined) return [];
    const text = readMemoryFile(NodePath.join(memoryRoot, project, "memory", "MEMORY.md"));
    return text === null ? [] : [text];
  });
}

// Ways to reach the memory store that do not name the account's folder.
const INDIRECT_MEMORY_REACH: ReadonlyArray<RegExp> = [
  /(?<![\w.-])MEMORY\.md(?![\w.-])/,
  /\$\{?CLAUDE_CONFIG_DIR(?!\w)/,
  // The account's `.claude` by a relative path, a glob or a variable. A project's own is not it.
  /\.claude\/(?:projects(?![\w.-])|[^\s/]*[*?[{])/,
  /(?:\.\.|\$\{?\w+\}?)\/\.claude(?![\w.-]|\/worktrees)/,
  // The whole folder by its bare name, which is the account's when the shell is at home.
  /(?<![^\s=])(?:\.\/)?\.claude\/?(?![^\s;|&)])/,
  // A project's memory folder from inside the store. `**/memory` is any tree's, and is left out.
  /(?<![\w.*-])(?:-[\w-]+|\*)\/memory(?![\w.*-])/,
  /(?:(?<![\w./-])(?:\.\/)?|\$\{?\w+\}?\/)memory\/(?:[^\s;|&]*\.md(?![\w.-])|[^\s;|&/]*\*(?![\w./-]))/,
  // A bare `cd` goes to the home folder.
  /(?:^|[;&|(\n])[ \t]*cd[ \t]*(?=$|[;&|)\n])/,
];

const HOME_WORD = String.raw`(?<=^|[\s(<>:;&|]|[\w-]=)(?:~(?=$|[/\s;&|)<>])|~[a-z_][\w-]*(?=/)|\$HOME(?!\w)|\$\{HOME\})`;

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Quotes and doubled separators change nothing a shell or a path reads.
const plainPath = (text: string): string =>
  text
    .replace(/["']/g, "")
    .replace(/\\/g, "/")
    .replace(/\/(?:\.?\/)+/g, "/");

// A command, path or glob with the home folder written out, and whether it reaches the store.
function reachOfMemory(memoryRoot: string, text: string) {
  const account = NodePath.dirname(memoryRoot);
  const name = escaped(NodePath.basename(account));
  const home = plainPath(NodeOS.homedir());
  const spelled = plainPath(text)
    // The account's folder may sit in a home other than the server's.
    .replace(new RegExp(`(?:${HOME_WORD})/${name}(?![\\w.-])`, "g"), () => plainPath(account))
    .replace(new RegExp(HOME_WORD, "g"), () => home);
  const folders = [account, memoryRoot, realRoot(account)?.real, realRoot(memoryRoot)?.real];
  const named = folders.some(
    (folder) =>
      folder !== undefined && new RegExp(`${escaped(plainPath(folder))}(?![\\w.-])`).test(spelled),
  );
  // The home folder itself holds the store.
  const wholeHome = new RegExp(`(?<![^\\s=(<>:;&|])${escaped(home)}/?(?![^\\s;&|)<>])`);
  // A glob over the home's hidden folders, such as `~/.cl*`.
  const hiddenGlob = new RegExp(`${escaped(home)}/\\.[\\w-]*[*?[{]`);
  return {
    spelled,
    reaches:
      named ||
      wholeHome.test(spelled) ||
      hiddenGlob.test(spelled) ||
      INDIRECT_MEMORY_REACH.some((pattern) => pattern.test(spelled)),
  };
}

// A search from a folder above the store goes through it.
const holdsStore = (folder: string, memoryRoot: string): boolean =>
  !NodePath.relative(NodePath.resolve(folder), memoryRoot).startsWith("..");

// Whether a word of a command is such a folder, a closing slash or glob aside. A relative word is
// left out: the folder it starts from is the shell's, which is not known here.
const namesFolderAboveStore = (spelled: string, memoryRoot: string): boolean =>
  spelled.split(/[\s;&|()<>=]+/).some((word) => {
    if (!word.startsWith("/")) return false;
    const folder = word.replace(/(?:\/[^/]*[*?[{][^/]*|\/)+$/, "");
    return holdsStore(folder || "/", memoryRoot);
  });

/** Whether a call's result may hold the text of a memory file. `cwd` is the session's. */
export function resultMayHoldMemory(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
  memoryRoot: string | undefined,
  cwd: string | null,
): boolean {
  if (isAiMemoryReadTool(toolName)) return true;
  if (memoryRoot === undefined) return false;
  const { file_path, notebook_path, path, glob, command } = input;
  // Resolved as the guard on built-in reads resolves it: `~`, a relative path and links followed.
  const isMemory = (word: string) => {
    const full = logicalPath(word, NodeOS.homedir(), cwd) ?? word;
    return isMemoryEntryPath(memoryRoot, full) || canAccessMemoryFile(memoryRoot, full);
  };
  switch (toolName) {
    case "Read":
    case "NotebookRead":
      return isMemory(String(file_path ?? notebook_path ?? ""));
    case "Bash":
    case "Monitor": {
      // A continued line's backslash is not a path.
      const line = String(command).replace(/\\\n/g, " ");
      const { spelled, reaches } = reachOfMemory(memoryRoot, line);
      return reaches || namesFolderAboveStore(spelled, memoryRoot);
    }
    case "Grep": {
      if (reachOfMemory(memoryRoot, String(glob ?? "")).reaches) return true;
      // A session with no folder of its own runs in the server's.
      const from = cwd ?? process.cwd();
      const searched = typeof path === "string" && path !== "" ? path : from;
      const { spelled, reaches } = reachOfMemory(memoryRoot, searched);
      const folder = NodePath.resolve(from, spelled);
      return (
        reaches ||
        holdsStore(folder, memoryRoot) ||
        reachOfMemory(memoryRoot, folder).reaches ||
        isMemory(searched)
      );
    }
    default:
      return false;
  }
}

/** Every string of a tool result, those of a JSON text a tool answered with included. */
export function resultTexts(value: unknown, depth = 0): string[] {
  if (depth > 8) return [];
  if (typeof value === "object" && value !== null)
    return Object.values(value).flatMap((child) => resultTexts(child, depth + 1));
  if (typeof value !== "string") return [];
  if (/^\s*[[{]/.test(value)) {
    try {
      return resultTexts(JSON.parse(value), depth + 1);
    } catch {
      return [value];
    }
  }
  return [value];
}
