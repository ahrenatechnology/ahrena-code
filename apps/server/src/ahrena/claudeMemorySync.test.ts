// oxlint-disable effecttsgo/node-builtin-import -- Disposable source tree for the importer.
import * as NodeCrypto from "node:crypto";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import type { OwnedMemory } from "./OwnedMemory.ts";
import * as Option from "effect/Option";
import { ownedMemoryScope } from "./ownedMemoryScope.ts";
import { syncClaudeMemory } from "./claudeMemorySync.ts";

const id = "01960000-0000-7000-8000-000000000001";
const scope = {
  providerInstanceId: ProviderInstanceId.make("claude-account-a"),
  instanceId: "one",
  projectId: "local project",
};
type Args = Readonly<Record<string, unknown>>;
const sendHookBatch = () => Effect.fail("unavailable" as const);
function ok(value: unknown) {
  return Effect.succeed({ content: [{ type: "text", text: JSON.stringify(value) }] });
}
const legacyHeader = '{"source":"claude","path":"MEMORY.md","rank":"standing-decision"}\n\n';
const fixture = Effect.fnUntraced(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.promise(async () =>
      NodeFS.promises.realpath(await NodeFS.promises.mkdtemp(NodePath.resolve(".claude-sync-"))),
    ),
    (dir) => Effect.promise(() => NodeFS.promises.rm(dir, { recursive: true, force: true })),
  );
  const write = (body: string) =>
    Effect.promise(() => NodeFS.promises.writeFile(NodePath.join(root, "MEMORY.md"), body));
  yield* write("Private text");
  function expectedHeader(projectId: string) {
    const sourceId = NodeCrypto.hash(
      "sha256",
      JSON.stringify([projectId, scope.providerInstanceId, root]),
      "hex",
    );
    return (
      JSON.stringify({ source: "claude", sourceId, path: "MEMORY.md", rank: "context" }) + "\n\n"
    );
  }
  return { root, write, header: expectedHeader(scope.projectId), expectedHeader };
});

it.effect("#697/AC-9 reopens and conditionally edits existing pages in isolated scopes", () =>
  Effect.gen(function* () {
    const { root, write, header, expectedHeader } = yield* fixture();
    const writes: Args[] = [];
    const pages = new Map<string, unknown>();
    function callTool(name: string, args: Args) {
      assert.equal(args.workspace, "ahrena");
      assert.match(String(args.path), /^imports\/claude\/[a-f0-9]{64}\.md$/);
      const project = String(args.project);
      if (name === "memory_read_page") {
        assert.equal(args.include_related, false);
        return ok({
          path: args.path,
          page_id: id,
          body:
            pages.get(project) ??
            expectedHeader(
              project === ownedMemoryScope(scope.projectId).project ? scope.projectId : "separate",
            ) + "Original",
          truncated: false,
        });
      }
      assert.equal(name, "memory_write_page");
      writes.push(args);
      pages.set(project, args.body);
      return ok({ path: args.path, page_id: id, checkpoint: null });
    }
    const run = (owner: typeof scope) =>
      syncClaudeMemory(
        {
          getInstance: Effect.succeedSome({
            instanceId: owner.instanceId,
            callTool,
            sendHookBatch,
          }),
        },
        owner,
        root,
      );
    yield* run(scope);
    const reopened = { ...scope, instanceId: "two" };
    const unchanged = yield* run(reopened);
    assert.ok(Option.isSome(unchanged));
    assert.deepEqual([...unchanged.value.paths], [writes[0]?.path]);
    assert.equal(writes.length, 1);
    assert.equal(writes[0]?.expected_page_id, id);
    assert.ok(!("create_only" in writes[0]!));
    assert.equal(writes[0]?.project, ownedMemoryScope(scope.projectId).project);
    assert.equal(writes[0]?.body, header + "Private text");
    yield* write("Updated");
    yield* run(reopened);
    assert.equal(writes[1]?.path, writes[0]?.path);
    yield* run({ ...scope, projectId: "separate" });
    assert.equal(pages.size, 2);
    assert.notEqual(writes[2]?.project, writes[0]?.project);
  }),
);

