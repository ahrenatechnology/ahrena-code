// The pre-call guard and the result observer share this judgement. Paths never authorize memory.
// oxlint-disable effecttsgo/node-builtin-import -- Synchronous path checks inside a tool hook.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { parseShellCommands } from "./readOnlyShell.ts";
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

const normalizeSeparators = (text: string, paths: NodePath.PlatformPath): string =>
  text
    .replace(/\\/g, "/")
    .replace(/\/(?:\.?\/)+/g, (slashes, offset: number, line: string) =>
      paths.sep === "\\" &&
      slashes === "//" &&
      (offset === 0 || /[\s=;&|()<>]/.test(line.charAt(offset - 1)))
        ? "//"
        : "/",
    );

const plainPath = (text: string, paths: NodePath.PlatformPath): string =>
  normalizeSeparators(text.replace(/["']/g, ""), paths);

// A command, path or glob with the home folder written out, and whether it reaches the store.
function reachOfMemory(root: string, text: string, homePath: string, paths: NodePath.PlatformPath) {
  const flags = paths.sep === "\\" ? "i" : "";
  const account = new RegExp("^projects$", flags).test(paths.basename(root))
    ? paths.dirname(root)
    : root;
  const name = escaped(paths.basename(account));
  const home = plainPath(homePath, paths);
  const spelled = plainPath(text, paths)
    // The account's folder may sit in a home other than the server's.
    .replace(new RegExp(`(?:${HOME_WORD})/${name}(?![\\w.-])`, "g" + flags), () =>
      plainPath(account, paths),
    )
    .replace(new RegExp(HOME_WORD, "g"), () => home);
  const folders = [account, root];
  const named = folders.some((folder) =>
    new RegExp(`${escaped(plainPath(folder, paths))}(?![\\w.-])`, flags).test(spelled),
  );
  // The home folder itself holds the store.
  const wholeHome = new RegExp(`(?<![^\\s=(<>:;&|])${escaped(home)}/?(?![^\\s;&|)<>])`, flags);
  // A glob over the home's hidden folders, such as `~/.cl*`.
  const hiddenGlob = new RegExp(`${escaped(home)}/\\.[\\w-]*[*?[{]`, flags);
  return {
    spelled,
    reaches:
      named ||
      wholeHome.test(spelled) ||
      hiddenGlob.test(spelled) ||
      INDIRECT_MEMORY_REACH.some((pattern) => pattern.test(spelled)),
  };
}

// With no explicit search root, the pattern is not a path. Unknown options can consume
// operands, so only clear a search when its path is unambiguous.
function searchesWorkingDirectory(line: string, paths: NodePath.PlatformPath): boolean {
  // Bash consumes unquoted backslashes. Check both shell escapes and Windows separators.
  return (
    searchesFromCwd(line, paths) ||
    (paths.sep === "\\" &&
      line.includes("\\") &&
      searchesFromCwd(line.replaceAll("\\", "/"), paths))
  );
}

function searchesFromCwd(line: string, paths: NodePath.PlatformPath): boolean {
  const commands = parseShellCommands(line);
  if (!commands) return true;
  return commands.some(({ words }) => {
    const programs = words.map(({ text }) => {
      const name = paths.basename(text);
      return paths.sep === "\\" ? name.toLowerCase().replace(/\.exe$/, "") : name;
    });
    const at = programs.findIndex((name) => /^(?:ls|find|rg|[ef]?grep|fd)$/.test(name));
    if (at < 0) return false;
    const program = programs[at];
    const args = words.slice(at + 1);
    if (program === "find") return !args.length || args[0]!.text.startsWith("-");
    let operands = 0;
    for (const { text, dynamic } of args) {
      if (dynamic) return true;
      if (/^(?:-[riRnlHFvw]+|--hidden|--recursive|--files|--no-ignore)$/.test(text)) continue;
      if (text.startsWith("-")) return true;
      operands++;
    }
    return operands <= (program === "ls" ? 0 : 1);
  });
}

/** Results can contain private text even on failure or on a turn without an answer guard. */
export function resultMayHoldMemory(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
  options: ReadRootOptions & { readonly shellPaths?: NodePath.PlatformPath },
): boolean {
  if (!["Read", "NotebookRead", "Bash", "Monitor", "Grep", "Glob"].includes(toolName)) return false;
  const home = options.home ?? NodeOS.homedir();
  const cwd = options.cwd ?? process.cwd();
  const roots = privateReadRoots(options, home, checkoutRoot(cwd, home));
  return classifyMemoryResult(toolName, input, {
    home,
    cwd,
    roots,
    paths: NodePath,
    shellPaths: options.shellPaths ?? NodePath,
    real: resolveReal,
  });
}

export function classifyMemoryResult(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
  {
    home,
    cwd,
    roots,
    paths,
    shellPaths = paths,
    real,
  }: {
    readonly home: string;
    readonly cwd: string;
    readonly roots: readonly string[];
    readonly paths: NodePath.PlatformPath;
    readonly shellPaths?: NodePath.PlatformPath;
    readonly real: (path: string) => string | null;
  },
): boolean {
  const { file_path, notebook_path, path, glob, command } = input;
  const reachesStore = (word: string, recursive: boolean) => {
    const logical = logicalPath(word, home, cwd, paths);
    if (/(?:^|\/)\.claude\/projects(?:\/|$)/i.test(plainPath(word, paths))) return true;
    if (logical === null) return false;
    return [paths.resolve(logical), real(logical)].some(
      (candidate) =>
        candidate !== null &&
        roots.some(
          (root) =>
            contains(root, candidate, paths) || (recursive && contains(candidate, root, paths)),
        ),
    );
  };
  if (toolName === "Read" || toolName === "NotebookRead")
    return reachesStore(String(file_path ?? notebook_path ?? ""), false);
  if (toolName === "Bash" || toolName === "Monitor") {
    const line = String(command).replace(/\\\n/g, " ");
    if (reachesStore(cwd, true) && searchesWorkingDirectory(line, shellPaths)) return true;
    // In a POSIX shell `\x` is `x`, so `\|` in a pattern leaves no lone `/`.
    const unescaped = (text: string) =>
      paths.sep === "/" ? text.replace(/\\([\s\S])/g, "$1") : text;
    const words = new Set<string>();
    const addPath = (word: string) => {
      if (word === "" || word.startsWith("-")) return;
      words.add(word.replace(/(?:\/[^/]*[*?[{][^/]*|\/)+$/, "") || "/");
    };
    // Parsed operands retain literal shell delimiters that the fallback splits below.
    const addOperand = (text: string) => {
      const word = normalizeSeparators(unescaped(text), paths);
      words.add(word);
      addPath(word);
    };
    const lines =
      paths.sep === "\\" && line.includes("\\") ? [line, line.replaceAll("\\", "/")] : [line];
    for (const source of lines) {
      for (const command of parseShellCommands(source) ?? []) {
        for (const { text } of command.words) addOperand(text);
        for (const target of command.redirects) addOperand(target);
      }
    }
    for (const root of roots) {
      if (reachOfMemory(root, line, home, paths).reaches) return true;
      const { spelled } = reachOfMemory(root, unescaped(line), home, paths);
      for (const word of spelled.split(/[\s;&|()<>=]+/)) addPath(word);
    }
    return [...words].some((word) => reachesStore(word, true));
  }
  const searched = typeof path === "string" && path !== "" ? path : cwd;
  return (
    reachesStore(searched, true) ||
    roots.some(
      (root) =>
        reachOfMemory(root, String(glob ?? input.pattern ?? ""), home, paths).reaches ||
        reachOfMemory(root, searched, home, paths).reaches ||
        reachOfMemory(root, paths.resolve(cwd, searched), home, paths).reaches,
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
