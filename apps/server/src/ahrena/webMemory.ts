// Classify observed results only. Paths never grant a read or supply memory content.
// oxlint-disable effecttsgo/node-builtin-import -- Synchronous path checks inside a tool hook.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  checkoutRoot,
  contains,
  logicalPath,
  privateReadRoots,
  resolveReal,
  type ReadRootOptions,
} from "./readRoots.ts";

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
function reachOfMemory(root: string, text: string, homePath: string) {
  const account = NodePath.basename(root) === "projects" ? NodePath.dirname(root) : root;
  const name = escaped(NodePath.basename(account));
  const home = plainPath(homePath);
  const spelled = plainPath(text)
    // The account's folder may sit in a home other than the server's.
    .replace(new RegExp(`(?:${HOME_WORD})/${name}(?![\\w.-])`, "g"), () => plainPath(account))
    .replace(new RegExp(HOME_WORD, "g"), () => home);
  const folders = [account, root];
  const named = folders.some((folder) =>
    new RegExp(`${escaped(plainPath(folder))}(?![\\w.-])`).test(spelled),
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

/** Results can contain private text even on failure or on a turn without an answer guard. */
export function resultMayHoldMemory(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
  options: ReadRootOptions,
): boolean {
  if (!["Read", "NotebookRead", "Bash", "Monitor", "Grep", "Glob"].includes(toolName)) return false;
  const { file_path, notebook_path, path, glob, command } = input;
  const home = options.home ?? NodeOS.homedir();
  const cwd = options.cwd ?? process.cwd();
  const roots = privateReadRoots(options, home, checkoutRoot(cwd, home));
  const reachesStore = (word: string, recursive: boolean) => {
    const logical = logicalPath(word, home, cwd);
    if (logical === null) return false;
    return [NodePath.resolve(logical), resolveReal(logical)].some(
      (candidate) =>
        candidate !== null &&
        roots.some((root) => contains(root, candidate) || (recursive && contains(candidate, root))),
    );
  };
  if (toolName === "Read" || toolName === "NotebookRead")
    return reachesStore(String(file_path ?? notebook_path ?? ""), false);
  if (toolName === "Bash" || toolName === "Monitor") {
    const line = String(command).replace(/\\\n/g, " ");
    const words = new Set<string>();
    for (const root of roots) {
      const { spelled, reaches } = reachOfMemory(root, line, home);
      if (reaches) return true;
      for (const word of spelled.split(/[\s;&|()<>=]+/)) {
        if (word === "" || word.startsWith("-")) continue;
        words.add(word.replace(/(?:\/[^/]*[*?[{][^/]*|\/)+$/, "") || "/");
      }
    }
    return [...words].some((word) => reachesStore(word, true));
  }
  const searched = typeof path === "string" && path !== "" ? path : cwd;
  return (
    reachesStore(searched, true) ||
    roots.some(
      (root) =>
        reachOfMemory(root, String(glob ?? input.pattern ?? ""), home).reaches ||
        reachOfMemory(root, searched, home).reaches ||
        reachOfMemory(root, NodePath.resolve(cwd, searched), home).reaches,
    )
  );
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
