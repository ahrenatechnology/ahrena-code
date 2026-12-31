// oxlint-disable effecttsgo/node-builtin-import -- Temporary source tree for the importer.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assert, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import type { McpThreadInvocationScope } from "../mcp/McpInvocationContext.ts";
import type { Instance } from "./OwnedMemory.ts";
import { ownedMemoryScope } from "./ownedMemoryScope.ts";
import { makeClaudeMemorySessions } from "./claudeMemorySessions.ts";

const fixture = Effect.fnUntraced(function* (provider = "codex") {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(async () =>
      NodeFS.promises.realpath(await NodeFS.promises.mkdtemp(NodePath.resolve(".claude-session-"))),
    ),
    (dir) => Effect.promise(() => NodeFS.promises.rm(dir, { recursive: true, force: true })),
  );
  const projectId = ProjectId.make("project");
  const scope: McpThreadInvocationScope = {
    environmentId: EnvironmentId.make("env"),
    client: undefined,
    requestNamespace: "session",
    issuedAt: 1,
    capabilities: new Set(),
    thread: {
      threadId: ThreadId.make("thread"),
      providerSessionId: "session",
      providerInstanceId: ProviderInstanceId.make(provider),
      projectId,
    },
  };
  const calls: string[] = [];
  const paths: string[] = [];
  const resolutions: McpThreadInvocationScope[] = [];
  const instance: Instance = {
    instanceId: "runtime",
    sendHookBatch: () => Effect.fail("unavailable" as const),
    callTool: (name, args) =>
      Effect.suspend(() => {
        calls.push(name);
        paths.push(String(args.path));
        state.activeAtWrite = state.active;
        if (state.revokeOnWrite) state.active = false;
        if (state.fail && calls.length > 1) return Effect.fail("unavailable" as const);
        return Effect.succeed({
          content: [
            {
              type: "text",
              text: JSON.stringify({
                path: args.path,
                page_id: "01960000-0000-7000-8000-000000000001",
              }),
            },
          ],
        });
      }),
  };
  const state = {
    instance,
    projectId,
    active: true,
    directory,
    onResolve: Effect.void,
    source: "claude" as "claude" | "absent" | "unknown" | "error",
    resolutions: 0,
    revokeAt: 0,
    activeAtWrite: true,
    fail: false,
    revokeOnWrite: false,
    providerSessionId: "session",
  };
  const adapter = makeClaudeMemorySessions({
    memory: { getInstance: Effect.sync(() => Option.some(state.instance)) },
    registry: {
      isActive: (candidate) => Effect.sync(() => state.active && candidate.thread === scope.thread),
    },
    sessions: {
      read: () =>
        Effect.sync(() => ({
          ...scope.thread,
          environmentId: scope.environmentId,
          providerSessionId: state.providerSessionId,
          endpoint: "",
          authorizationHeader: "",
          browserToolsAvailable: false,
          mcpProject: { id: projectId, servers: new Set<string>() },
        })),
    },
    resolveSource: (threadId, invocation) =>
      Effect.gen(function* () {
        assert.strictEqual(threadId, scope.thread.threadId);
        resolutions.push(invocation);
        yield* state.onResolve;
        if (++state.resolutions === state.revokeAt) state.active = false;
        if (state.source === "unknown") return undefined;
        if (state.source === "error") return yield* Effect.fail("unavailable" as const);
        if (state.source === "absent")
          return { kind: "absent" as const, projectId: state.projectId };
        return { kind: "claude" as const, projectId: state.projectId, directory: state.directory };
      }),
  });
  const write = (content: string, name = "MEMORY.md") =>
    Effect.promise(() => NodeFS.promises.writeFile(NodePath.join(directory, name), content));
  return { adapter, scope, state, instance, calls, write, directory, resolutions, paths };
});

it.effect("#697/AC-9 binds only a completed import to the exact credential and runtime", () =>
  Effect.gen(function* () {
    const { adapter, scope, state, instance, write, calls } = yield* fixture();
    const { forSession } = adapter.importedMemory;
    assert.isUndefined(yield* forSession(scope));
    yield* adapter.prepare(scope, "create-only");
    assert.isUndefined(yield* forSession(scope));
    assert.equal(calls.length, 0);
    yield* write("Decision");
    yield* adapter.prepare(scope, "create-only");
    assert.strictEqual(yield* forSession({ ...scope }), instance);
    assert.isUndefined(yield* forSession({ ...scope, thread: { ...scope.thread } }));
    state.instance = { ...instance };
    assert.isUndefined(yield* forSession(scope));
    yield* adapter.prepare(scope, "create-only");
    assert.strictEqual(yield* forSession(scope), state.instance);
    assert.equal(calls.length, 2);
  }),
);

