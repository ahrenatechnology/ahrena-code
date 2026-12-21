// oxlint-disable effecttsgo/node-builtin-import -- A real temp directory with symlinks, which the judgement reads synchronously.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  canAccessMemoryFile,
  canWriteMemoryFile,
  claudeProjectFolder,
  isAiMemoryReadTool,
  isMemoryEntryPath,
} from "./autoMemory.ts";

const PROJECTS = "/home/user/.claude/projects";

describe("isMemoryEntryPath", () => {
  it.each([
    `${PROJECTS}/acme-app/memory/MEMORY.md`,
    `${PROJECTS}/acme-app/memory/sub/feedback.md`,
    `${PROJECTS}/acme-app/memory/../memory/MEMORY.md`,
  ])("#532/AC-3 names %j as a memory file", (path) => {
    expect(isMemoryEntryPath(PROJECTS, path)).toBe(true);
  });

  it.each([
    `${PROJECTS}/acme-app/memory`,
    `${PROJECTS}/acme-app/session-1.jsonl`,
    `${PROJECTS}/acme-app/memory/../session-1.jsonl`,
    `${PROJECTS}/acme-app/memories/note.md`,
    `${PROJECTS}/memory/note.md`,
    `${PROJECTS}/../memory/note.md`,
    "/home/user/.claude/settings.json",
    "/home/user/memory/note.md",
  ])("#532/AC-5 does not name %j as a memory file", (path) => {
    expect(isMemoryEntryPath(PROJECTS, path)).toBe(false);
  });
});

describe("canAccessMemoryFile", () => {
  const base = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "auto-memory-")),
  );
  const projects = NodePath.join(base, "home", ".claude", "projects");
  const memory = NodePath.join(projects, "acme-app", "memory");
  const outside = NodePath.join(base, "outside");

  beforeAll(() => {
    NodeFS.mkdirSync(memory, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(projects, "other-app", "memory"), { recursive: true });
    NodeFS.mkdirSync(outside, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(memory, "MEMORY.md"), "- [Note](note.md)\n");
    NodeFS.writeFileSync(NodePath.join(projects, "acme-app", "session-1.jsonl"), "{}\n");
    NodeFS.writeFileSync(NodePath.join(outside, "notes.md"), "outside\n");
    NodeFS.symlinkSync(outside, NodePath.join(memory, "to-outside"));
    NodeFS.symlinkSync(
      NodePath.join(projects, "acme-app", "session-1.jsonl"),
      NodePath.join(memory, "to-transcript.md"),
    );
    NodeFS.symlinkSync(NodePath.join(base, "missing"), NodePath.join(memory, "dangling.md"));
    NodeFS.symlinkSync(
      NodePath.join(projects, "other-app", "memory"),
      NodePath.join(memory, "to-other-memory"),
    );
  });

  afterAll(() => {
    NodeFS.rmSync(base, { recursive: true, force: true });
  });

  it.each([
    ["an existing index", () => NodePath.join(memory, "MEMORY.md")],
    ["a file that does not exist yet", () => NodePath.join(memory, "feedback_new.md")],
    ["a file in a folder that does not exist yet", () => NodePath.join(memory, "new", "a.md")],
    [
      "a memory file of another project",
      () => NodePath.join(projects, "other-app", "memory", "n.md"),
    ],
    [
      "a link that leads to another memory folder",
      () => NodePath.join(memory, "to-other-memory", "n.md"),
    ],
  ])("#532/AC-3 #532/AC-4 accepts %s", (_name, path) => {
    expect(canAccessMemoryFile(projects, path())).toBe(true);
  });

  it.each([
    ["a transcript", () => NodePath.join(projects, "acme-app", "session-1.jsonl")],
    ["the memory folder itself", () => memory],
    ["a path that climbs out with ..", () => `${memory}/../session-1.jsonl`],
    ["a path that climbs out of a new folder", () => `${memory}/new/../../session-1.jsonl`],
    [
      "a path through a link that leaves the folder",
      () => NodePath.join(memory, "to-outside", "notes.md"),
    ],
    [
      "a new file through a link that leaves the folder",
      () => NodePath.join(memory, "to-outside", "new.md"),
    ],
    ["a link to a transcript", () => NodePath.join(memory, "to-transcript.md")],
    ["a dangling link", () => NodePath.join(memory, "dangling.md")],
    ["a file outside the projects folder", () => NodePath.join(outside, "notes.md")],
    ["a relative path", () => "memory/MEMORY.md"],
    ["a home path", () => "~/.claude/projects/acme-app/memory/MEMORY.md"],
    ["an empty path", () => ""],
    ["a path with a null byte", () => `${memory}/MEMORY.md\0.txt`],
  ])("#532/AC-5 refuses %s", (_name, path) => {
    expect(canAccessMemoryFile(projects, path())).toBe(false);
  });

  it("#532/AC-5 refuses everything when no projects folder is known or it does not exist", () => {
    expect(canAccessMemoryFile(undefined, NodePath.join(memory, "MEMORY.md"))).toBe(false);
    expect(
      canAccessMemoryFile(
        NodePath.join(base, "none"),
        NodePath.join(base, "none", "p", "memory", "a.md"),
      ),
    ).toBe(false);
  });

  it("#532/AC-5 refuses a projects folder that is a link into the memory folder's parent", () => {
    const alias = NodePath.join(base, "alias");
    NodeFS.symlinkSync(NodePath.join(projects, "acme-app"), alias);
    expect(canAccessMemoryFile(alias, NodePath.join(alias, "memory", "MEMORY.md"))).toBe(false);
  });
});

