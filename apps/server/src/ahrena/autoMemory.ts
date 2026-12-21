// oxlint-disable effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import * as NodePath from "node:path";

import { realRoot, resolveReal } from "./readRoots.ts";

// What Auto may touch of the person's memory: the files under `<projects>/<project>/memory/` of the
// Claude account's config directory, and the ai-memory tools that only read. One definition serves
// the account rollback, the pre-call guard, the post-turn check and the read-only shell.

// A file below `<projects>/<project>/memory/`, judged by its path as written (no link followed).
export function isMemoryEntryPath(projectsDir: string, filePath: string): boolean {
  const relative = NodePath.relative(projectsDir, NodePath.resolve(filePath));
  const [project, folder, ...rest] = relative.split(NodePath.sep);
  return (
    !NodePath.isAbsolute(relative) && project !== ".." && folder === "memory" && rest.length > 0
  );
}

// True when `word` is an absolute path whose real path, with every link resolved, is a memory file
// of the real projects directory. A file that does not exist yet counts when its nearest existing
// ancestor resolves inside the memory folder. Anything unresolvable is refused.
export function canAccessMemoryFile(projectsDir: string | undefined, word: string): boolean {
  if (projectsDir === undefined || word === "" || word.includes("\0")) return false;
  if (!NodePath.isAbsolute(word) || !NodePath.isAbsolute(projectsDir)) return false;
  const root = realRoot(projectsDir)?.real;
  const real = resolveReal(word);
  return root !== undefined && real !== null && isMemoryEntryPath(root, real);
}

const AI_MEMORY_READ_TOOLS: ReadonlySet<string> = new Set([
  "memory_query",
  "memory_read_page",
  "memory_recent",
  "memory_briefing",
  "memory_explore",
  "memory_status",
  "memory_handoff_list",
  "memory_message_list",
  "memory_read_session_observations",
]);

const AI_MEMORY_SERVER = /(?:^|_)ai-memory$/i;

// `mcp__<server>__<tool>` where the server is ai-memory (or a plugin's copy of it) and the tool only
// reads. A write tool, another server and a bare tool name are not.
export function isAiMemoryReadTool(toolName: string): boolean {
  if (!toolName.startsWith("mcp__")) return false;
  const [server, tool, ...extra] = toolName.slice("mcp__".length).split("__");
  return (
    extra.length === 0 &&
    server !== undefined &&
    tool !== undefined &&
    AI_MEMORY_SERVER.test(server) &&
    AI_MEMORY_READ_TOOLS.has(tool)
  );
}