it.effect("#1202/AC-3 updates the rank of the same page when the entry's type changes", () =>
  Effect.gen(function* () {
    const { root, write, expectedHeader } = yield* fixture();
    const writes: Args[] = [];
    let page: string | undefined;
    function callTool(name: string, args: Args) {
      if (name === "memory_read_page") {
        if (page === undefined) return Effect.fail("page_not_found" as const);
        return ok({ path: args.path, page_id: id, body: page, truncated: false });
      }
      writes.push(args);
      page = String(args.body);
      return ok({ path: args.path, page_id: id, checkpoint: null });
    }
    const run = () =>
      syncClaudeMemory(
        {
          getInstance: Effect.succeedSome({
            instanceId: scope.instanceId,
            callTool,
            sendHookBatch,
          }),
        },
        scope,
        root,
      );
    const decision = "---\ntype: feedback\n---\nUse English.";
    const context = "---\ntype: user\n---\nUse English.";
    const standing = expectedHeader(scope.projectId).replace('"context"', '"standing-decision"');
    yield* write(decision);
    const first = yield* run();
    assert.ok(Option.isSome(first) && first.value.ready);
    assert.equal(writes[0]?.body, standing + decision);
    assert.equal(writes[0]?.create_only, true);
    yield* write(context);
    const second = yield* run();
    assert.ok(Option.isSome(second) && second.value.ready);
    assert.equal(writes.length, 2);
    assert.equal(writes[1]?.path, writes[0]?.path);
    assert.equal(writes[1]?.expected_page_id, id);
    assert.ok(!("create_only" in writes[1]!));
    assert.equal(writes[1]?.body, expectedHeader(scope.projectId) + context);
    assert.deepEqual([...second.value.paths], [writes[0]?.path]);
  }),
);

it.effect(
  "#697/AC-9 creates only a confirmed missing page during refresh, never an unknown project",
  () =>
    Effect.gen(function* () {
      const { root, header } = yield* fixture();
      for (const failure of ["page_not_found", "unavailable", "precondition_failed"] as const) {
        const calls: string[] = [];
        const requests: Args[] = [];
        function callTool(name: string, args: Args) {
          calls.push(name);
          requests.push(args);
          if (name === "memory_read_page") return Effect.fail(failure);
          return ok({ path: args.path, page_id: id, checkpoint: null });
        }
        const result = yield* syncClaudeMemory(
          {
            getInstance: Effect.succeedSome({
              instanceId: scope.instanceId,
              callTool,
              sendHookBatch,
            }),
          },
          scope,
          root,
        );
        assert.ok(Option.isSome(result));
        assert.equal(result.value.ready, failure === "page_not_found");
        if (failure !== "page_not_found") {
          assert.deepEqual(calls, ["memory_read_page"]);
          continue;
        }
        assert.deepEqual(calls, ["memory_read_page", "memory_write_page"]);
        assert.deepEqual(requests[1], {
          ...ownedMemoryScope(scope.projectId),
          path: requests[0]?.path,
          body: header + "Private text",
          create_only: true,
        });
      }
    }),
);

it.effect(
  "#697/AC-9 reconciles only a confirmed version conflict and never overwrites the winner",
  () =>
    Effect.gen(function* () {
      const { root, header } = yield* fixture();
      for (const outcome of ["identical", "different", "missing", "unavailable"]) {
        const calls: string[] = [];
        function callTool(name: string, args: Args) {
          calls.push(name);
          if (name === "memory_write_page") {
            assert.equal(args.expected_page_id, id);
            assert.ok(!("create_only" in args));
            return Effect.fail(
              outcome === "unavailable"
                ? ("unavailable" as const)
                : ("precondition_failed" as const),
            );
          }
          if (calls.length > 1 && outcome === "missing")
            return Effect.fail("page_not_found" as const);
          const content =
            calls.length === 1 ? "Original" : outcome === "identical" ? "Private text" : "Winner";
          return ok({ path: args.path, page_id: id, body: header + content, truncated: false });
        }
        const result = yield* syncClaudeMemory(
          {
            getInstance: Effect.succeedSome({
              instanceId: scope.instanceId,
              callTool,
              sendHookBatch,
            }),
          },
          scope,
          root,
        );
        assert.ok(Option.isSome(result));
        assert.equal(result.value.ready, outcome === "identical");
        assert.deepEqual(
          calls,
          outcome === "unavailable"
            ? ["memory_read_page", "memory_write_page"]
            : ["memory_read_page", "memory_write_page", "memory_read_page"],
        );
      }
    }),
);