describe("claudeProjectFolder", () => {
  it.each([
    ["/Users/ana/work/acme-app", "-Users-ana-work-acme-app"],
    [
      "/Users/ana/.ahrena-code/scratch/2026-12-09-a_b",
      "-Users-ana--ahrena-code-scratch-2026-12-09-a-b",
    ],
    ["/tmp/a b/ç", "-tmp-a-b--"],
  ])("#532/AC-4 names the project folder of %j", (cwd, folder) => {
    expect(claudeProjectFolder(cwd)).toBe(folder);
  });

  it("#532/AC-4 keeps a path of 200 characters whole", () => {
    const cwd = `/${"a".repeat(199)}`;
    expect(claudeProjectFolder(cwd)).toBe(`-${"a".repeat(199)}`);
  });

  it("#532/AC-4 cuts a longer path to 200 characters and a base-36 hash of the whole path", () => {
    const cwd = `/${"a".repeat(260)}`;
    const folder = claudeProjectFolder(cwd);
    expect(folder.slice(0, 201)).toBe(`-${"a".repeat(199)}-`);
    // Claude Code's hash: the Java string hash of the path, as a base-36 absolute value.
    expect(folder.slice(201)).toBe("ldr47l");
    expect(claudeProjectFolder(`${cwd}b`)).not.toBe(folder);
  });
});

