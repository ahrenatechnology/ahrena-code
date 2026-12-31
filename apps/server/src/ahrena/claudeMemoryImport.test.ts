// oxlint-disable effecttsgo/node-builtin-import -- Exercise real links in a disposable project fixture.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeAssert from "node:assert/strict";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import * as Links from "./claudeMemoryLinks.ts";
import type { Instance } from "./OwnedMemory.ts";
import { importClaudeMemory, importClaudeMemoryIfReady } from "./claudeMemoryImport.ts";

const owner = { instanceId: "local", projectId: "parent" };

async function fixture(cleanup: (fn: () => Promise<void>) => void) {
  const project = await NodeFS.promises.realpath(
    await NodeFS.promises.mkdtemp(NodePath.resolve(".claude-memory-")),
  );
  cleanup(() => NodeFS.promises.rm(project, { recursive: true, force: true }));
  const root = NodePath.join(project, "memory");
  await NodeFS.promises.mkdir(root);
  return { root, project, index: NodePath.join(root, "MEMORY.md") };
}

it("#697/AC-9 imports standing decisions once and updates changed sources in place", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  const note = NodePath.join(root, "notes", "feedback.md");
  const body = "Use English.\n- [Style](notes/feedback.md)\n- [Again](./notes/feedback.md)";
  await NodeFS.promises.mkdir(NodePath.dirname(note));
  await NodeFS.promises.writeFile(index, body);
  await NodeFS.promises.writeFile(note, "Short answers. [Other](other.md)");
  await NodeFS.promises.writeFile(NodePath.join(root, "other.md"), "Unlisted");
  const first = await importClaudeMemory(owner, root);
  NodeAssert.deepEqual(
    [...first.entries.values()],
    [
      { sourcePath: index, rank: "context", content: body },
      { sourcePath: note, rank: "context", content: "Short answers. [Other](other.md)" },
    ],
  );
  NodeAssert.deepEqual(await importClaudeMemory(owner, root, first), first);
  await NodeFS.promises.writeFile(note, "Detailed answers.");
  const { entries: next } = await importClaudeMemory(owner, root, first);
  NodeAssert.equal(next.size, 2);
  NodeAssert.equal(next.get(note)?.content, "Detailed answers.");
  NodeAssert.ok(first.entries.get(note)?.content.includes("Short answers."));
  NodeAssert.equal(await NodeFS.promises.readFile(index, "utf8"), body);
  NodeAssert.equal(await NodeFS.promises.readFile(note, "utf8"), "Detailed answers.");
});

async function ranks(root: string, index: string, notes: Record<string, string>) {
  await NodeFS.promises.writeFile(
    index,
    Object.keys(notes)
      .map((name) => `- [${name}](${name})`)
      .join("\n"),
  );
  for (const [name, content] of Object.entries(notes)) {
    await NodeFS.promises.writeFile(NodePath.join(root, name), content);
  }
  const { entries } = await importClaudeMemory(owner, root);
  return Object.fromEntries(
    Object.keys(notes).map((name) => [name, entries.get(NodePath.join(root, name))?.rank]),
  );
}

it("#1202/AC-1 imports feedback and project entries as standing decisions", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  NodeAssert.deepEqual(
    await ranks(root, index, {
      "feedback.md": "---\nname: tone\nmetadata:\n  type: feedback\n---\nShort answers.",
      "project.md": "---\r\ntype: project\r\n---\r\nShip on Friday.",
      "quoted.md": "---\nmetadata:\n  type: 'project'\n---\nQuoted type.",
    }),
    {
      "feedback.md": "standing-decision",
      "project.md": "standing-decision",
      "quoted.md": "standing-decision",
    },
  );
});

it("#1202/AC-2 imports user, reference, untyped and unknown entries as context", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  NodeAssert.deepEqual(
    await ranks(root, index, {
      "user.md": "---\nmetadata:\n  type: user\n---\nA backend engineer.",
      "reference.md": "---\ntype: reference\n---\nThe dashboard URL.",
      "missing.md": "---\nname: plain\n---\nNo type.",
      "none.md": "No frontmatter. type: feedback",
      "unknown.md": "---\ntype: decision\n---\nUnknown type.",
      "broken.md": "---\ntype: [feedback\n---\nInvalid frontmatter.",
      "body.md": "Intro\n---\ntype: feedback\n---\nNot at the top.",
    }),
    {
      "user.md": "context",
      "reference.md": "context",
      "missing.md": "context",
      "none.md": "context",
      "unknown.md": "context",
      "broken.md": "context",
      "body.md": "context",
    },
  );
  NodeAssert.equal((await importClaudeMemory(owner, root)).entries.get(index)?.rank, "context");
});

