// oxlint-disable effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  belowRoot,
  checkoutRoot,
  contains,
  hasSecretSegment,
  logicalPath,
  realRoot,
  resolveReal,
  segmentsOf,
  type Root,
} from "./readRoots.ts";
import { cleanRoot, scratchRoot } from "./writeRoots.ts";

// What a consult or blocked turn may look at with Claude's `Read`, `Grep` and `Glob`. A path is
// judged as written and by its real path. Below the session's checkout, scratch folder or
// attachments only secret and `.git` names protect it; anywhere else a hidden name, `~/Library` and
// the system folders do too. A recursive search can still match a protected file below its root.

export interface BuiltinReadOptions {
  readonly cwd?: string | null | undefined;
  readonly home?: string | undefined;
  readonly attachmentsDir?: string | undefined;
  readonly scratchRoot?: string | undefined;
}

const SYSTEM_FOLDERS = ["/etc", "/private/etc", "/proc", "/dev", "/sys"];
const BRACES = /\{([^{}]*)\}/;
const WILDCARD = /[*?[\]{}\\]/;
const PATTERN_LIMIT = 64;

// The pattern with its brace alternatives written out; null when there are too many to judge.
function braceAlternatives(pattern: string): ReadonlyArray<string> | null {
  const alternatives = [pattern];
  for (;;) {
    const at = alternatives.findIndex((alternative) => BRACES.test(alternative));
    if (at === -1) return alternatives;
    const current = alternatives[at] ?? "";
    const [braced = "", body = ""] = BRACES.exec(current) ?? [];
    alternatives.splice(
      at,
      1,
      ...body.split(",").map((part) => current.replace(braced, () => part)),
    );
    if (alternatives.length > PATTERN_LIMIT) return null;
  }
}

function makeJudge(options: BuiltinReadOptions) {
  const home = options.home ?? NodeOS.homedir();
  const homes = [home, realRoot(home)?.real ?? home];
  const cwd =
    typeof options.cwd === "string" && NodePath.isAbsolute(options.cwd) ? options.cwd : null;
  const { attachmentsDir } = options;
  const checkout = checkoutRoot(cwd, home);
  const roots = [
    checkout,
    scratchRoot(cwd, home, options.scratchRoot),
    attachmentsDir === undefined ? null : cleanRoot(realRoot(attachmentsDir), home),
  ].filter((root): root is Root => root !== null);
  // A Claude home can link into a checkout. Its projects stay private even there.
  const privateRoots = new Set<string>();
  const protect = (path: string) => {
    privateRoots.add(path);
    privateRoots.add(resolveReal(path) ?? path);
  };
  protect(NodePath.join(home, ".claude", "projects"));
  // ServerConfig puts attachments and OwnedMemoryStorage under the same state directory.
  if (attachmentsDir !== undefined) {
    protect(NodePath.join(NodePath.dirname(attachmentsDir), "owned-memory"));
  }
  if (checkout !== null) {
    const local = realRoot(NodePath.join(checkout.real, ".claude", "projects"));
    if (local !== null) {
      privateRoots.add(local.logical);
      privateRoots.add(local.real);
    }
  }

  // The folder of `roots` a path lies in, as that folder is spelled in it.
  const rootOf = (path: string): string | undefined =>
    roots.flatMap((root) => [root.logical, root.real]).find((root) => contains(root, path));

  const namesProtected = (path: string): boolean => {
    for (const root of privateRoots) if (contains(root, path)) return true;
    const root = rootOf(path);
    if (root !== undefined) return hasSecretSegment(belowRoot(path, root));
    const segments = segmentsOf(path);
    return (
      hasSecretSegment(segments) ||
      segments.some((segment) => segment.startsWith(".")) ||
      SYSTEM_FOLDERS.some((folder) => contains(folder, path)) ||
      homes.some((own) => contains(`${own}/library`.toLowerCase(), path.toLowerCase()))
    );
  };

  const spellings = (word: string): ReadonlyArray<string> | null => {
    const logical = logicalPath(word, home, cwd);
    const real = logical === null ? null : resolveReal(logical);
    return logical === null || real === null ? null : [NodePath.normalize(logical), real];
  };

  const canRead = (word: string): boolean => spellings(word)?.some(namesProtected) === false;

  // A search reads everything below its root, so the root must not hold the home or the memory.
  const held = [...homes, ...privateRoots];
  const canSearch = (word: string): boolean => {
    const paths = spellings(word);
    return (
      paths !== null &&
      !paths.some((path) => namesProtected(path) || held.some((root) => contains(path, root)))
    );
  };

  // A file pattern below `base`: its literal folders are judged as a search root, the rest by name.
  const canMatch = (pattern: string, base: string): boolean => {
    const alternatives = braceAlternatives(pattern);
    if (alternatives === null) return false;
    return (
      alternatives
        // Whole, for a folder name with a space, and by item, for a list.
        .flatMap((alternative) => [alternative, ...alternative.split(/[\s,]+/)])
        .every((alternative) => {
          const parts = alternative.split("/");
          const firstWild = parts.findIndex((part) => WILDCARD.test(part));
          const literal = parts.slice(0, firstWild === -1 ? parts.length : firstWild).join("/");
          const absolute = alternative.startsWith("/") || alternative.startsWith("~");
          const prefix = absolute ? literal || "/" : literal === "" ? base : `${base}/${literal}`;
          if (parts.includes("..") || (prefix !== base && !canSearch(prefix))) return false;
          const tail = parts.slice(firstWild === -1 ? parts.length : firstWild);
          const names = tail.map((part) => part.replace(/[*?[\]\\]/g, ""));
          // A file pattern such as `*.md` asks for an extension, not for a hidden name; a folder
          // pattern such as `*.config` can still name a hidden folder.
          const hidden = tail.some((part, index) => {
            const marks = index === tail.length - 1 ? /[[\]\\]/g : /[*?[\]\\]/g;
            return part.replace(marks, "").startsWith(".");
          });
          const inRoot = (spellings(prefix) ?? []).every((path) => rootOf(path) !== undefined);
          return !hasSecretSegment(names) && (inRoot || !hidden);
        })
    );
  };

  return { cwd, canRead, canSearch, canMatch };
}

/** True when the call reads a protected place, false when it does not; null when it is no built-in read. */
export function isProtectedBuiltinRead(
  toolName: string,
  toolInput: unknown,
  options: BuiltinReadOptions,
): boolean | null {
  if (toolName !== "Read" && toolName !== "Grep" && toolName !== "Glob") return null;
  const fields: Record<string, unknown> =
    typeof toolInput === "object" && toolInput !== null ? { ...toolInput } : {};
  const judge = makeJudge(options);
  if (toolName === "Read")
    return typeof fields.file_path !== "string" || !judge.canRead(fields.file_path);
  const base = fields.path ?? judge.cwd;
  if (typeof base !== "string" || !judge.canSearch(base)) return true;
  const pattern = toolName === "Glob" ? fields.pattern : fields.glob;
  if (pattern === undefined) return toolName === "Glob";
  return typeof pattern !== "string" || !judge.canMatch(pattern, base);
}
