// oxlint-disable effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  belowRoot,
  contains,
  hasSecretSegment,
  isMissing,
  logicalPath,
  realRoot,
  resolveReal,
  segmentsOf,
  workTreeTop,
  type Root,
} from "./readRoots.ts";

// Write roots: the session scratch folder child that is the working directory, the attachments
// directory, ~/Downloads, ~/Desktop, ~/Documents and the process temporary directory. A path is allowed
// by its real path, outside any work tree, in a text format, with no hidden, secret, `.git` or
// agent-configuration segment below its root. Any other working directory, such as ~/.config, is no root.

export interface WriteRootOptions {
  readonly cwd?: string | null | undefined;
  readonly home?: string | undefined;
  readonly attachmentsDir?: string | undefined;
  // Ahrena's own scratch folder, where each chat gets a folder named from its request. The name of a
  // working directory that is a direct child of it is not judged against the secret names: it is a
  // slug of what the person wrote, not a place a secret lives.
  readonly scratchRoot?: string | undefined;
  // The temporary directories; only the process one when absent, never the shared `/tmp`. Each is taken
  // by its real path, so a link such as macOS `/tmp` is judged where it leads, and is dropped when its
  // own path names a secret or agent configuration or when it holds the home.
  readonly tmpDirs?: ReadonlyArray<string> | undefined;
}

export type ExportFormat = "pdf" | "png";

export interface WritePolicy {
  readonly canWrite: (word: string) => boolean;
  // The real path a write to `word` would reach, or null when the policy refuses it.
  readonly realPath: (word: string) => string | null;
  // The real path an export of `format` would create at `word`: the same roots and refusals as a
  // write, with the format's own extension instead of a text one.
  readonly exportPath: (word: string, format: ExportFormat) => string | null;
}

// True unless the path is known to be missing. Something, even a link, at the real path is a yes, and
// so is a path that cannot be examined (no permission, a loop): only a missing file or folder is a
// no, so the check fails closed. A synchronous check, so a caller can judge and record a path with no
// await between the two.
export function pathExists(real: string): boolean {
  try {
    NodeFS.lstatSync(real);
    return true;
  } catch (error) {
    return !isMissing(error);
  }
}

// The file formats a turn may create for the user, compared in lower case. A path with any other
// extension, none, or only a dot-name (`.profile`) is refused: the formats that can run or configure
// something (a script, a property list, a terminal profile) are never among them.
const TEXT_EXTENSIONS = new Set([".txt", ".md", ".csv", ".tsv", ".json", ".html", ".htm", ".svg"]);

const hasTextExtension = (path: string): boolean =>
  TEXT_EXTENSIONS.has(NodePath.extname(path).toLowerCase());

const hasExtension = (path: string, extension: string): boolean =>
  NodePath.extname(path).toLowerCase() === extension;

const HOME_FOLDERS = ["Downloads", "Desktop", "Documents"] as const;

// Agent and editor configuration, hooks, workflows and build scripts: a write there changes what
// later runs do, and a later session loads a settings file from the folder it starts in. A deny list
// by the owner's decision; a file it does not name is not protected, which is why `hasHiddenSegment`
// refuses every dot-segment below a root as well.
const AGENT_DIRECTORIES = new Set([
  ".claude",
  ".codex",
  ".cursor",
  ".git",
  ".husky",
  ".gemini",
  ".windsurf",
  ".agents",
  ".vscode",
  ".idea",
  ".devcontainer",
  ".opencode",
]);
const AGENT_FILES = new Set([
  ".mcp.json",
  "claude.md",
  "agents.md",
  "gemini.md",
  "claude.local.md",
  "agents.override.md",
  "opencode.json",
  "opencode.jsonc",
  ".cursorrules",
  ".gitmodules",
  ".envrc",
  "lefthook.yml",
  "lefthook.yaml",
  ".lefthook.yml",
  ".pre-commit-config.yaml",
  "package.json",
  "makefile",
]);