it("#697/AC-9 refuses traversal, external links, transcripts and linked escapes", async (ctx) => {
  const { project, root, index } = await fixture(ctx.onTestFinished);
  const outside = NodePath.join(project, "outside.md");
  await NodeFS.promises.writeFile(outside, "private");
  await NodeFS.promises.symlink(outside, NodePath.join(root, "alias.md"));
  await NodeFS.promises.symlink(project, NodePath.join(root, "linked"), "dir");
  await NodeFS.promises.link(outside, NodePath.join(root, "hard.md"));
  await NodeFS.promises.writeFile(NodePath.join(root, "local.md"), "not linked directly");
  await NodeFS.promises.writeFile(NodePath.join(root, "session.jsonl"), "transcript");
  const links = [
    "../outside.md",
    "alias.md",
    "linked/outside.md",
    "hard.md",
    "session.jsonl",
    "https://example.org/local.md",
    "missing.md",
    "../memory/local.md",
    "%2e%2e/outside.md",
    NodePath.join(root, "local.md"),
    "file://" + outside,
  ];
  await NodeFS.promises.writeFile(index, links.map((target) => `- [Entry](${target})`).join("\n"));
  NodeAssert.deepEqual([...(await importClaudeMemory(owner, root)).entries.keys()], [index]);
});

it("#697/AC-9 skips a redirected index or memory directory", async (ctx) => {
  const { project, root, index } = await fixture(ctx.onTestFinished);
  await NodeFS.promises.writeFile(NodePath.join(project, "MEMORY.md"), "private");
  await NodeFS.promises.symlink(NodePath.join(project, "MEMORY.md"), index);
  NodeAssert.equal((await importClaudeMemory(owner, root)).entries.size, 0);
  const alias = NodePath.join(project, "redirect");
  await NodeFS.promises.symlink(project, alias, "dir");
  NodeAssert.equal((await importClaudeMemory(owner, alias)).entries.size, 0);
});

it("#697/AC-9 drops stale links only after refreshing their own index", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  const nested = NodePath.join(root, "nested");
  await NodeFS.promises.mkdir(nested);
  const other = { root: nested, index: NodePath.join(nested, "MEMORY.md") };
  await NodeFS.promises.writeFile(other.index, "Other project");
  await NodeFS.promises.writeFile(index, "[Old](old.md) [Nested](nested/MEMORY.md)");
  const old = NodePath.join(root, "old.md");
  await NodeFS.promises.writeFile(old, "Old");
  const child = { ...owner, projectId: "child" };
  const nestedImport = await importClaudeMemory(child, nested);
  const previous = await importClaudeMemory(owner, root, nestedImport);
  NodeAssert.deepEqual(previous.owner, owner);
  NodeAssert.deepEqual([...previous.entries.keys()], [index, old, other.index]);
  await NodeFS.promises.unlink(index);
  NodeAssert.deepEqual(await importClaudeMemory(owner, root, previous), previous);
  await NodeFS.promises.writeFile(index, "Current");
  const current = await importClaudeMemory(owner, root, previous);
  NodeAssert.ok(previous.entries.has(old));
  NodeAssert.deepEqual([...current.entries.keys()], [index]);
  NodeAssert.equal(nestedImport.entries.get(other.index)?.content, "Other project");
  NodeAssert.deepEqual(await importClaudeMemory(child, nested, nestedImport), nestedImport);
});

