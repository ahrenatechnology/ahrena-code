// oxlint-disable effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import * as NodePath from "node:path";

import { contains, realRoot, resolveReal } from "./readRoots.ts";

// What Auto may touch of the person's memory. It may read every project's `memory/` folder under the
// Claude account's config directory (`<projects>/<project>/memory/`), but write only the session's own
// project's; plus the ai-memory tools that only read. One definition serves the account rollback, the
// pre-call guard, the post-turn check and the read-only shell.

// A project folder is one path segment: a name that is empty, climbs or nests names none.
const isFolderName = (name: string): boolean =>
  name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\0");

// The project of a file below `<projects>/<project>/memory/`, judged by its path as written (no link
// followed); null for any other path.
function memoryEntryProject(projectsDir: string, filePath: string): string | null {
  const relative = NodePath.relative(projectsDir, NodePath.resolve(filePath));
  const [project, folder, ...rest] = relative.split(NodePath.sep);
  return !NodePath.isAbsolute(relative) &&
    project !== undefined &&
    project !== ".." &&
    folder === "memory" &&
    rest.length > 0
    ? project
    : null;
}

// A file below `<projects>/<project>/memory/`, judged by its path as written (no link followed).
export function isMemoryEntryPath(projectsDir: string, filePath: string): boolean {
  return memoryEntryProject(projectsDir, filePath) !== null;
}

// The real path of `word`, with every link resolved, as a memory file of the real projects directory:
// its project, or null. A file that does not exist yet counts when its nearest existing ancestor
// resolves inside the memory folder. Anything unresolvable is null.
function realMemoryProject(projectsDir: string | undefined, word: string): string | null {
  if (projectsDir === undefined || word === "" || word.includes("\0")) return null;
  if (!NodePath.isAbsolute(word) || !NodePath.isAbsolute(projectsDir)) return null;
  const root = realRoot(projectsDir)?.real;
  const real = resolveReal(word);
  return root === undefined || real === null ? null : memoryEntryProject(root, real);
}

// True for READING: `word` is a memory file of any project of the real projects directory.
export function canAccessMemoryFile(projectsDir: string | undefined, word: string): boolean {
  return realMemoryProject(projectsDir, word) !== null;
}

// True for WRITING: the same, and only of the session's own project, so text Auto read cannot plant
// a decision in another project's memory. The project is judged on the real path: a link from the
// own memory folder to another project's memory leads outside it and is refused.
export function canWriteMemoryFile(
  projectsDir: string | undefined,
  ownProject: string | undefined,
  word: string,
): boolean {
  if (ownProject === undefined || !isFolderName(ownProject)) return false;
  return realMemoryProject(projectsDir, word) === ownProject;
}

// True for a write a direct answer must be asked for: `word` lies under the projects directory, as
// written or by its real path, and is neither the session's own memory folder nor a file in it that
// `canWriteMemoryFile` accepts. Later sessions read all of it.
export function isForeignMemoryWrite(
  projectsDir: string | undefined,
  ownProject: string | undefined,
  word: string,
): boolean {
  if (projectsDir === undefined) return false;
  // `word/_` is accepted when `word` is the own memory folder itself.
  if ([word, `${word}/_`].some((path) => canWriteMemoryFile(projectsDir, ownProject, path)))
    return false;
  const roots = [NodePath.resolve(projectsDir), realRoot(projectsDir)?.real ?? projectsDir];
  return [NodePath.resolve(word), resolveReal(word) ?? word].some((path) =>
    roots.some((root) => contains(root.toLowerCase(), path.toLowerCase())),
  );
}

// Claude Code names a project's folder after the session's resolved working directory: every
// character that is not an ASCII letter or digit becomes `-`, and a name over 200 characters is cut
// to 200 and given `-` and the base-36 absolute value of the Java string hash of the whole path
// (the `Ir` function of the Claude Agent SDK's core bundle, 0.3.321).
const PROJECT_FOLDER_LIMIT = 200;

export function claudeProjectFolder(cwd: string): string {
  const name = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  if (name.length <= PROJECT_FOLDER_LIMIT) return name;
  let hash = 0;
  for (let index = 0; index < cwd.length; index += 1)
    hash = ((hash << 5) - hash + cwd.charCodeAt(index)) | 0;
  return `${name.slice(0, PROJECT_FOLDER_LIMIT)}-${Math.abs(hash).toString(36)}`;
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

// The server names Claude Code gives the ai-memory server: its own name, and the name it builds for
// a plugin's server (`plugin_<plugin>_<server>`). A closed set: a lookalike name is another server.
const AI_MEMORY_SERVERS: ReadonlySet<string> = new Set(["ai-memory", "plugin_ai-memory_ai-memory"]);

// `mcp__<server>__<tool>` where the server is one of AI_MEMORY_SERVERS and the tool only reads. A
// write tool, another server and a bare tool name are not.
export function isAiMemoryReadTool(toolName: string): boolean {
  if (!toolName.startsWith("mcp__")) return false;
  const [server, tool, ...extra] = toolName.slice("mcp__".length).split("__");
  return (
    extra.length === 0 &&
    server !== undefined &&
    tool !== undefined &&
    AI_MEMORY_SERVERS.has(server) &&
    AI_MEMORY_READ_TOOLS.has(tool)
  );
}
