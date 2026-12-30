// oxlint-disable effecttsgo/node-builtin-import -- Check the opened file's identity before reading it.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { Instance, OwnedMemory } from "./OwnedMemory.ts";
import { linkedNotes } from "./claudeMemoryLinks.ts";

interface Owner extends Pick<Instance, "instanceId"> {
  readonly projectId: string;
}

export interface ClaudeMemoryImport {
  readonly owner: Owner;
  readonly complete: boolean;
  readonly entries: ReadonlyMap<string, ClaudeMemoryEntry>;
  readonly failures: readonly ImportFailure[];
}

export const CLAUDE_MEMORY_RANKS = ["standing-decision", "context"] as const;
type ClaudeMemoryRank = (typeof CLAUDE_MEMORY_RANKS)[number];

interface ClaudeMemoryEntry {
  readonly sourcePath: string;
  readonly rank: ClaudeMemoryRank;
  readonly content: string;
}

const STANDING_TYPES = new Set(["feedback", "project"]);
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?(?:\n|$)/u;

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object" && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

async function rankOf(content: string): Promise<ClaudeMemoryRank> {
  const frontmatter = FRONTMATTER.exec(content)?.[1];
  if (frontmatter === undefined) return "context";
  const { parse } = await import("yaml");
  let document: unknown;
  try {
    document = parse(frontmatter);
  } catch {
    return "context";
  }
  const type = field(field(document, "metadata"), "type") ?? field(document, "type");
  return typeof type === "string" && STANDING_TYPES.has(type) ? "standing-decision" : "context";
}

const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;

interface ImportFailure {
  readonly reason: "read_failed";
  readonly correlationId: string;
}

interface ImportState {
  remaining: number;
  readonly failures: ImportFailure[];
}

async function readContent(file: NodeFS.promises.FileHandle, size: number, state: ImportState) {
  if (size > MAX_FILE_BYTES || size > state.remaining) return undefined;
  const buffer = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await file.read(buffer, offset, size - offset, offset);
    if (!bytesRead) return undefined;
    state.remaining -= bytesRead;
    offset += bytesRead;
  }
  if ((await file.stat()).size !== size) return undefined;
  return buffer.toString("utf8");
}

async function readNote(
  sourcePath: string,
  state: ImportState,
): Promise<ClaudeMemoryEntry | undefined> {
  try {
    const before = await NodeFS.promises.lstat(sourcePath);
    if (
      !before.isFile() ||
      before.nlink !== 1 ||
      (await NodeFS.promises.realpath(sourcePath)) !== sourcePath
    ) {
      return undefined;
    }
    const file = await NodeFS.promises.open(
      sourcePath,
      NodeFS.promises.constants.O_RDONLY | NodeFS.promises.constants.O_NONBLOCK,
    );
    try {
      const opened = await file.stat();
      if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1) {
        return undefined;
      }
      if ((await NodeFS.promises.realpath(sourcePath)) !== sourcePath) return undefined;
      const content = await readContent(file, opened.size, state);
      if (content === undefined) return undefined;
      return { sourcePath, rank: await rankOf(content), content };
    } finally {
      await file.close();
    }
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ELOOP" && code !== "ENAMETOOLONG") {
      state.failures.push({ reason: "read_failed", correlationId: NodeCrypto.randomUUID() });
    }
    return undefined;
  }
}

// The caller resolves both the owner and its memory directory from the authorized project.
export async function importClaudeMemory(
  scope: Owner,
  directory: string,
  previous?: ClaudeMemoryImport,
): Promise<ClaudeMemoryImport> {
  const { instanceId, projectId } = scope;
  const owner = { instanceId, projectId };
  const state: ImportState = { remaining: MAX_TOTAL_BYTES, failures: [] };
  const entries = new Map<string, ClaudeMemoryEntry>();
  const result = { owner, entries, failures: state.failures, complete: false };
  if (
    !instanceId ||
    !projectId ||
    instanceId.trim() !== instanceId ||
    projectId.trim() !== projectId
  ) {
    return result;
  }
  const unchanged =
    previous?.owner.instanceId === instanceId && previous.owner.projectId === projectId
      ? { ...result, entries: previous.entries, complete: previous.complete }
      : result;
  if (!NodePath.isAbsolute(directory)) return unchanged;
  const root = NodePath.resolve(directory);
  const index = await readNote(NodePath.join(root, "MEMORY.md"), state);
  if (!index) return unchanged;
  const reportFailure = () => {
    state.failures.push({ reason: "read_failed", correlationId: NodeCrypto.randomUUID() });
  };
  let notes: Set<string>;
  try {
    notes = linkedNotes(index.content, reportFailure);
    for (const name of notes) {
      if (/(?:transcript|session|rollout|chat[-_]?log)/iu.test(name)) notes.delete(name);
    }
  } catch {
    reportFailure();
    return unchanged;
  }
  if (state.failures.length && unchanged.entries.size) return unchanged;
  entries.set(index.sourcePath, index);
  for (const name of notes) {
    const sourcePath = NodePath.join(root, name);
    const note = await readNote(sourcePath, state);
    if (note) entries.set(sourcePath, note);
  }
  return { ...result, complete: entries.size === notes.size + 1 && state.failures.length === 0 };
}

export const importClaudeMemoryIfReady = Effect.fn("ClaudeMemory.importIfReady")(function* (
  service: Pick<OwnedMemory["Service"], "getInstance">,
  scope: Owner,
  directory: string,
  previous?: ClaudeMemoryImport,
) {
  const before = yield* service.getInstance;
  if (Option.isNone(before) || before.value.instanceId !== scope.instanceId) {
    return Option.none<ClaudeMemoryImport>();
  }
  const result = yield* Effect.promise(() => importClaudeMemory(scope, directory, previous));
  const after = yield* service.getInstance;
  return Option.isSome(after) && after.value === before.value
    ? Option.some(result)
    : Option.none<ClaudeMemoryImport>();
});