it.effect("#697/AC-9 never treats a failed, foreign or partial read as absence", () =>
  Effect.gen(function* () {
    const { root, header } = yield* fixture();
    for (const mode of ["failed", "legacy", "foreign", "truncated", "invalid", "null version"]) {
      const calls: string[] = [];
      function callTool(name: string, args: Args) {
        calls.push(name);
        if (mode === "failed") return Effect.fail("unavailable" as const);

        if (mode === "invalid") return ok({});
        return ok({
          path: args.path,
          page_id: mode === "null version" ? null : id,
          body:
            mode === "legacy"
              ? legacyHeader + "Old"
              : mode === "foreign"
                ? "private detail"
                : header + "Older",
          truncated: mode === "truncated",
        });
      }
      const result = yield* syncClaudeMemory(
        { getInstance: Effect.succeedSome({ ...scope, callTool, sendHookBatch }) },
        scope,
        root,
      );
      assert.deepEqual(calls, ["memory_read_page"]);
      assert.ok(Option.isSome(result));
      assert.equal(result.value.failures.length, 1);
      assert.notInclude(JSON.stringify(result.value), root);
      assert.notInclude(JSON.stringify(result.value), "private");
    }
  }),
);

it.effect("#697/AC-9 stops before writing after same-ID replacement or revocation", () =>
  Effect.gen(function* () {
    const { root, header } = yield* fixture();
    for (const replaced of [true, false]) {
      const calls: string[] = [];
      const client = {
        ...scope,
        sendHookBatch: () => Effect.fail("unavailable" as const),
        callTool: (name: string, args: Args) => {
          calls.push(name);
          return ok({ path: args.path, page_id: id, body: header + "Original", truncated: false });
        },
      };
      const getInstance = Effect.sync(() =>
        calls.length === 0
          ? Option.some(client)
          : replaced
            ? Option.some({ ...client })
            : Option.none(),
      );
      const result = yield* syncClaudeMemory({ getInstance }, scope, root);
      assert.ok(Option.isNone(result));
      assert.deepEqual(calls, ["memory_read_page"]);
    }
  }),
);

it.effect(
  "#697/AC-9 logs only the operation, opaque project and correlation for unavailable reads",
  () =>
    Effect.gen(function* () {
      const { root, write } = yield* fixture();
      const messages: unknown[] = [];
      const logs = Logger.layer([Logger.make(({ message }) => messages.push(message))], {
        mergeWithExisting: false,
      });
      const calls: string[] = [];
      const service: Pick<OwnedMemory["Service"], "getInstance"> = {
        getInstance: Effect.succeedSome({
          instanceId: scope.instanceId,
          sendHookBatch: () => Effect.fail("unavailable" as const),
          callTool: (name) => {
            calls.push(name);
            return Effect.fail("unavailable" as const);
          },
        }),
      };
      for (const operation of ["read", "source"]) {
        if (operation === "source") yield* write("x".repeat(64_000));
        const result = yield* syncClaudeMemory(service, scope, root).pipe(Effect.provide(logs));
        assert.ok(Option.isSome(result));
        const correlationId = result.value.failures[0]?.correlationId;
        assert.ok(correlationId);
        assert.deepEqual(messages.pop(), [
          "Claude memory import failed",
          { operation, owner: ownedMemoryScope(scope.projectId).project, correlationId },
        ]);
      }
      assert.deepEqual(calls, ["memory_read_page"]);
    }),
);

