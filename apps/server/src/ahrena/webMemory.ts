// The memory text a turn holds, as Auto's web-fetch checks learn of it: the indexes a session loads
// by itself, and the results of calls that read a memory file.

// oxlint-disable effecttsgo/node-builtin-import -- Read synchronously inside a tool-call hook.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  canAccessMemoryFile,
  claudeProjectFolder,
  isAiMemoryReadTool,
  isMemoryEntryPath,
} from "./autoMemory.ts";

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

/** Whether a call's result may hold the text of a memory file. */
export function resultMayHoldMemory(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
  memoryRoot: string | undefined,
): boolean {
  if (isAiMemoryReadTool(toolName)) return true;
  if (memoryRoot === undefined) return false;
  const { file_path, notebook_path, path, glob, command } = input;
  const isMemory = (word: string) =>
    isMemoryEntryPath(memoryRoot, word) || canAccessMemoryFile(memoryRoot, word);
  switch (toolName) {
    case "Read":
    case "NotebookRead":
      return isMemory(String(file_path ?? notebook_path ?? ""));
    case "Bash":
      return /memory|\.claude/i.test(String(command)) || String(command).includes(memoryRoot);
    case "Grep": {
      if (typeof path !== "string") return /memory/i.test(String(glob ?? ""));
      const below = NodePath.relative(NodePath.resolve(path), memoryRoot);
      return !below.startsWith("..") || /memory|\.claude/i.test(path);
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