// True when any segment starts with a dot: provider workspace configuration (`.kiro`, `.pi`, `.agent`,
// `.github/copilot-instructions.md`) lives in dot-folders no list can keep complete.
const hasHiddenSegment = (segments: ReadonlyArray<string>): boolean =>
  segments.some((segment) => segment.startsWith("."));

// True when a path's segments name agent configuration: one of the folders anywhere, one of the
// files as the last segment, or `.github/workflows` and `.github/actions`.
function namesAgentConfig(segments: ReadonlyArray<string>): boolean {
  const names = segments.map((segment) => segment.toLowerCase());
  if (names.some((name) => AGENT_DIRECTORIES.has(name))) return true;
  if (AGENT_FILES.has(names[names.length - 1] ?? "")) return true;
  return names.some(
    (name, index) =>
      name === ".github" && (names[index + 1] === "workflows" || names[index + 1] === "actions"),
  );
}

// The segments of a path below the home when it lies under it, all of them otherwise.
const belowHome = (path: string, home: string): ReadonlyArray<string> =>
  belowRoot(path, contains(home, path) ? home : "/");

// True when the root is a direct child of Ahrena's scratch folder, by the real path of both and by
// the folder the logical path sits in, so a link elsewhere that points into the scratch folder is not.
function isScratchChild(root: Root, scratchDir: string | undefined): boolean {
  if (scratchDir === undefined) return false;
  const scratchReal = realRoot(scratchDir)?.real;
  const parent = realRoot(NodePath.dirname(root.logical))?.real;
  return (
    scratchReal !== undefined &&
    NodePath.dirname(root.real) === scratchReal &&
    parent === scratchReal
  );
}

// A root whose own path, as written or resolved, carries a secret or `.git` segment, or names agent
// configuration below the home, is no root: only the segments below a root are judged later, so a
// working directory such as `~/.aws` or `~/.claude` would let every file in it through. The last
// segment of a scratch folder's child is the chat's slug and is not judged against the secret names.
function cleanRoot(root: Root | null, home: string, scratchDir?: string | undefined): Root | null {
  if (root === null) return null;
  const homeReal = realRoot(home)?.real ?? home;
  const ownSegments = isScratchChild(root, scratchDir)
    ? [...segmentsOf(root.logical).slice(0, -1), ...segmentsOf(root.real).slice(0, -1)]
    : [...segmentsOf(root.logical), ...segmentsOf(root.real)];
  const belowTheHome = [belowHome(root.logical, home), belowHome(root.real, homeReal)];
  return hasSecretSegment(ownSegments) || belowTheHome.some(namesAgentConfig) ? null : root;
}

function scratchRoot(
  cwd: string | null | undefined,
  home: string,
  scratchDir?: string | undefined,
): Root | null {
  if (typeof cwd !== "string" || !NodePath.isAbsolute(cwd)) return null;
  const root = cleanRoot(realRoot(cwd), home, scratchDir);
  if (root === null || !isScratchChild(root, scratchDir) || workTreeTop(root.real) !== null)
    return null;
  const homeReal = realRoot(home)?.real ?? home;
  return contains(root.real, homeReal) ? null : root;
}

// A temporary directory is no root when it holds the home: every file of the account would be one.
function tmpRoot(directory: string, home: string): Root | null {
  const root = cleanRoot(realRoot(directory), home);
  const homeReal = realRoot(home)?.real ?? home;
  return root === null || contains(root.real, homeReal) ? null : root;
}

function writeRoots(options: WriteRootOptions, home: string): ReadonlyArray<Root> {
  const candidates: Array<Root | null> = [
    scratchRoot(options.cwd, home, options.scratchRoot),
    ...HOME_FOLDERS.map((name) => realRoot(NodePath.join(home, name))),
    options.attachmentsDir === undefined ? null : cleanRoot(realRoot(options.attachmentsDir), home),
    ...(options.tmpDirs ?? [NodeOS.tmpdir()]).map((directory) => tmpRoot(directory, home)),
  ];
  return candidates.filter((root): root is Root => root !== null);
}

