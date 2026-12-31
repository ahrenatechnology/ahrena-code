import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as FileSystem from "effect/FileSystem";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts";
import * as Sessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as TestClock from "effect/testing/TestClock";
import * as Memory from "./ahrena/OwnedMemory.ts";
import { ServerEnvironment } from "./environment/ServerEnvironment.ts";
import { dispatchMemory, ImportedMemory, lookupAutoMemory } from "./mcp/McpGateway.ts";
import * as Registry from "./mcp/McpSessionRegistry.ts";
import * as Projections from "./orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "./persistence/Sqlite.ts";
import { layer } from "./serverMemory.ts";

const registryLayer = Registry.layer.pipe(
  Layer.provide(
    Layer.succeed(HttpServer.HttpServer, {
      address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
      serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
    }),
  ),
  Layer.provide(
    Layer.succeed(ServerEnvironment, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("env")),
      getDescriptor: Effect.die("unused"),
    }),
  ),
);

const services = (calls: string[]) =>
  layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Sessions.layer,
        registryLayer,
        Projections.layer.pipe(Layer.provide(Sqlite.layerMemory)),
        Memory.layer.pipe(
          Layer.provide(
            Layer.succeed(Memory.Storage, {
              directory: "/fixture",
              load: Effect.succeed("shared" as const),
              save: () => Effect.void,
            }),
          ),
          Layer.provide(
            Layer.succeed(Memory.Runtime, {
              start: () => {
                const ready = Deferred.makeUnsafe<Memory.Instance, Memory.StartFailure>();
                const exited = Deferred.makeUnsafe<void>();
                Deferred.doneUnsafe(
                  ready,
                  Effect.succeed({
                    instanceId: "runtime",
                    sendHookBatch: () => Effect.fail("unavailable" as const),
                    callTool: (name, args) =>
                      args.max_chars !== undefined
                        ? Effect.fail("page_not_found" as const)
                        : Effect.sync(() => {
                            calls.push(name);
                            if (name === "memory_query") {
                              const hits = [{ path: "learnings/test.md", snippet: "fixture" }];
                              return {
                                content: [{ type: "text", text: JSON.stringify({ hits }) }],
                              };
                            }
                            return {
                              content: [
                                {
                                  type: "text",
                                  text: JSON.stringify({
                                    path: args.path,
                                    body: "fixture",
                                    page_id: "01960000-0000-7000-8000-000000000001",
                                  }),
                                },
                              ],
                            };
                          }),
                  }),
                );
                return {
                  ready,
                  exited,
                  requestStop: () => Deferred.doneUnsafe(exited, Effect.void),
                };
              },
            }),
          ),
        ),
      ),
    ),
    Layer.provide(NodeCrypto.layer),
  );

const fixture = Effect.fnUntraced(function* () {
  const projectId = ProjectId.make("project");
  const threadId = ThreadId.make("thread");
  const providerInstanceId = ProviderInstanceId.make("account");
  const now = DateTime.makeUnsafe(0);
  const thread: OrchestrationV2AppThread = {
    id: threadId,
    projectId,
    title: "test",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };

  const store = yield* Projections.ProjectionStoreV2;
  yield* store.apply({
    id: EventId.make("event:thread"),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: thread,
  });
  const registry = yield* Registry.McpSessionRegistry;
  const sessions = yield* Sessions.McpProviderSessions;
  const connect = Effect.fnUntraced(function* (account: ProviderInstanceId) {
    const { config } = yield* registry.issue({ threadId, providerInstanceId: account, projectId });
    yield* sessions.set({ ...config, mcpProject: { id: projectId, servers: new Set<string>() } });
    const scope = yield* registry.resolve(config.authorizationHeader.replace(/^Bearer /, ""));
    assert.isDefined(scope);
    const dispatch = dispatchMemory(scope, { operation: "read", path: "learnings/test.md" });
    const bind = registry.bindMemorySource(config.providerSessionId, { kind: "absent" });
    return { scope, dispatch, bind };
  });
  yield* TestClock.adjust(0);
  return {
    registry,
    connect,
    memory: yield* Memory.OwnedMemory,
    ...(yield* connect(providerInstanceId)),
  };
});