describe("canWriteMemoryFile", () => {
  const base = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "auto-memory-write-")),
  );
  const projects = NodePath.join(base, "home", ".claude", "projects");
  const memory = NodePath.join(projects, "acme-app", "memory");
  const other = NodePath.join(projects, "other-app", "memory");

  beforeAll(() => {
    NodeFS.mkdirSync(memory, { recursive: true });
    NodeFS.mkdirSync(other, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(memory, "MEMORY.md"), "- [Note](note.md)\n");
    NodeFS.writeFileSync(NodePath.join(other, "MEMORY.md"), "- [Other](other.md)\n");
    NodeFS.symlinkSync(other, NodePath.join(memory, "to-other-memory"));
    NodeFS.symlinkSync(NodePath.join(other, "MEMORY.md"), NodePath.join(memory, "other-index.md"));
    NodeFS.mkdirSync(NodePath.join(projects, "linked-app"), { recursive: true });
    NodeFS.symlinkSync(other, NodePath.join(projects, "linked-app", "memory"));
  });

  afterAll(() => {
    NodeFS.rmSync(base, { recursive: true, force: true });
  });

  it.each([
    ["an existing index", () => NodePath.join(memory, "MEMORY.md")],
    ["a file that does not exist yet", () => NodePath.join(memory, "feedback_new.md")],
    ["a file in a folder that does not exist yet", () => NodePath.join(memory, "new", "a.md")],
  ])("#532/AC-4 accepts %s of the session's own project", (_name, path) => {
    expect(canWriteMemoryFile(projects, "acme-app", path())).toBe(true);
  });

  it("#532/AC-4 accepts a write when the own memory folder does not exist yet", () => {
    const fresh = NodePath.join(projects, "fresh-app", "memory", "MEMORY.md");
    expect(canWriteMemoryFile(projects, "fresh-app", fresh)).toBe(true);
  });

  it.each([
    ["a memory file of another project", () => NodePath.join(other, "n.md")],
    ["an existing memory file of another project", () => NodePath.join(other, "MEMORY.md")],
    [
      "a link that leads to another project's memory folder",
      () => NodePath.join(memory, "to-other-memory", "n.md"),
    ],
    ["a link to another project's memory file", () => NodePath.join(memory, "other-index.md")],
    [
      "a memory folder of the own project that is a link to another's",
      () => NodePath.join(projects, "linked-app", "memory", "n.md"),
    ],
    ["a path that climbs into another project", () => `${memory}/../../other-app/memory/n.md`],
    [
      "a transcript of the own project",
      () => NodePath.join(projects, "acme-app", "session-1.jsonl"),
    ],
    ["the memory folder itself", () => memory],
    ["a relative path", () => "memory/MEMORY.md"],
    ["a path with a null byte", () => `${memory}/MEMORY.md\0.txt`],
  ])("#532/AC-5 refuses %s", (_name, path) => {
    expect(canWriteMemoryFile(projects, "acme-app", path())).toBe(false);
  });

  it("#532/AC-5 refuses a link named as the own project folder when it leads to another project", () => {
    expect(
      canWriteMemoryFile(
        projects,
        "linked-app",
        NodePath.join(projects, "linked-app", "memory", "n.md"),
      ),
    ).toBe(false);
  });

  it("#532/AC-5 refuses every write when the own project folder or the projects folder is unknown", () => {
    const path = NodePath.join(memory, "MEMORY.md");
    expect(canWriteMemoryFile(projects, undefined, path)).toBe(false);
    expect(canWriteMemoryFile(undefined, "acme-app", path)).toBe(false);
    expect(canWriteMemoryFile(projects, "", path)).toBe(false);
    expect(canWriteMemoryFile(projects, "..", path)).toBe(false);
    expect(canWriteMemoryFile(projects, "acme-app/..", path)).toBe(false);
    expect(canWriteMemoryFile(NodePath.join(base, "none"), "acme-app", path)).toBe(false);
  });

  it("#532/AC-4 still lets the read side open another project's memory", () => {
    expect(canAccessMemoryFile(projects, NodePath.join(other, "MEMORY.md"))).toBe(true);
    expect(canAccessMemoryFile(projects, NodePath.join(memory, "to-other-memory", "n.md"))).toBe(
      true,
    );
  });
});

describe("isAiMemoryReadTool", () => {
  it.each([
    "memory_query",
    "memory_read_page",
    "memory_recent",
    "memory_briefing",
    "memory_explore",
    "memory_status",
    "memory_handoff_list",
    "memory_message_list",
    "memory_read_session_observations",
  ])("#532/AC-3 accepts %s on the ai-memory server", (tool) => {
    expect(isAiMemoryReadTool(`mcp__ai-memory__${tool}`)).toBe(true);
    expect(isAiMemoryReadTool(`mcp__plugin_ai-memory_ai-memory__${tool}`)).toBe(true);
  });

  it.each([
    "memory_write_page",
    "memory_patch_page",
    "memory_write_pages_batch",
    "memory_delete_page",
    "memory_restore_page",
    "memory_feedback",
    "memory_consolidate",
    "memory_auto_improve",
    "memory_forget_sweep",
    "memory_handoff_begin",
    "memory_handoff_accept",
    "memory_handoff_cancel",
    "memory_message_send",
    "memory_message_pop",
    "memory_message_cancel",
    "memory_install_self_routing",
    "memory_resolve_write_target",
    "memory_lint",
    "memory_query_all",
    "",
  ])("#532/AC-5 refuses %j on the ai-memory server", (tool) => {
    expect(isAiMemoryReadTool(`mcp__ai-memory__${tool}`)).toBe(false);
  });

  it.each([
    "memory_query",
    "mcp__other__memory_query",
    "mcp__my-ai-memory__memory_query",
    "mcp__plugin_anything_ai-memory__memory_query",
    "mcp__plugin_ai-memory_other__memory_query",
    "mcp__plugin_ai-memory_ai-memory_extra__memory_query",
    "mcp__plugin_evil_ai-memory__memory_query",
    "mcp__x_ai-memory__memory_query",
    "mcp__AI-MEMORY__memory_query",
    "mcp__plugin_ai-memory_ai-memory__plugin_ai-memory_ai-memory__memory_query",
    "mcp__claude_ai_memory__memory_query",
    "mcp__ai-memory",
    "ai-memory__memory_query",
    "memory_query__mcp__ai-memory",
  ])("#532/AC-5 refuses the tool name %j", (name) => {
    expect(isAiMemoryReadTool(name)).toBe(false);
  });
});
