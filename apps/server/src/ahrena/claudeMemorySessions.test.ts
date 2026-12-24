// oxlint-disable effecttsgo/node-builtin-import -- Temporary source tree for the importer.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assert, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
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
  const resolutions: McpThreadInvocationScope[] = [];
  const instance: Instance = {
    instanceId: "runtime",
    callTool: (name, args) =>
      Effect.suspend(() => {
        calls.push(name);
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
        if (++state.resolutions === state.revokeAt) state.active = false;
        if (state.source === "unknown") return undefined;
        if (state.source === "error") return yield* Effect.fail("unavailable" as const);
        if (state.source === "absent")
          return { kind: "absent" as const, projectId: state.projectId };
        return { kind: "claude" as const, projectId: state.projectId, directory };
      }),
  });
  const write = (content: string, name = "MEMORY.md") =>
    Effect.promise(() => NodeFS.promises.writeFile(NodePath.join(directory, name), content));
  return { adapter, scope, state, instance, calls, write, directory, resolutions };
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
    assert.isUndefined(yield* forSession(scope));
    assert.equal(calls.length, 1);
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
        assert.isUndefined(yield* adapter.importedMemory.forSession(scope));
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

it.effect(
  "#697/AC-9 lets an authenticated Codex session read a Claude decision in the same project",
  () =>
    Effect.gen(function* () {
      const claude = yield* fixture("claude-a");
      const codex = yield* fixture();
      let stored: Readonly<Record<string, unknown>> | undefined;
      const shared: Instance = {
        instanceId: "shared",
        callTool: (name, args) =>
          Effect.sync(() => {
            if (name === "memory_write_page") stored = args;
            else {
              assert.equal(name, "memory_read_page");
              assert.equal(args.project, stored?.project);
              assert.equal(args.workspace, stored?.workspace);
              assert.equal(args.path, stored?.path);
            }
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    path: args.path,
                    page_id: "01960000-0000-7000-8000-000000000001",
                    body: stored?.body,
                    truncated: false,
                  }),
                },
              ],
            };
          }),
      };
      claude.state.instance = shared;
      codex.state.instance = shared;
      codex.state.source = "absent";
      yield* claude.write("Shared decision");
      yield* claude.adapter.prepare(claude.scope, "create-only");
      assert.match(String(stored?.path), /^imports\/claude\/[a-f0-9]{64}\.md$/);
      assert.include(String(stored?.body), '"sourceId":');
      assert.notInclude(String(stored?.body), "claude-a");
      yield* codex.adapter.prepare(codex.scope);
      const reader = yield* codex.adapter.importedMemory.forSession(codex.scope);
      assert.strictEqual(reader, shared);
      const page = yield* reader!.callTool("memory_read_page", {
        ...ownedMemoryScope(codex.state.projectId),
        path: stored?.path,
        include_related: false,
      });
      assert.include(JSON.stringify(page), "Shared decision");
    }),
);