it("#697/AC-9 never inherits another owner's snapshot at the same path", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  await NodeFS.promises.writeFile(index, "Original");
  const first = await importClaudeMemory(owner, root);
  await NodeFS.promises.writeFile(index, "Changed");
  const secondOwner = { ...owner, projectId: "second" };
  const second = await importClaudeMemory(secondOwner, root, first);
  NodeAssert.equal(second.entries.get(index)?.content, "Changed");
  NodeAssert.equal(first.entries.get(index)?.content, "Original");
  await NodeFS.promises.unlink(index);
  for (const other of [secondOwner, { ...owner, instanceId: "remote" }]) {
    const result = await importClaudeMemory(other, root, first);
    NodeAssert.deepEqual(result.owner, other);
    NodeAssert.equal(result.entries.size, 0);
  }
  NodeAssert.deepEqual(await importClaudeMemory(secondOwner, root, second), second);
});

it("#697/AC-9 rejects oversized indexes and notes in bytes without truncation", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  const large = "é".repeat(128 * 1024) + "!";
  await NodeFS.promises.writeFile(index, large);
  NodeAssert.equal((await importClaudeMemory(owner, root)).entries.size, 0);
  await NodeFS.promises.writeFile(index, "[Large](large.md)");
  await NodeFS.promises.writeFile(NodePath.join(root, "large.md"), large);
  NodeAssert.equal((await importClaudeMemory(owner, root)).entries.size, 1);
});

it("#697/AC-9 counts the index against the one MiB total", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  await NodeFS.promises.writeFile(index, "[a](a.md)[b](b.md)[c](c.md)[d](d.md)");
  for (const name of "abcd") {
    await NodeFS.promises.writeFile(NodePath.join(root, name + ".md"), "x".repeat(256 * 1024));
  }
  NodeAssert.equal((await importClaudeMemory(owner, root)).entries.size, 4);
});

it("#697/AC-9 stops after 128 distinct note candidates even if missing", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  const links = Array.from({ length: 129 }, (_, i) => `[Note](${i}.md)`);
  await NodeFS.promises.writeFile(NodePath.join(root, "128.md"), "Late");
  await NodeFS.promises.writeFile(index, "[Late]\n\n[Late]: 128.md");
  const previous = await importClaudeMemory(owner, root);
  await NodeFS.promises.writeFile(index, links.join("\n"));
  const refresh = await importClaudeMemory(owner, root, previous);
  NodeAssert.deepEqual(refresh.entries, previous.entries);
  NodeAssert.equal(refresh.failures.length, 1);
  NodeAssert.equal((await importClaudeMemory(owner, root)).entries.size, 1);
});

it("#697/AC-9 rejects growth after stat and bounds the actual read", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  await NodeFS.promises.writeFile(index, "x");
  const file = await NodeFS.promises.open(index, "r");
  const stat = await file.stat();
  await NodeFS.promises.appendFile(index, "x".repeat(256 * 1024));
  vi.spyOn(file, "stat").mockResolvedValueOnce(stat);
  using _open = vi.spyOn(NodeFS.promises, "open").mockResolvedValueOnce(file);
  const read = vi.spyOn(file, "read");
  NodeAssert.equal((await importClaudeMemory(owner, root)).entries.size, 0);
  NodeAssert.equal(read.mock.calls.length, 1);
  NodeAssert.equal(read.mock.calls[0]?.at(2), 1);
});

it("#697/AC-9 reports unexpected I/O safely and continues with readable notes", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  await NodeFS.promises.writeFile(index, "[Bad](bad.md)[Missing](missing.md)[Good](good.md)");
  await NodeFS.promises.writeFile(NodePath.join(root, "good.md"), "Good");
  const original = NodeFS.promises.lstat;
  using _lstat = vi
    .spyOn(NodeFS.promises, "lstat")
    .mockImplementationOnce(original)
    .mockRejectedValueOnce(Object.assign(new Error("private detail"), { code: "EIO" }));
  const result = await importClaudeMemory(owner, root);
  NodeAssert.equal(result.failures.length, 1);
  NodeAssert.deepEqual(result.failures[0], {
    reason: "read_failed",
    correlationId: result.failures[0]?.correlationId,
  });
  NodeAssert.ok(result.failures[0]?.correlationId);
  NodeAssert.equal(result.entries.size, 2);
  await NodeFS.promises.writeFile(NodePath.join(root, "bad.md"), "Recovered");
  const resumed = await importClaudeMemory(owner, root, result);
  NodeAssert.deepEqual(resumed.failures, []);
  NodeAssert.equal(resumed.entries.size, 3);
  NodeAssert.deepEqual(await importClaudeMemory(owner, root, resumed), resumed);
});

