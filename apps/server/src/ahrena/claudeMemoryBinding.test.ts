// oxlint-disable effecttsgo/node-builtin-import -- Temporary Claude Code homes for discovery.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { McpThreadInvocationScope } from "../mcp/McpInvocationContext.ts";
import type { Instance } from "./OwnedMemory.ts";
import { claudeProjectFolder, discoverClaudeMemory } from "./claudeMemoryBinding.ts";
import { makeClaudeMemorySessions } from "./claudeMemorySessions.ts";
import { originOf } from "./knowledgeImport.ts";
import {
  listClaudeMemory,
  claudeSessionSource,
  resolveClaudeMemory,
  resolveSource,
  type Context,
} from "./knowledgeSources.ts";
import { manageMemory } from "./ownedMemoryManagement.ts";

const fs = NodeFS.promises;
const projectId = ProjectId.make("project");
const pageId = "01960000-0000-7000-8000-000000000001";

const fixture = Effect.fnUntraced(function* () {
  const base = yield* Effect.acquireRelease(
    Effect.promise(async () => fs.realpath(await fs.mkdtemp(NodePath.resolve(".claude-bind-")))),
    (dir) => Effect.promise(() => fs.rm(dir, { recursive: true, force: true })),
  );
  const root = NodePath.join(base, "work", "app");
  const folder = claudeProjectFolder(root);
  const home = (name: string) => NodePath.join(base, name);
  const memory = (name: string) => NodePath.join(home(name), "projects", folder, "memory");
  const make = (name: string) =>
    Effect.promise(async () => {
      await fs.mkdir(memory(name), { recursive: true });
      await fs.writeFile(NodePath.join(memory(name), "MEMORY.md"), "Decision from " + name);
    });
  yield* Effect.promise(() => fs.mkdir(root, { recursive: true }));
  yield* make("account-a");
  yield* make("account-b");
  const ctx: Context = {
    root,
    projectId,
    bindings: "[]",
    claude: { homes: [home("account-a"), home("account-b")], roots: [root] },
  };
  const grants = new Map<string, "running" | "revoked">();
  const store = {
    progress: (scope: { readonly origin: string }) =>
      Effect.succeed(
        grants.has(scope.origin)
          ? {
              grantId: pageId,
              filters: { from: 0, to: 1, categories: ["decision" as const] },
              revision: 1,
              generation: 1,
              selection: "",
              status: grants.get(scope.origin)!,
              cursor: "",
              batch: 0,
              resumeAt: null,
            }
          : undefined,
      ),
  };
  const revoked: string[] = [];
  const revoke = (scope: { readonly origin: string }, grantId: string) =>
    Effect.sync(() => {
      revoked.push(grantId);
      grants.set(scope.origin, "revoked");
    }).pipe(Effect.andThen(() => store.progress(scope)));
  const deps = { store, environmentId: "env" };
  const confirm = Effect.fnUntraced(function* (name: string) {
    const source = yield* resolveSource(
      {
        ...ctx,
        claude: { ...ctx.claude!, choice: { account: home(name), directory: memory(name) } },
      },
      "claude",
    );
    assert.isDefined(source);
    grants.set(originOf(source!), "running");
    return originOf(source!);
  });
  return { base, root, ctx, home, memory, make, grants, deps, confirm, revoke, revoked };
});

function session(f: Effect.Success<ReturnType<typeof fixture>>) {
  const pages = new Map<string, string>();
  const writes: string[] = [];
  const ok = (value: unknown) =>
    Effect.succeed({ content: [{ type: "text", text: JSON.stringify(value) }] });
  const instance: Instance = {
    instanceId: "runtime",
    sendHookBatch: () => Effect.fail("unavailable" as const),
    callTool: (name, args) => {
      const path = String(args.path);
      if (name === "memory_write_page") {
        writes.push(String(args.body));
        pages.set(path, String(args.body));
        return ok({ path, page_id: pageId });
      }
      const body = pages.get(path);
      return body === undefined
        ? Effect.fail("page_not_found" as const)
        : ok({ path, page_id: pageId, body, truncated: false });
    },
  };
  const scope: McpThreadInvocationScope = {
    environmentId: EnvironmentId.make("env"),
    client: undefined,
    requestNamespace: "session",
    issuedAt: 1,
    capabilities: new Set(),
    thread: {
      threadId: ThreadId.make("thread"),
      providerSessionId: "session",
      providerInstanceId: ProviderInstanceId.make("codex"),
      projectId,
    },
  };
  const adapter = makeClaudeMemorySessions({
    memory: { getInstance: Effect.succeedSome(instance) },
    registry: { isActive: () => Effect.succeed(true) },
    sessions: {
      read: () =>
        Effect.succeed({
          ...scope.thread,
          environmentId: scope.environmentId,
          endpoint: "",
          authorizationHeader: "",
          browserToolsAvailable: false,
          mcpProject: { id: projectId, servers: new Set<string>() },
        }),
    },
    // The same resolver serverMemory.ts uses: only a confirmed binding is read.
    resolveSource: () =>
      claudeSessionSource(f.ctx, f.deps).pipe(
        Effect.map((source) => source ?? { kind: "absent" as const, projectId }),
        Effect.mapError(() => "unavailable" as const),
      ),
  });
  return { adapter, scope, writes, instance };
}