it.effect("#697/AC-9 rejects changed projects and replaced provider sessions", () =>
  Effect.gen(function* () {
    const { adapter, scope, state, write, calls } = yield* fixture();
    yield* write("Decision");
    state.projectId = ProjectId.make("other");
    yield* adapter.prepare(scope, "create-only");
    assert.equal(calls.length, 0);
    state.projectId = scope.thread.projectId!;
    yield* adapter.prepare(scope, "create-only");
    assert.isDefined(yield* adapter.importedMemory.forSession(scope));
    state.providerSessionId = "next";
    assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
  }),
);

it.effect("#697/AC-9 withholds partial imports and rechecks revocation between pages", () =>
  Effect.gen(function* () {
    for (const mode of ["missing", "failed", "revoked"]) {
      const { adapter, scope, state, write, calls } = yield* fixture();
      yield* write("[Linked](note.md)");
      if (mode !== "missing") yield* write("Linked", "note.md");
      state.fail = mode === "failed";
      state.revokeOnWrite = mode === "revoked";
      yield* adapter.prepare(scope, "create-only");
      assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
      assert.equal((yield* adapter.importedMemory.importedPaths(scope)).size, 0);
      if (mode === "revoked") assert.equal(calls.length, 1);
      if (mode === "missing") assert.equal(calls.length, 0);
    }
  }),
);

it.effect("#697/AC-9 withdraws an earlier grant when the next source is incomplete", () =>
  Effect.gen(function* () {
    const { adapter, scope, instance, write, calls } = yield* fixture();
    yield* write("Original");
    yield* adapter.prepare(scope, "create-only");
    assert.strictEqual(yield* adapter.importedMemory.forSession(scope), instance);
    yield* write("[Missing](missing.md)");
    yield* adapter.prepare(scope);
    assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
    assert.deepEqual(calls, ["memory_write_page"]);
  }),
);

it.effect(
  "#697/AC-9 grants native memory to authenticated Codex sessions only on explicit absence",
  () =>
    Effect.gen(function* () {
      for (const change of [
        "unknown",
        "error",
        "claude",
        "restart",
        "revoke",
        "mismatch",
      ] as const) {
        const { adapter, scope, state, instance, calls } = yield* fixture();
        state.source = "absent";
        assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
        yield* adapter.prepare(scope, "create-only");
        assert.strictEqual(yield* adapter.importedMemory.forSession(scope), instance);
        if (change === "restart") state.instance = { ...instance };
        else if (change === "revoke") state.active = false;
        else if (change === "mismatch") state.projectId = ProjectId.make("different");
        else state.source = change;
        assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
        yield* adapter.prepare(scope);
        assert.strictEqual(
          yield* adapter.importedMemory.forSession(scope),
          change === "restart" ? state.instance : undefined,
        );
        assert.deepEqual(calls, []);
      }
    }),
);

it.effect("#697/AC-9 refuses a grant revoked while resolving the source", () =>
  Effect.gen(function* () {
    const { adapter, scope, state, write } = yield* fixture();
    yield* write("Decision");
    yield* adapter.prepare(scope, "create-only");
    assert.isDefined(yield* adapter.importedMemory.forSession(scope));
    state.revokeAt = state.resolutions + 1;
    assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
    assert.isFalse(state.active);
  }),
);

it.effect("#697/AC-9 rechecks revocation during the last source lookup before writing", () =>
  Effect.gen(function* () {
    const { adapter, scope, state, write, calls } = yield* fixture();
    yield* write("Decision");
    // Resolve during prepare, before and after reading files, then before the tool call.
    state.revokeAt = 4;
    yield* adapter.prepare(scope, "create-only");
    assert.isFalse(state.active);
    assert.isTrue(state.activeAtWrite);
    assert.deepEqual(calls, []);
    assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
  }),
);

it.effect("#697/AC-9 never promotes a redirected Claude index to native-only access", () =>
  Effect.gen(function* () {
    const { adapter, scope, write, directory, calls } = yield* fixture();
    yield* write("Decision", "redirect.md");
    yield* Effect.promise(() =>
      NodeFS.promises.symlink("redirect.md", NodePath.join(directory, "MEMORY.md")),
    );
    yield* adapter.prepare(scope, "create-only");
    assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
    assert.deepEqual(calls, []);
  }),
);

it.effect("#697/AC-9 logs a sanitized resolver failure and keeps normal absence silent", () =>
  Effect.gen(function* () {
    const { adapter, scope, state, instance, calls } = yield* fixture();
    const messages: unknown[] = [];
    const logger = Logger.layer([Logger.make(({ message }) => messages.push(message))], {
      mergeWithExisting: false,
    });
    yield* Effect.gen(function* () {
      state.source = "absent";
      yield* adapter.prepare(scope);
      assert.strictEqual(yield* adapter.importedMemory.forSession(scope), instance);
      assert.deepEqual(messages, []);
      state.source = "error";
      assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
      assert.deepEqual(calls, []);
      expect(messages).toStrictEqual([
        [
          "Claude memory import failed",
          {
            operation: "resolveSource",
            owner: ownedMemoryScope(state.projectId).project,
            correlationId: expect.stringMatching(
              /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
            ),
          },
        ],
      ]);
    }).pipe(Effect.provide(logger));
  }),
);