it.effect(
  "#696 shares the supervised instance across preparation and dispatch until revocation",
  () => {
    const calls: string[] = [];
    return Effect.gen(function* () {
      const { registry, memory, scope, dispatch, bind } = yield* fixture();
      const imported = yield* ImportedMemory;
      expect((yield* dispatch).status).toBe("skip");
      yield* bind;
      expect((yield* dispatch).status).toBe("context-only");
      expect(yield* imported.forSession(scope)).toBe(Option.getOrThrow(yield* memory.getInstance));
      yield* registry.revokeThread(scope.thread.threadId);
      expect((yield* dispatch).status).toBe("deny");
      expect(yield* imported.forSession(scope)).toBeUndefined();
      expect(calls).toEqual(["memory_read_page"]);
    }).pipe(Effect.provide(services(calls)));
  },
);

it.effect(
  "#696 replacing the account in the same thread invalidates the old binding and requires a matching projection",
  () => {
    const calls: string[] = [];
    return Effect.gen(function* () {
      const { connect, dispatch, bind } = yield* fixture();
      yield* bind;
      expect((yield* dispatch).status).toBe("context-only");
      const other = yield* connect(ProviderInstanceId.make("other"));
      yield* other.bind;
      expect((yield* dispatch).status).toBe("deny");
      expect((yield* other.dispatch).status).toBe("skip");
      expect(calls).toEqual(["memory_read_page"]);
    }).pipe(Effect.provide(services(calls)));
  },
);

it.effect("#696 skips conflicting sources and unavailable memory without dispatching tools", () => {
  const calls: string[] = [];
  return Effect.gen(function* () {
    const { scope, registry, memory, dispatch, bind } = yield* fixture();
    yield* bind;
    yield* memory.setEnabled(false);
    expect((yield* dispatch).status).toBe("skip");
    yield* memory.setEnabled(true, "shared");
    yield* TestClock.adjust(0);
    expect(Option.isSome(yield* memory.getInstance)).toBe(true);
    yield* registry.bindMemorySource(scope.thread.providerSessionId, undefined);
    expect((yield* dispatch).status).toBe("skip");
    expect(calls).toEqual([]);
  }).pipe(Effect.provide(services(calls)));
});

it.effect(
  "#698/AC-1 #430/AC-8 withholds Auto pages when the source is invalidated before delivery",
  () => {
    const calls: string[] = [];
    return Effect.gen(function* () {
      const { scope, registry, memory, bind } = yield* fixture();
      yield* bind;
      const instance = Option.getOrThrow(yield* memory.getInstance);
      const { threadId, providerSessionId } = scope.thread;
      const deliver = yield* lookupAutoMemory(threadId, providerSessionId, "fixture");
      assert.isDefined(deliver);
      expect(calls).toEqual(["memory_query", "memory_query", "memory_read_page"]);
      yield* registry.bindMemorySource(providerSessionId, undefined);
      expect(yield* registry.isActive(scope)).toBe(true);
      expect(Option.getOrThrow(yield* memory.getInstance)).toBe(instance);
      expect(yield* deliver).toBeUndefined();
    }).pipe(Effect.provide(services(calls)));
  },
);

it.effect("#430/AC-8 never imports legacy Claude notes on shared dispatch", () => {
  const calls: string[] = [];
  return Effect.gen(function* () {
    const { scope, registry, dispatch } = yield* fixture();
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ directory: ".", prefix: ".server-memory-" }),
    );
    yield* fs.writeFileString(directory + "/MEMORY.md", "Fixture decision");
    yield* registry.bindMemorySource(scope.thread.providerSessionId, { kind: "claude", directory });
    expect((yield* dispatch).status).toBe("context-only");
    expect((yield* dispatch).status).toBe("context-only");
    expect(calls).toEqual(["memory_read_page", "memory_read_page"]);
  }).pipe(Effect.provide(Layer.merge(services(calls), NodeFileSystem.layer)), Effect.scoped);
});

it.effect(
  "#786/AC-4 #786/AC-5 Auto rechecks approved imports at delivery and preserves ordinary pages",
  () =>
    Effect.gen(function* () {
      const { scope, bind } = yield* fixture();
      yield* bind;
      const imported = yield* ImportedMemory;
      const page = {
        path: "imports/knowledge/" + "a".repeat(64) + ".md",
        text: "Reviewed fixture",
      };
      let active = true;
      const layer = { ...imported, approved: () => Effect.sync(() => (active ? [page] : [])) };
      yield* Effect.gen(function* () {
        const deliver = yield* lookupAutoMemory(
          scope.thread.threadId,
          scope.thread.providerSessionId,
          "fixture",
        );
        assert.isDefined(deliver);
        expect(yield* deliver).toContainEqual(page);
        active = false;
        expect(yield* deliver).toEqual([{ path: "learnings/test.md", text: "fixture" }]);
      }).pipe(Effect.provideService(ImportedMemory, layer));
    }).pipe(Effect.provide(services([]))),
);