it.effect("#697/AC-1 resolves absent and imports nothing without a confirmed binding", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    assert.isUndefined(yield* resolveClaudeMemory(f.ctx, f.deps, { confirmedOnly: true }));
    const { adapter, scope, writes } = session(f);
    yield* adapter.prepare(scope);
    assert.deepEqual(writes, []);
    assert.equal((yield* adapter.importedMemory.importedPaths(scope)).size, 0);
  }),
);

it.effect("#697/AC-2 offers each account home's directory with its real path", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const found = yield* Effect.promise(() => discoverClaudeMemory(f.root, f.ctx.claude!));
    assert.deepEqual(found, [
      { account: f.home("account-a"), directory: f.memory("account-a") },
      { account: f.home("account-b"), directory: f.memory("account-b") },
    ]);
  }),
);

it.effect("#697/AC-2 offers nothing for an encoded name shared by two project roots", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const colliding = NodePath.join(f.base, "work-app");
    assert.equal(claudeProjectFolder(colliding), claudeProjectFolder(f.root));
    const found = yield* Effect.promise(() =>
      discoverClaudeMemory(f.root, { ...f.ctx.claude!, roots: [f.root, colliding] }),
    );
    assert.deepEqual(found, []);
  }),
);

it.effect("#697/AC-2 offers nothing whose real path leaves its account home", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const outside = NodePath.join(f.base, "outside");
    yield* Effect.promise(async () => {
      await fs.mkdir(outside);
      await fs.mkdir(NodePath.dirname(f.memory("account-c")), { recursive: true });
      await fs.symlink(outside, f.memory("account-c"));
    });
    const found = yield* Effect.promise(() =>
      discoverClaudeMemory(f.root, { homes: [f.home("account-c")], roots: [f.root] }),
    );
    assert.deepEqual(found, []);
  }),
);

it.effect("#697/AC-3 imports the confirmed directory once, leaving its bytes unchanged", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* f.confirm("account-a");
    const source = yield* resolveClaudeMemory(f.ctx, f.deps, { confirmedOnly: true });
    assert.equal(source?.directory, f.memory("account-a"));
    const file = NodePath.join(f.memory("account-a"), "MEMORY.md");
    const before = yield* Effect.promise(() => fs.readFile(file));
    const { adapter, scope, writes, instance } = session(f);
    yield* adapter.prepare(scope);
    yield* adapter.prepare(scope);
    assert.equal(writes.length, 1);
    assert.include(writes[0], "Decision from account-a");
    assert.strictEqual(yield* adapter.importedMemory.forSession(scope), instance);
    assert.deepEqual(yield* Effect.promise(() => fs.readFile(file)), before);
  }),
);

it.effect("#697/AC-4 updates the imported entry after the bound source changes", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* f.confirm("account-a");
    const { adapter, scope, writes } = session(f);
    yield* adapter.prepare(scope);
    yield* Effect.promise(() =>
      fs.writeFile(NodePath.join(f.memory("account-a"), "MEMORY.md"), "Edited decision"),
    );
    yield* adapter.prepare(scope);
    assert.equal(writes.length, 2);
    assert.include(writes[1], "Edited decision");
  }),
);

it.effect("#697/AC-5 needs a fresh confirmation for a replaced directory or another account", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* f.confirm("account-a");
    // Keep the old directory alive while the new one is made, so its inode cannot be reused.
    const old = f.memory("account-a") + ".old";
    yield* Effect.promise(() => fs.rename(f.memory("account-a"), old));
    yield* f.make("account-a");
    yield* Effect.promise(() => fs.rm(old, { recursive: true }));
    assert.isUndefined(yield* resolveClaudeMemory(f.ctx, f.deps, { confirmedOnly: true }));
    const { adapter, scope, writes } = session(f);
    yield* adapter.prepare(scope);
    assert.deepEqual(writes, []);
    yield* f.confirm("account-b");
    const source = yield* resolveClaudeMemory(f.ctx, f.deps, { confirmedOnly: true });
    assert.equal(source?.account, f.home("account-b"));
  }),
);