it.effect(
  "#697/AC-9 passes the exact invocation to every source lookup across import and access",
  () =>
    Effect.gen(function* () {
      const { adapter, scope, instance, write, resolutions } = yield* fixture();
      yield* write("Decision");
      yield* adapter.prepare(scope, "create-only");
      assert.isAbove(resolutions.length, 1);
      for (const resolved of resolutions) assert.strictEqual(resolved, scope);
      resolutions.length = 0;
      const request = { ...scope };
      assert.strictEqual(yield* adapter.importedMemory.forSession(request), instance);
      assert.isNotEmpty(resolutions);
      for (const resolved of resolutions) assert.strictEqual(resolved, request);
    }),
);

it.effect("#697/AC-9 exposes only current MCP paths and never shares the binding set", () =>
  Effect.gen(function* () {
    const { adapter, scope, write, paths } = yield* fixture("claude-a");
    const lookup = adapter.importedMemory.importedPaths;
    assert.equal((yield* lookup(scope)).size, 0);
    yield* write("[Linked](note.md)");
    yield* write("Decision", "note.md");
    yield* adapter.prepare(scope, "create-only");
    const initial = yield* lookup(scope);
    assert.equal(initial.size, 2);
    assert.deepEqual([...initial], paths);
    for (const path of initial) assert.match(path, /^imports\/claude\/[a-f0-9]{64}\.md$/);
    if (initial instanceof Set) {
      initial.clear();
      initial.add("imports/claude/legacy.md");
    }
    assert.deepEqual([...(yield* lookup(scope))], paths);
    assert.equal((yield* lookup({ ...scope, thread: { ...scope.thread } })).size, 0);
    yield* write("Unlinked");
    yield* adapter.prepare(scope, "create-only");
    assert.deepEqual([...(yield* lookup(scope))], [paths[0]]);
  }),
);

it.effect("#697/AC-9 revalidates paths and keeps native-only sessions free of Claude grants", () =>
  Effect.gen(function* () {
    for (const change of [
      "absent",
      "unknown",
      "error",
      "restart",
      "revoke",
      "project",
      "directory",
    ] as const) {
      const { adapter, scope, state, write, instance } = yield* fixture("claude-a");
      const lookup = adapter.importedMemory.importedPaths;
      yield* write("Decision");
      yield* adapter.prepare(scope, "create-only");
      assert.equal((yield* lookup(scope)).size, 1);
      if (change === "restart") state.instance = { ...instance };
      else if (change === "revoke") state.revokeAt = state.resolutions + 1;
      else if (change === "project") state.projectId = ProjectId.make("other");
      else if (change === "directory") state.directory += "-other";
      else state.source = change;
      assert.equal((yield* lookup(scope)).size, 0);
      assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
      if (change === "absent") {
        yield* adapter.prepare(scope);
        assert.strictEqual(yield* adapter.importedMemory.forSession(scope), instance);
        assert.equal((yield* lookup(scope)).size, 0);
      }
    }
  }),
);

it.effect("#697/AC-9 discards a suspended path lookup superseded by prepare", () =>
  Effect.gen(function* () {
    const { adapter, scope, state, write } = yield* fixture("claude-a");
    yield* write("Decision");
    yield* adapter.prepare(scope, "create-only");
    const lookup = adapter.importedMemory.importedPaths;
    assert.equal((yield* lookup(scope)).size, 1);
    const entered = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    state.onResolve = Deferred.succeed(entered, undefined).pipe(
      Effect.andThen(Deferred.await(resume)),
    );
    const pending = yield* Effect.forkChild(lookup(scope));
    yield* Deferred.await(entered);
    state.onResolve = Effect.void;
    yield* adapter.prepare(scope, "create-only");
    yield* Deferred.succeed(resume, undefined);
    assert.equal((yield* Fiber.join(pending)).size, 0);
    assert.equal((yield* lookup(scope)).size, 1);
  }),
);

it.effect("#697/AC-9 rejects a preparation spanning a runtime replacement", () =>
  Effect.gen(function* () {
    const { adapter, scope, state } = yield* fixture();
    state.source = "absent";
    const entered = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    state.onResolve = Deferred.succeed(entered, undefined).pipe(
      Effect.andThen(Deferred.await(resume)),
    );
    const pending = yield* Effect.forkChild(adapter.prepare(scope));
    yield* Deferred.await(entered);
    state.onResolve = Effect.void;
    state.instance = { ...state.instance };
    yield* Deferred.succeed(resume, undefined);
    yield* Fiber.join(pending);
    assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
    yield* adapter.prepare(scope);
    assert.strictEqual(yield* adapter.importedMemory.forSession(scope), state.instance);
  }),
);