export function makeWritePolicy(options: WriteRootOptions = {}): WritePolicy {
  const home = options.home ?? NodeOS.homedir();
  const cwd =
    typeof options.cwd === "string" && NodePath.isAbsolute(options.cwd) ? options.cwd : null;
  const roots = writeRoots(options, home);

  // The one judgement: where the path leads, which root holds it and what its segments name. Only
  // the file format differs between a write and an export.
  const judge = (word: string, hasAllowedExtension: (path: string) => boolean): string | null => {
    const logical = logicalPath(
      word,
      home,
      scratchRoot(cwd, home, options.scratchRoot) === null ? null : cwd,
    );
    const real = logical === null ? null : resolveReal(logical);
    if (logical === null || real === null) return null;
    if (!hasAllowedExtension(real) || !hasAllowedExtension(logical)) return null;
    if (workTreeTop(real) !== null) return null;
    const root = roots.find((candidate) => contains(candidate.real, real));
    if (root === undefined) return null;
    const below = [belowRoot(logical, root.logical), belowRoot(real, root.real)];
    return below.some(
      (segments) =>
        hasHiddenSegment(segments) || hasSecretSegment(segments) || namesAgentConfig(segments),
    )
      ? null
      : real;
  };

  const realPath = (word: string): string | null => judge(word, hasTextExtension);
  const exportPath = (word: string, format: ExportFormat): string | null =>
    judge(word, (path) => hasExtension(path, `.${format}`));

  return { canWrite: (word) => realPath(word) !== null, realPath, exportPath };
}

// The child of Ahrena's scratch folder that holds an absolute path, taken as the working directory
// for a judgement that has none of its own; null for any other path. The policy still checks that it
// is a real child, outside every work tree, so a path that only looks like one gets no root.
export function scratchChildOf(word: string, scratchRoot: string | undefined): string | null {
  if (scratchRoot === undefined || !NodePath.isAbsolute(word)) return null;
  const [child, ...rest] = NodePath.relative(scratchRoot, NodePath.resolve(word)).split(
    NodePath.sep,
  );
  return child === undefined || child === "" || child === ".." || rest.length === 0
    ? null
    : NodePath.join(scratchRoot, child);
}

export type ExportJudgement =
  | { readonly outcome: "allowed"; readonly page: string | undefined; readonly output: string }
  | { readonly outcome: "not-absolute"; readonly role: "page" | "output"; readonly word: string }
  | { readonly outcome: "refused"; readonly role: "page" | "output"; readonly word: string };

// The one judgement of an export's paths, shared by the guard and the server so a path one accepts
// the other does. `~/` expands as a write's does; a relative word, file URL, `~user` or empty word
// is not absolute. `policyFor` gives the policy for an absolute word. The page is judged first.
export function judgeExport(
  input: {
    readonly page?: string | undefined;
    readonly output: string;
    readonly format: ExportFormat;
  },
  policyFor: (absoluteWord: string) => WritePolicy,
  home: string = NodeOS.homedir(),
): ExportJudgement {
  const absolute = (word: string): string | null => {
    const logical = logicalPath(word, home, null);
    return logical !== null && NodePath.isAbsolute(logical) ? logical : null;
  };
  let page: string | undefined;
  if (input.page !== undefined) {
    const word = absolute(input.page);
    if (word === null) return { outcome: "not-absolute", role: "page", word: input.page };
    const real = policyFor(word).realPath(word);
    if (real === null) return { outcome: "refused", role: "page", word: input.page };
    page = real;
  }
  const outputWord = absolute(input.output);
  if (outputWord === null) return { outcome: "not-absolute", role: "output", word: input.output };
  const output = policyFor(outputWord).exportPath(outputWord, input.format);
  return output === null
    ? { outcome: "refused", role: "output", word: input.output }
    : { outcome: "allowed", page, output };
}