it.effect("#697/AC-9 skips disk reads without a ready authorized instance", (ctx) =>
  Effect.gen(function* () {
    const { root, index } = yield* Effect.promise(() => fixture(ctx.onTestFinished));
    yield* Effect.promise(() => NodeFS.promises.writeFile(index, "Local"));
    using read = vi.spyOn(NodeFS.promises, "lstat");
    for (const current of [
      Option.none<Instance>(),
      Option.some({ ...instance, instanceId: "other" }),
    ]) {
      const result = yield* importClaudeMemoryIfReady(
        { getInstance: Effect.succeed(current) },
        owner,
        root,
      );
      NodeAssert.ok(Option.isNone(result));
    }
    NodeAssert.equal(read.mock.calls.length, 0);
  }),
);

const instance: Instance = {
  instanceId: owner.instanceId,
  sendHookBatch: () => Effect.fail("unavailable" as const),
  callTool: () => NodeAssert.fail("Import must be read-only"),
};

it.effect(
  "#697/AC-9 discards a read after readiness loss or same-ID replacement and resumes once",
  (ctx) =>
    Effect.gen(function* () {
      const { root, index } = yield* Effect.promise(() => fixture(ctx.onTestFinished));
      yield* Effect.promise(() => NodeFS.promises.writeFile(index, "Before"));
      const previous = yield* Effect.promise(() => importClaudeMemory(owner, root));
      yield* Effect.promise(() => NodeFS.promises.writeFile(index, "After"));
      using read = vi.spyOn(NodeFS.promises, "lstat");
      for (const after of [Option.none<Instance>(), Option.some({ ...instance })]) {
        const getInstance = Effect.sync(() =>
          read.mock.calls.length === 0 ? Option.some(instance) : after,
        );
        const result = yield* importClaudeMemoryIfReady({ getInstance }, owner, root, previous);
        NodeAssert.ok(Option.isNone(result));
        NodeAssert.equal(read.mock.calls.length, 1);
        NodeAssert.equal(previous.entries.get(index)?.content, "Before");
        read.mockClear();
      }
      const ready = { getInstance: Effect.succeedSome(instance) };
      const resumed = yield* importClaudeMemoryIfReady(ready, owner, root, previous);
      NodeAssert.ok(Option.isSome(resumed));
      NodeAssert.deepEqual(resumed.value.owner, owner);
      NodeAssert.equal(resumed.value.entries.size, 1);
      NodeAssert.equal(resumed.value.entries.get(index)?.content, "After");
    }),
);

it("#697/AC-9 keeps linked notes across reference rewrites and rejects failed refreshes atomically", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  const path = NodePath.join(root, "linked.md");
  await NodeFS.promises.writeFile(path, "Original");
  await NodeFS.promises.writeFile(index, "[Note](linked.md)");
  const original = await importClaudeMemory(owner, root);
  await NodeFS.promises.writeFile(index, "[Note]\n\n[Note]: linked.md");
  const refreshed = await importClaudeMemory(owner, root, original);
  NodeAssert.deepEqual(refreshed.entries.get(path), original.entries.get(path));
  await NodeFS.promises.writeFile(index, "[New](new.md)");
  using _parser = vi.spyOn(Links, "linkedNotes").mockImplementationOnce(() => {
    throw new RangeError("private parser detail");
  });
  const failed = await importClaudeMemory(owner, root, refreshed);
  NodeAssert.deepEqual(failed.entries, refreshed.entries);
  NodeAssert.deepEqual(
    failed.failures.map((failure) => failure.reason),
    ["read_failed"],
  );
  NodeAssert.ok(failed.failures[0]?.correlationId);
});

it("#697/AC-10 skips linked Markdown transcripts before reading their contents", async (ctx) => {
  const { root, index } = await fixture(ctx.onTestFinished);
  await NodeFS.promises.writeFile(index, "- [History](transcript.md)");
  await NodeFS.promises.writeFile(NodePath.join(root, "transcript.md"), "Decision: synthetic");
  const result = await importClaudeMemory(owner, root);
  NodeAssert.deepEqual([...result.entries.keys()], [index]);
});
