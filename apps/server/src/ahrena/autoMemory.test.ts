// oxlint-disable effecttsgo/node-builtin-import -- A real temp directory with symlinks, which the judgement reads synchronously.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { canAccessMemoryFile, isAiMemoryReadTool, isMemoryEntryPath } from "./autoMemory.ts";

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
    "mcp__claude_ai_memory__memory_query",
    "mcp__ai-memory",
    "ai-memory__memory_query",
    "memory_query__mcp__ai-memory",
  ])("#532/AC-5 refuses the tool name %j", (name) => {
    expect(isAiMemoryReadTool(name)).toBe(false);
  });
});