it.effect(
  "#697/AC-9 provisions only by explicit create_only and reconciles without retrying a write",
  () =>
    Effect.gen(function* () {
      const { root, header } = yield* fixture();
      for (const outcome of ["created", "identical", "different", "unreadable"]) {
        const calls: string[] = [];
        const requests: Args[] = [];
        function callTool(name: string, args: Args) {
          calls.push(name);
          requests.push(args);
          if (name === "memory_write_page") {
            if (outcome === "created")
              return ok({ path: args.path, page_id: id, checkpoint: null });
            return Effect.fail("precondition_failed" as const);
          }
          if (outcome === "unreadable") return Effect.fail("unavailable" as const);
          return ok({
            path: args.path,
            page_id: id,
            truncated: false,
            body: outcome === "identical" ? requests[0]?.body : header + "Winner",
          });
        }
        const result = yield* syncClaudeMemory(
          {
            getInstance: Effect.succeedSome({
              instanceId: scope.instanceId,
              callTool,
              sendHookBatch,
            }),
          },
          scope,
          root,
          "create-only",
        );
        assert.deepEqual(
          calls,
          outcome === "created" ? ["memory_write_page"] : ["memory_write_page", "memory_read_page"],
        );
        const first = requests[0]!;
        assert.equal(first.create_only, true);
        assert.ok(!("expected_page_id" in first));
        assert.equal(first.body, header + "Private text");
        for (const request of requests) {
          assert.equal(request.workspace, "ahrena");
          assert.equal(request.project, ownedMemoryScope(scope.projectId).project);
          assert.equal(request.path, first.path);
        }
        assert.ok(Option.isSome(result));
        assert.equal(
          result.value.failures.length,
          outcome === "created" || outcome === "identical" ? 0 : 1,
        );
      }
    }),
);

it.effect(
  "#697/AC-9 separates concurrent account imports, including matching note names, without moving project scope",
  () =>
    Effect.gen(function* () {
      const a = yield* fixture();
      const b = yield* fixture();
      const accountB = {
        ...scope,
        providerInstanceId: ProviderInstanceId.make("claude-account-b"),
      };
      for (const [source, content] of [
        [a, "First"],
        [b, "Second"],
      ] as const) {
        yield* source.write("[Note](note.md)");
        yield* Effect.promise(() =>
          NodeFS.promises.writeFile(NodePath.join(source.root, "note.md"), content),
        );
      }
      const pages = new Map<string, string>();
      const writes: Args[] = [];
      const legacy = "imports/claude/" + NodeCrypto.hash("sha256", "note.md", "hex") + ".md";
      function callTool(name: string, args: Args) {
        const path = String(args.path);
        assert.notEqual(path, legacy);
        assert.equal(args.project, ownedMemoryScope(scope.projectId).project);
        if (name === "memory_read_page") {
          const body = pages.get(path);
          return body === undefined
            ? Effect.fail("page_not_found" as const)
            : ok({ path, page_id: id, body, truncated: false });
        }
        writes.push(args);
        pages.set(path, String(args.body));
        return ok({ path, page_id: id });
      }
      const run = (owner: typeof scope, root: string) =>
        syncClaudeMemory(
          {
            getInstance: Effect.succeedSome({
              instanceId: owner.instanceId,
              callTool,
              sendHookBatch,
            }),
          },
          owner,
          root,
        );
      yield* Effect.all([run(scope, a.root), run(accountB, b.root)], { concurrency: 2 });
      assert.equal(pages.size, 4);
      const first = [...pages].find(([, body]) => body.endsWith("First"))!;
      const second = [...pages].find(([, body]) => body.endsWith("Second"))!;
      yield* Effect.promise(() =>
        NodeFS.promises.writeFile(NodePath.join(a.root, "note.md"), "Updated"),
      );
      yield* run({ ...scope, instanceId: "restarted" }, a.root + "/.");
      assert.equal(writes.length, 5);
      assert.equal(writes.at(-1)?.path, first[0]);
      assert.equal(writes.at(-1)?.expected_page_id, id);
      assert.equal(pages.get(second[0]), second[1]);
      yield* run(accountB, a.root);
      yield* run(scope, b.root);
      assert.equal(pages.size, 8);
      for (const request of writes) {
        const serialized = JSON.stringify(request);
        for (const raw of [
          a.root,
          b.root,
          scope.providerInstanceId,
          accountB.providerInstanceId,
          scope.projectId,
        ])
          assert.notInclude(serialized, raw);
      }
      pages.set(first[0], second[1]);
      const blocked = yield* run(scope, a.root);
      assert.ok(Option.isSome(blocked) && !blocked.value.ready);
      assert.equal(blocked.value.paths.size, 0);
      assert.equal(pages.get(first[0]), second[1]);
    }),
);