it.effect("#697/AC-6 keeps imported entries after a revoke and imports nothing new", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const origin = yield* f.confirm("account-a");
    const { adapter, scope, writes, instance } = session(f);
    yield* adapter.prepare(scope);
    const imported = yield* adapter.importedMemory.importedPaths(scope);
    assert.equal(imported.size, 1);
    f.grants.set(origin, "revoked");
    yield* Effect.promise(() =>
      fs.writeFile(NodePath.join(f.memory("account-a"), "MEMORY.md"), "After revoke"),
    );
    yield* adapter.prepare(scope);
    assert.equal(writes.length, 1);
    assert.include(writes[0], "Decision from account-a");
    assert.strictEqual(yield* adapter.importedMemory.forSession(scope), instance);
    assert.deepEqual(yield* adapter.importedMemory.importedPaths(scope), imported);
  }),
);

it.effect("#697/AC-7 ignores Claude sources in AHRENA_KNOWLEDGE_SOURCES", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const bindings = JSON.stringify([
      {
        projectId,
        root: f.root,
        source: "claude",
        account: f.home("account-a"),
        directory: f.memory("account-a"),
      },
    ]);
    const { claude: _claude, ...withoutHomes } = f.ctx;
    assert.isUndefined(yield* resolveSource({ ...withoutHomes, bindings }, "claude"));
  }),
);

it.effect("#1206/AC-1 lists every candidate with its real directory and marks the bound one", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const unbound = [
      { account: f.home("account-a"), directory: f.memory("account-a"), bound: false },
      { account: f.home("account-b"), directory: f.memory("account-b"), bound: false },
    ];
    assert.deepEqual(yield* listClaudeMemory(f.ctx, f.deps), unbound);
    yield* f.confirm("account-b");
    assert.deepEqual(yield* listClaudeMemory(f.ctx, f.deps), [
      unbound[0],
      { ...unbound[1]!, bound: true, grantId: pageId },
    ]);
  }),
);

it.effect("#1206/AC-2 lists no candidate that discovery excludes", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    const colliding = NodePath.join(f.base, "work-app");
    const shared = { ...f.ctx, claude: { ...f.ctx.claude!, roots: [f.root, colliding] } };
    assert.deepEqual(yield* listClaudeMemory(shared, f.deps), []);
    const outside = NodePath.join(f.base, "outside");
    yield* Effect.promise(async () => {
      await fs.mkdir(outside);
      await fs.mkdir(NodePath.dirname(f.memory("account-c")), { recursive: true });
      await fs.symlink(outside, f.memory("account-c"));
    });
    const escaping = { ...f.ctx, claude: { homes: [f.home("account-c")], roots: [f.root] } };
    assert.deepEqual(yield* listClaudeMemory(escaping, f.deps), []);
  }),
);

it.effect(
  "#1206/AC-3 after a revoke nothing new is imported and imported entries stay in use",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.confirm("account-a");
      const { adapter, scope, instance, writes } = session(f);
      yield* adapter.prepare(scope);
      assert.equal((yield* adapter.importedMemory.importedPaths(scope)).size, 1);
      const result = yield* manageMemory(
        {
          actor: "thread:thread",
          getInstance: Effect.succeedSome(instance),
          authorize: () => Effect.succeed(true),
          knowledge: (id) =>
            ({
              store: { ...f.deps.store, revoke: f.revoke },
              environmentId: "env",
              projectId: id,
              launch: () => Effect.die("an MCP revoke never launches"),
              resolve: resolveClaudeMemory(f.ctx, f.deps, { confirmedOnly: false }),
            }) as never,
        },
        {
          scope: { kind: "project", projectId },
          action: {
            kind: "knowledge",
            selection: {
              source: "claude",
              from: 0,
              to: 1,
              provider: "local",
              destination: "project",
              categories: ["decision"],
            },
            command: { kind: "revoke", grantId: pageId },
          },
        },
      );
      assert.equal(result.status, "knowledgeProgress");
      assert.deepEqual(f.revoked, [pageId]);
      assert.strictEqual(yield* adapter.importedMemory.forSession(scope), instance);
      assert.equal((yield* adapter.importedMemory.importedPaths(scope)).size, 1);
      yield* Effect.promise(() =>
        fs.writeFile(NodePath.join(f.memory("account-a"), "MEMORY.md"), "After revoke"),
      );
      yield* adapter.prepare(scope);
      assert.equal(writes.length, 1);
      assert.equal((yield* adapter.importedMemory.importedPaths(scope)).size, 1);
    }),
);
