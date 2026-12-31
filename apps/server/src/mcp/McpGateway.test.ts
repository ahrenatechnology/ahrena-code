// oxlint-disable effecttsgo/node-builtin-import -- the upstream MCP server is a plain node:http server the gateway reaches over a real socket
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  type KnowledgeAction,
  type ResolvedMcpServer,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Deferred from "effect/Deferred";
import * as TestClock from "effect/testing/TestClock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpRouter } from "effect/http";

import * as Memory from "../ahrena/OwnedMemory.ts";
import { memoryLayerScope, ownedMemoryScope, learningPath } from "../ahrena/ownedMemoryScope.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as McpSignInNotices from "./McpSignInNotices.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import * as McpGateway from "./McpGateway.ts";
import * as McpGatewayHttp from "./McpGatewayHttp.ts";
import type { McpThreadInvocationScope } from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import { agentTools } from "./resolveAgentTools.ts";

// Live clock throughout: the sign-in's expiry and the handler's refresh check must agree.

interface UpstreamHit {
  readonly path: string;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: string;
}

/**
 * An OAuth-protected MCP server: JSON for most methods, SSE for tools/call. A call to the tool
 * `slow` sends one event and holds the stream until released or the caller goes away.
 */
const mockUpstream = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{
        readonly base: string;
        readonly hits: Array<UpstreamHit>;
        /** Access tokens /mcp refuses as if the upstream revoked them. */
        readonly refused: Set<string>;
        /** Resolves when a held stream's caller disconnects. */
        readonly heldClosed: Promise<void>;
        /** Resolves when a stalled call reached the upstream. */
        readonly stallArrived: Promise<void>;
        readonly releaseHeld: () => void;
        readonly close: () => void;
      }>((resolve) => {
        const hits: Array<UpstreamHit> = [];
        const refused = new Set<string>();
        let held: NodeHttp.ServerResponse | undefined;
        let markClosed: () => void = () => undefined;
        const heldClosed = new Promise<void>((done) => (markClosed = done));
        let markStalled: () => void = () => undefined;
        const stallArrived = new Promise<void>((done) => (markStalled = done));
        const server = NodeHttp.createServer((request, response) => {
          let body = "";
          request.on("data", (chunk) => (body += chunk));
          request.on("end", () => {
            const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
            const json = (status: number, value: unknown, headers = {}) => {
              response.writeHead(status, { "content-type": "application/json", ...headers });
              response.end(JSON.stringify(value));
            };
            const path = (request.url ?? "").split("?")[0] ?? "";
            if (path.startsWith("/.well-known/oauth-protected-resource")) {
              const resource = path.slice("/.well-known/oauth-protected-resource".length) || "/mcp";
              return json(200, { resource: `${base}${resource}`, authorization_servers: [base] });
            }
            if (path === "/.well-known/oauth-authorization-server") {
              return json(200, {
                issuer: base,
                authorization_endpoint: `${base}/authorize`,
                token_endpoint: `${base}/token`,
                registration_endpoint: `${base}/register`,
              });
            }
            if (path === "/register") return json(201, { client_id: "registered" });
            if (path === "/token") {
              const form = new URLSearchParams(body);
              return form.get("grant_type") === "refresh_token"
                ? json(200, { access_token: "second", expires_in: 3600 })
                : json(200, { access_token: "first", expires_in: 3600, refresh_token: "r" });
            }
            hits.push({ path, headers: request.headers, body });
            if (path === "/moved") {
              response.writeHead(302, { location: `${base}/elsewhere` });
              return response.end();
            }
            if (path !== "/mcp") return json(404, {});
            const token = (request.headers.authorization ?? "").replace(/^Bearer /, "");
            if (refused.has(token)) {
              return json(
                401,
                { error: "invalid_token" },
                {
                  "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
                },
              );
            }
            const message = JSON.parse(body) as {
              id?: number;
              method: string;
              params?: { name?: string; protocolVersion?: string };
            };
            if (message.id === undefined) {
              response.writeHead(202);
              return response.end();
            }
            const event = (value: unknown) => `event: message\ndata: ${JSON.stringify(value)}\n\n`;
            if (message.method === "tools/call" && message.params?.name === "stall") {
              // Answers nothing until the caller goes away.
              held = response;
              markStalled();
              response.on("close", () => markClosed());
              return;
            }
            if (message.method === "tools/call") {
              response.writeHead(200, { "content-type": "text/event-stream" });
              response.write(
                event({
                  jsonrpc: "2.0",
                  method: "notifications/progress",
                  params: { progress: 1 },
                }),
              );
              if (message.params?.name === "slow") {
                held = response;
                response.on("close", () => markClosed());
                return;
              }
              response.end(
                event({
                  jsonrpc: "2.0",
                  id: message.id,
                  result: { content: [{ type: "text", text: "done" }] },
                }),
              );
              return;
            }
            if (message.method === "tools/list") {
              return json(200, {
                jsonrpc: "2.0",
                id: message.id,
                result: {
                  tools: [
                    {
                      name: "echo",
                      description: "Echo the given text back.",
                      inputSchema: { type: "object", properties: { text: { type: "string" } } },
                    },
                  ],
                },
              });
            }
            return json(
              200,
              {
                jsonrpc: "2.0",
                id: message.id,
                result: {
                  protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
                  capabilities: { tools: {} },
                  serverInfo: { name: "mock-logs", version: "1.0.0" },
                },
              },
              { "mcp-session-id": "upstream-session", "set-cookie": "upstream=1" },
            );
          });
        });
        server.listen(0, "127.0.0.1", () =>
          resolve({
            base: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
            hits,
            refused,
            heldClosed,
            stallArrived,
            releaseHeld: () => held?.end(),
            close: () => {
              held?.destroy();
              server.close();
            },
          }),
        );
      }),
  ),
  (server) => Effect.sync(server.close),
);

const threadA = ThreadId.make("thread-a");
const threadB = ThreadId.make("thread-b");
const claude = ProviderInstanceId.make("claudeAgent");

const scopeOf = (threadId: ThreadId, providerSessionId: string): McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("environment:gateway-test"),
  requestNamespace: providerSessionId,
  thread: { threadId, providerSessionId, providerInstanceId: claude },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 0,
});

/** Session bearers as the registry would resolve them. */
const sessions = new Map<string, McpThreadInvocationScope>([
  ["session-a", scopeOf(threadA, "credential-a")],
  ["session-b", scopeOf(threadB, "credential-b")],
  // Still resolves, but thread A has since been given credential-a.
  ["session-a-old", scopeOf(threadA, "credential-a-old")],
]);

const registry = Layer.succeed(
  McpSessionRegistry.McpSessionRegistry,
  McpSessionRegistry.McpSessionRegistry.of({
    issue: () => Effect.die("unused"),
    resolve: (token) => Effect.succeed(sessions.get(token)),
    touch: () => Effect.void,
    revokeProviderSession: () => Effect.void,
    bindMemorySource: () => Effect.void,
    resolveMemorySource: () => Effect.undefined,
    isActive: () => Effect.succeed(false),
    revokeThread: () => Effect.void,
    revokeAll: Effect.void,
  }),
);

const makeShared = () => {
  const layerDatabase = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));
  const layerStores = Layer.mergeAll(
    layerDatabase,
    EventStore.layer.pipe(Layer.provide(layerDatabase)),
    ProjectionStore.layer.pipe(Layer.provide(layerDatabase), Layer.provide(NodeCrypto.layer)),
  );
  const layerEventSink = EventSink.layer.pipe(Layer.provideMerge(layerStores));
  return Layer.mergeAll(
    McpGateway.layer.pipe(
      Layer.provideMerge(McpClientOAuth.layer),
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-gateway-test-" })),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
    ),
    layerEventSink,
    IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
  );
};

const seedThreads = Effect.gen(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const projectId = ProjectId.make("project:gateway-test");
  const modelSelection = { instanceId: claude, model: "claude-test" };
  const threadCreated = (threadId: ThreadId) => ({
    id: EventId.make(`event:create:${threadId}`),
    type: "thread.created" as const,
    threadId,
    occurredAt: now,
    payload: {
      id: threadId,
      projectId,
      title: threadId,
      providerInstanceId: claude,
      modelSelection,
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      branch: null,
      worktreePath: null,
      createdBy: "user" as const,
      creationSource: "web" as const,
      activeProviderThreadId: null,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  yield* sink.write({
    commandId: CommandId.make("command:seed:gateway-threads"),
    events: [
      threadCreated(threadA),
      threadCreated(threadB),
      {
        id: EventId.make("event:run:thread-a"),
        type: "run.updated",
        threadId: threadA,
        runId: RunId.make("run-a"),
        providerInstanceId: claude,
        driver: ProviderDriverKind.make("claudeAgent"),
        occurredAt: now,
        payload: {
          id: RunId.make("run-a"),
          threadId: threadA,
          ordinal: 1,
          providerInstanceId: claude,
          modelSelection,
          providerThreadId: ProviderThreadId.make("provider-thread-a"),
          userMessageId: MessageId.make("message:thread-a"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "running",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ],
  });
});

/** The relay as settings currently configure it: these servers, and the Labs switch. */
const handlerFor = (
  services: Context.Context<
    | McpGateway.McpGateway
    | McpClientOAuth.McpClientOAuth
    | ProjectionStore.ProjectionStoreV2
    | EventSink.EventSinkV2
    | IdAllocator.IdAllocatorV2
  >,
  options: { readonly enabled: boolean; readonly servers: ReadonlyArray<ResolvedMcpServer> },
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const layerServices = Layer.succeedContext(services);
      return HttpRouter.toWebHandler(
        McpGatewayHttp.layer.pipe(
          Layer.provide(layerServices),
          Layer.provide(registry),
          Layer.provide(McpSignInNotices.layer.pipe(Layer.provide(layerServices))),
          Layer.provide(
            ServerSettings.ServerSettingsService.layerTest({
              mcpGatewayEnabled: options.enabled,
              mcpServers: Object.fromEntries(
                options.servers.map((server) => [
                  server.name,
                  { enabled: true, transport: server.transport },
                ]),
              ),
            }),
          ),
        ),
        { disableLogger: true },
      );
    }),
    ({ dispose }) => Effect.promise(dispose),
  );

const rpc = (method: string, id = 1, params: object = {}) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });

const signIn = Effect.fn("signIn")(function* (server: ResolvedMcpServer) {
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const approved = new URL((yield* oauth.start(server)).authorizationUrl);
  const callback = new URL(approved.searchParams.get("redirect_uri")!);
  callback.searchParams.set("code", "c");
  callback.searchParams.set("state", approved.searchParams.get("state")!);
  yield* oauth.complete(server, callback.toString());
});

const setup = Effect.gen(function* () {
  const upstream = yield* mockUpstream;
  const services = yield* Layer.build(makeShared());
  yield* seedThreads.pipe(Effect.provide(services));
  const logs: ResolvedMcpServer = {
    name: "logs",
    transport: {
      type: "http",
      url: `${upstream.base}/mcp`,
      headers: [{ name: "X-Team", value: "core", sensitive: false }],
      oauth: { clientId: "registered", clientSecret: { value: "client-secret", sensitive: true } },
    },
  };
  const unsigned: ResolvedMcpServer = {
    name: "docs",
    transport: { type: "http", url: `${upstream.base}/mcp`, headers: [] },
  };
  const local: ResolvedMcpServer = {
    name: "files",
    transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
  };
  yield* signIn(logs).pipe(Effect.provide(services));
  const gateway = Context.get(services, McpGateway.McpGateway);
  const servers = [unsigned, local, logs];
  const route = (enabled = true) =>
    gateway.route({
      enabled,
      providerInstanceId: claude,
      threadId: threadA,
      credentialId: "credential-a",
      endpoint: "http://127.0.0.1:3773/mcp",
      authorizationHeader: "Bearer session-a",
      tools: agentTools(servers, []),
    });
  return { upstream, services, gateway, route, logs, servers };
});

const call = (
  handler: (request: Request) => Promise<Response>,
  path: string,
  init: {
    readonly bearer?: string;
    readonly body?: string | ReadableStream<Uint8Array>;
    readonly headers?: object;
    readonly signal?: AbortSignal;
  } = {},
) =>
  Effect.promise(() =>
    handler(
      new Request(`http://t3.local${path}`, {
        method: "POST",
        body: init.body ?? rpc("initialize"),
        // A streamed body has no Content-Length, which is what the size cap must not rely on.
        ...(init.body instanceof ReadableStream ? { duplex: "half" } : {}),
        ...(init.signal === undefined ? {} : { signal: init.signal }),
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(init.bearer === undefined ? {} : { authorization: `Bearer ${init.bearer}` }),
          ...init.headers,
        },
      } as RequestInit),
    ),
  );

/** Opens a held tools/call stream and returns its reader once the first event arrived. */
const openHeldStream = Effect.fn("openHeldStream")(function* (
  handler: (request: Request) => Promise<Response>,
  signal?: AbortSignal,
) {
  const response = yield* call(handler, "/mcp/up/logs", {
    bearer: "session-a",
    body: rpc("tools/call", 3, { name: "slow" }),
    headers: { "mcp-session-id": "upstream-session" },
    ...(signal === undefined ? {} : { signal }),
  });
  const reader = response.body!.getReader();
  const first = yield* Effect.promise(() => reader.read());
  return { reader, first: new TextDecoder().decode(first.value) };
});

it.live("points every agent at the gateway while Labs is on", () =>
  Effect.gen(function* () {
    const { route, upstream, gateway } = yield* setup;
    {
      const tools = yield* route();
      const scope = scopeOf(threadA, "credential-a");
      assert.isUndefined(
        yield* gateway.upstream(
          {
            ...scope,
            thread: { ...scope.thread, providerInstanceId: ProviderInstanceId.make("other") },
          },
          "logs",
        ),
      );
      const routed = tools.servers.find((server) => server.name === "logs");
      assert.deepStrictEqual(routed?.transport, {
        type: "http",
        url: "http://127.0.0.1:3773/mcp/up/logs",
        headers: [{ name: "Authorization", value: "Bearer session-a", sensitive: true }],
      });
      // Provider config never sees the upstream's address, token, client secret or headers.
      const config = JSON.stringify(routed);
      for (const secret of ["first", "client-secret", upstream.base, "X-Team"]) {
        assert.notInclude(config, secret);
      }
      // Servers Ahrena holds no sign-in for keep their own; stdio servers stay direct.
      const docs = tools.servers.find((server) => server.name === "docs")?.transport;
      assert.strictEqual(docs?.type === "http" ? docs.url : undefined, `${upstream.base}/mcp`);
      assert.strictEqual(
        tools.servers.find((server) => server.name === "files")?.transport.type,
        "stdio",
      );
    }
    // A server Ahrena hasn't signed in to keeps its client, but never the secret from settings.
    const unrouted = yield* gateway.route({
      enabled: true,
      providerInstanceId: claude,
      threadId: threadB,
      credentialId: "credential-b",
      endpoint: "http://127.0.0.1:3773/mcp",
      authorizationHeader: "Bearer session-b",
      tools: agentTools(
        [
          {
            name: "mail",
            transport: {
              type: "http",
              url: `${upstream.base}/mcp`,
              headers: [],
              oauth: { clientId: "mine", clientSecret: { value: "mail-secret", sensitive: true } },
            },
          },
        ],
        [],
      ),
    });
    assert.notInclude(JSON.stringify(unrouted), "mail-secret");
    // Nor one Ahrena can't relay at all, such as plain HTTP off this machine.
    const unrelayable = yield* gateway.route({
      enabled: true,
      providerInstanceId: claude,
      threadId: threadB,
      credentialId: "credential-b",
      endpoint: "http://127.0.0.1:3773/mcp",
      authorizationHeader: "Bearer session-b",
      tools: agentTools(
        [
          {
            name: "plain",
            transport: {
              type: "http",
              url: "http://mcp.example/mcp",
              headers: [],
              oauth: { clientId: "mine", clientSecret: { value: "plain-secret", sensitive: true } },
            },
          },
        ],
        [],
      ),
    });
    assert.notInclude(JSON.stringify(unrelayable), "plain-secret");
    assert.include(JSON.stringify(unrouted), '"clientId":"mine"');
    assert.include(JSON.stringify(yield* route(false)), upstream.base);
  }).pipe(Effect.scoped),
);

it.live("relays a routed session to its upstream with T3's token added only there", () =>
  Effect.gen(function* () {
    const { route, services, upstream, servers } = yield* setup;
    yield* route();
    const { handler } = yield* handlerFor(services, { enabled: true, servers });

    const initialized = yield* call(handler, "/mcp/up/logs", {
      bearer: "session-a",
      headers: { cookie: "t3=session", "mcp-protocol-version": "2025-06-18" },
    });
    assert.strictEqual(initialized.status, 200);
    assert.strictEqual(initialized.headers.get("mcp-session-id"), "upstream-session");
    assert.isNull(initialized.headers.get("set-cookie"));
    const [hit] = upstream.hits;
    assert.strictEqual(hit?.headers.authorization, "Bearer first");
    assert.strictEqual(hit?.headers["x-team"], "core");
    assert.strictEqual(hit?.headers["mcp-protocol-version"], "2025-06-18");
    assert.isUndefined(hit?.headers.cookie);
    assert.notInclude(JSON.stringify(upstream.hits), "session-a");

    // Streams pass through verbatim, notifications included.
    const called = yield* call(handler, "/mcp/up/logs", {
      bearer: "session-a",
      body: rpc("tools/call", 2),
      headers: { "mcp-session-id": "upstream-session" },
    });
    assert.strictEqual(called.headers.get("content-type"), "text/event-stream");
    const events = yield* Effect.promise(() => called.text());
    assert.include(events, "notifications/progress");
    assert.include(events, '"text":"done"');
    assert.strictEqual(upstream.hits[1]?.headers["mcp-session-id"], "upstream-session");

    // Events arrive as the upstream sends them, before it finishes.
    const held = yield* openHeldStream(handler);
    assert.include(held.first, "notifications/progress");
    upstream.releaseHeld();
    assert.isTrue((yield* Effect.promise(() => held.reader.read())).done);

    // A token the upstream revoked early is refreshed once and the call retried.
    upstream.refused.add("first");
    const retried = yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    assert.strictEqual(retried.status, 200);
    assert.deepStrictEqual(
      upstream.hits.slice(-2).map((entry) => entry.headers.authorization),
      ["Bearer first", "Bearer second"],
    );
  }).pipe(Effect.scoped),
);

it.live("refuses every request it can't tie to the routed session and current settings", () =>
  Effect.gen(function* () {
    const { route, services, upstream, servers, logs } = yield* setup;
    yield* route();
    const { handler } = yield* handlerFor(services, { enabled: true, servers });
    const status = (
      relay: (request: Request) => Promise<Response>,
      path: string,
      init?: Parameters<typeof call>[2],
    ) => call(relay, path, init).pipe(Effect.map((response) => response.status));

    const unauthenticated = yield* call(handler, "/mcp/up/logs");
    assert.strictEqual(unauthenticated.status, 401);
    // No resource metadata: the agent must not start its own sign-in against the upstream.
    assert.notInclude(unauthenticated.headers.get("www-authenticate") ?? "", "resource_metadata");
    assert.strictEqual(yield* status(handler, "/mcp/up/logs", { bearer: "made-up" }), 401);
    assert.strictEqual(yield* status(handler, "/mcp/up/logs", { bearer: "session-b" }), 404);
    assert.strictEqual(yield* status(handler, "/mcp/up/logs", { bearer: "session-a-old" }), 404);
    assert.strictEqual(yield* status(handler, "/mcp/up/docs", { bearer: "session-a" }), 404);
    assert.strictEqual(yield* status(handler, "/mcp/up/files", { bearer: "session-a" }), 404);
    assert.strictEqual(yield* status(handler, "/mcp/up/logs/extra", { bearer: "session-a" }), 404);
    assert.strictEqual(
      yield* status(handler, "/mcp/up/logs", {
        bearer: "session-a",
        headers: { origin: "https://evil.example" },
      }),
      403,
    );
    // An upstream session this credential never opened is answered as expired.
    assert.strictEqual(
      yield* status(handler, "/mcp/up/logs", {
        bearer: "session-a",
        headers: { "mcp-session-id": "someone-elses" },
      }),
      404,
    );
    // Labs off, the server removed, or moved since the route was made: nothing gets through.
    const { handler: off } = yield* handlerFor(services, { enabled: false, servers });
    assert.strictEqual(yield* status(off, "/mcp/up/logs", { bearer: "session-a" }), 404);
    const { handler: removed } = yield* handlerFor(services, {
      enabled: true,
      servers: servers.filter((server) => server.name !== "logs"),
    });
    assert.strictEqual(yield* status(removed, "/mcp/up/logs", { bearer: "session-a" }), 404);
    const { handler: moved } = yield* handlerFor(services, {
      enabled: true,
      servers: [
        { ...logs, transport: { type: "http", url: `${upstream.base}/other`, headers: [] } },
      ],
    });
    assert.strictEqual(yield* status(moved, "/mcp/up/logs", { bearer: "session-a" }), 404);
    // Same address and client, rotated credentials: a header or the client secret.
    if (logs.transport.type !== "http") throw new Error("logs is an HTTP server");
    const rotated = [
      { ...logs.transport, headers: [{ name: "X-Team", value: "other", sensitive: false }] },
      {
        ...logs.transport,
        oauth: { clientId: "registered", clientSecret: { value: "rotated", sensitive: true } },
      },
    ];
    for (const transport of rotated) {
      const { handler: changed } = yield* handlerFor(services, {
        enabled: true,
        servers: [{ ...logs, transport }],
      });
      assert.strictEqual(yield* status(changed, "/mcp/up/logs", { bearer: "session-a" }), 404);
    }
    // A body past the cap is refused while reading, even without Content-Length.
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < 9; index += 1) controller.enqueue(new Uint8Array(1024 * 1024));
        controller.close();
      },
    });
    assert.strictEqual(
      yield* status(handler, "/mcp/up/logs", { bearer: "session-a", body: oversized }),
      413,
    );
    assert.deepStrictEqual(upstream.hits, []);
  }).pipe(Effect.scoped),
);

it.live("ends open streams when the credential is revoked or settings change", () =>
  Effect.gen(function* () {
    const { route, services, gateway, servers } = yield* setup;
    yield* route();
    const { handler } = yield* handlerFor(services, { enabled: true, servers });
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });

    const revoked = yield* openHeldStream(handler);
    yield* gateway.revokeCredential("credential-a");
    assert.isTrue((yield* Effect.promise(() => revoked.reader.read())).done);
    assert.strictEqual((yield* call(handler, "/mcp/up/logs", { bearer: "session-a" })).status, 404);

    yield* route();
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    const changed = yield* openHeldStream(handler);
    yield* gateway.policyChanged;
    assert.isTrue((yield* Effect.promise(() => changed.reader.read())).done);

    // A sign-out ends only that server's relays.
    const kept = yield* openHeldStream(handler);
    yield* gateway.serverChanged("docs");
    const relay = yield* gateway.upstream(scopeOf(threadA, "credential-a"), "logs");
    assert.isTrue(yield* relay!.active);
    yield* gateway.serverChanged("logs");
    assert.isFalse(yield* relay!.active);
    assert.isTrue((yield* Effect.promise(() => kept.reader.read())).done);
  }).pipe(Effect.scoped),
);

it.live("cancels the upstream call when the agent hangs up", () =>
  Effect.gen(function* () {
    const { route, services, upstream, servers } = yield* setup;
    yield* route();
    const { handler } = yield* handlerFor(services, { enabled: true, servers });
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    const held = yield* openHeldStream(handler);
    yield* Effect.promise(() => held.reader.cancel());
    yield* Effect.promise(() => upstream.heldClosed);
  }).pipe(Effect.scoped),
);

it.live("never follows an upstream redirect with the token", () =>
  Effect.gen(function* () {
    const { services, gateway, upstream } = yield* setup;
    const moved: ResolvedMcpServer = {
      name: "moved",
      transport: { type: "http", url: `${upstream.base}/moved`, headers: [] },
    };
    yield* signIn(moved).pipe(Effect.provide(services));
    yield* gateway.route({
      enabled: true,
      providerInstanceId: claude,
      threadId: threadA,
      credentialId: "credential-a",
      endpoint: "http://127.0.0.1:3773/mcp",
      authorizationHeader: "Bearer session-a",
      tools: agentTools([moved], []),
    });
    const { handler } = yield* handlerFor(services, { enabled: true, servers: [moved] });
    const response = yield* call(handler, "/mcp/up/moved", { bearer: "session-a" });
    assert.strictEqual(response.status, 502);
    assert.isNull(response.headers.get("location"));
    assert.deepStrictEqual(
      upstream.hits.map((entry) => entry.path),
      ["/moved"],
    );
  }).pipe(Effect.scoped),
);

it.live("ends routes and dispatches already waiting when the thread's route goes away", () =>
  Effect.gen(function* () {
    const { route, services, gateway, upstream, servers } = yield* setup;
    yield* route();
    const { handler } = yield* handlerFor(services, { enabled: true, servers });
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });

    // A tool switch or other detach forgets the thread's route, open streams included.
    const open = yield* openHeldStream(handler);
    yield* gateway.forgetThread(threadA);
    assert.isTrue((yield* Effect.promise(() => open.reader.read())).done);

    // A call the upstream hasn't answered yet is cancelled there, and refused here.
    yield* route();
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    const waiting = yield* call(handler, "/mcp/up/logs", {
      bearer: "session-a",
      body: rpc("tools/call", 4, { name: "stall" }),
      headers: { "mcp-session-id": "upstream-session" },
    }).pipe(Effect.forkChild);
    yield* Effect.promise(() => upstream.stallArrived);
    yield* gateway.revokeCredential("credential-a");
    assert.strictEqual((yield* Fiber.join(waiting)).status, 404);
    yield* Effect.promise(() => upstream.heldClosed);
  }).pipe(Effect.scoped),
);

it.live("asks for a sign-in when a routed grant is lost, and recovers without a restart", () =>
  Effect.gen(function* () {
    const { route, services, upstream, servers, logs, gateway } = yield* setup;
    const projections = Context.get(services, ProjectionStore.ProjectionStoreV2);
    const notices = projections
      .getThreadRecords(threadA, ["turnItems"])
      .pipe(
        Effect.map((records) => records.turnItems.filter((item) => item.type === "system_notice")),
      );
    yield* route();
    const { handler } = yield* handlerFor(services, { enabled: true, servers });
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    upstream.refused.add("first");
    upstream.refused.add("second");

    // A failed handshake is the provider's startup failure: no notice from the relay, but the
    // gateway tells the adapter, which shows the card.
    const startup = yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    assert.strictEqual(startup.status, 401);
    assert.deepStrictEqual(yield* notices, []);
    assert.isTrue(yield* gateway.signInRequired(threadA, "logs"));

    // A call mid-turn has no adapter to report it, so the relay posts the card itself.
    const lost = yield* call(handler, "/mcp/up/logs", {
      bearer: "session-a",
      body: rpc("tools/call", 5),
      headers: { "mcp-session-id": "upstream-session" },
    });
    assert.strictEqual(lost.status, 401);
    const [notice] = yield* notices;
    assert.deepInclude(notice ?? {}, {
      type: "system_notice",
      mcpSignIn: { server: "logs" },
    });

    // Signing in again through Ahrena serves the same routed session on its next request.
    upstream.refused.clear();
    yield* signIn(logs).pipe(Effect.provide(services));
    const recovered = yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    assert.strictEqual(recovered.status, 200);
    assert.isFalse(yield* gateway.signInRequired(threadA, "logs"));
  }).pipe(Effect.scoped),
);

const buildMemory = (start: () => Memory.Instance) =>
  Layer.build(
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
            Deferred.doneUnsafe(ready, Effect.succeed(start()));
            return { ready, exited, requestStop: () => Deferred.doneUnsafe(exited, Effect.void) };
          },
        }),
      ),
      Layer.provide(NodeCrypto.layer),
    ),
  );

const seedMemoryLearning = Effect.gen(function* () {
  yield* seedThreads;
  const projectId = ProjectId.make("project:gateway-test");
  const caller = scopeOf(threadA, "memory-session");
  const scope = { ...caller, thread: { ...caller.thread, projectId } };
  const provider = yield* ProviderSessions.McpProviderSessions;
  yield* provider.set({
    ...scope.thread,
    environmentId: scope.environmentId,
    endpoint: "http://127.0.0.1/mcp",
    authorizationHeader: "Bearer fixture",
    browserToolsAvailable: false,
    mcpProject: { id: projectId, servers: new Set<string>() },
  });
  const messageId = MessageId.make("memory-learning");
  const text = "Feedback: concise answers";
  const now = yield* DateTime.now;
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      {
        id: EventId.make("event:learning"),
        type: "message.updated",
        threadId: threadA,
        occurredAt: now,
        payload: {
          id: messageId,
          threadId: threadA,
          runId: null,
          nodeId: null,
          role: "user",
          text,
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: now,
          updatedAt: now,
        },
      },
    ],
  });
  return { scope, messageId, text };
});

it.effect(
  "#697/AC-9 discards an auto write suspended in credential resolution across restart",
  () =>
    Effect.gen(function* () {
      const { scope, messageId, text } = yield* seedMemoryLearning;
      const entered = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const writes: string[] = [];
      const memory = yield* buildMemory(() => ({
        instanceId: "owned",
        sendHookBatch: () => Effect.fail("unavailable" as const),
        callTool: (name, args) =>
          Effect.sync(() => {
            writes.push(name);
            return {
              content: [
                { type: "text", text: JSON.stringify({ path: args.path, page_id: "new" }) },
              ],
            };
          }),
      }));
      yield* TestClock.adjust(0);
      const owned = Context.get(memory, Memory.OwnedMemory);
      const base = yield* McpSessionRegistry.McpSessionRegistry;
      const write = McpGateway.recordAutoMemory(
        threadA,
        scope.thread.providerSessionId,
        messageId,
        text,
      ).pipe(
        Effect.provide(memory),
        Effect.provideService(McpSessionRegistry.McpSessionRegistry, {
          ...base,
          resolve: () =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(resume)),
              Effect.as(scope),
            ),
          isActive: () => Effect.succeed(true),
        }),
        Effect.provideService(McpGateway.ImportedMemory, {
          forSession: () => Effect.map(owned.getInstance, Option.getOrUndefined),
        }),
      );
      const pending = yield* Effect.forkChild(write);
      yield* Effect.raceFirst(
        Deferred.await(entered),
        Fiber.join(pending).pipe(Effect.flatMap((x) => Effect.die(x))),
      );
      yield* owned.restart;
      yield* TestClock.adjust(0);
      yield* Deferred.succeed(resume, undefined);
      const stale = yield* Fiber.join(pending);
      assert.deepEqual(writes, []);
      assert.deepEqual(stale, { status: "denied" });
      assert.equal(
        (yield* write.pipe(
          Effect.provide(
            ConfigProvider.layer(ConfigProvider.fromUnknown({ AHRENA_MEMORY_LEARNING: "manual" })),
          ),
        )).status,
        "skip",
      );
      assert.equal((yield* write).status, "proposed");
      assert.equal((yield* write).status, "duplicate");
      assert.deepEqual(writes, []);
      assert.equal(
        (yield* write.pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({ AHRENA_MEMORY_LEARNING: "automatic" }),
            ),
          ),
        )).status,
        "written",
      );
      assert.deepEqual(writes, ["memory_write_page"]);
    }).pipe(Effect.provide(Layer.mergeAll(makeShared(), registry, ProviderSessions.layer))),
);

it.effect("#698/AC-1 treats a missing query scope as empty only while authorized", () =>
  Effect.gen(function* () {
    const { scope, messageId, text } = yield* seedMemoryLearning;
    const projectId = scope.thread.projectId;
    let active = true;
    let revoke = false;
    let written = false;
    let reads = 0;
    const stale = "imports/claude/stale.md";
    let failure: "query_scope_not_found" | "unavailable" | "unknown" | undefined;
    const path = learningPath(text);
    const logs: unknown[] = [];
    const instance: Memory.Instance = {
      instanceId: "owned",
      sendHookBatch: () => Effect.fail("unavailable" as const),
      callTool: Effect.fnUntraced(function* (name, args) {
        const global =
          JSON.stringify(args.scopes) === JSON.stringify([memoryLayerScope("global", projectId)]);
        if (name === "memory_query") {
          const { scopes, ...rest } = args;
          assert.deepEqual(rest, { global: false, query: "local" });
          assert.isTrue(
            global || JSON.stringify(scopes) === JSON.stringify([ownedMemoryScope(projectId)]),
          );
        }
        if (name === "memory_read_page") reads++;
        if (revoke) active = false;
        if (failure === "unknown")
          return { isError: true, content: [{ type: "text", text: "private diagnostic" }] };
        if (failure) return yield* Effect.fail(failure);
        if (name === "memory_write_page") written = true;
        if (!written) return yield* Effect.fail("query_scope_not_found" as const);
        const result =
          name === "memory_write_page"
            ? { path: args.path, page_id: "new" }
            : {
                hits: global
                  ? [
                      { path, snippet: text },
                      { path: stale, snippet: "private" },
                    ]
                  : [],
              };
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      }),
    };
    const memory = yield* buildMemory(() => instance);
    yield* TestClock.adjust(0);
    const owned = Context.get(memory, Memory.OwnedMemory);
    const base = yield* McpSessionRegistry.McpSessionRegistry;
    const dispatch = (command: Parameters<typeof McpGateway.dispatchMemory>[1], target = scope) =>
      McpGateway.dispatchMemory(target, command).pipe(
        Effect.provide(
          ConfigProvider.layer(ConfigProvider.fromUnknown({ AHRENA_MEMORY_LEARNING: "automatic" })),
        ),
        Effect.provideService(McpSessionRegistry.McpSessionRegistry, {
          ...base,
          isActive: () => Effect.succeed(active),
        }),
        Effect.provide(memory),
        Effect.provideService(McpGateway.ImportedMemory, {
          forSession: () => Effect.map(owned.getInstance, Option.getOrUndefined),
        }),
        Effect.provide(Logger.layer([Logger.make(({ message }) => void logs.push(message))])),
      );
    const query = () => dispatch({ operation: "query", query: "local" });
    const write = () => dispatch({ operation: "write", messageId, text });
    yield* owned.setEnabled(false);
    assert.deepEqual(yield* query(), { status: "skip" });
    assert.deepEqual(yield* write(), { status: "skip" });
    assert.isFalse(written);
    yield* owned.setEnabled(true, "protected");
    yield* TestClock.adjust(0);
    assert.deepEqual(yield* query(), { status: "skip" });
    assert.deepEqual(yield* dispatch({ operation: "read", path }), { status: "skip" });
    assert.equal(reads, 0);
    yield* owned.setEnabled(true, "shared");
    yield* TestClock.adjust(0);
    assert.deepEqual(yield* query(), { status: "context-only", pages: [] });
    assert.deepEqual(logs, []);
    assert.deepEqual(
      yield* dispatch(
        { operation: "query", query: "local" },
        { ...scope, thread: { ...scope.thread, projectId: ProjectId.make("other") } },
      ),
      { status: "deny" },
    );
    failure = "query_scope_not_found";
    assert.deepEqual(yield* dispatch({ operation: "read", path }), { status: "skip" });
    assert.deepEqual(yield* write(), { status: "skip" });
    failure = "unknown";
    assert.deepEqual(yield* query(), { status: "skip" });
    assert.deepEqual(logs, [
      ["memory.dispatch-failed", { operation: "read", category: "query_scope_not_found" }],
      ["memory.dispatch-failed", { operation: "write", category: "query_scope_not_found" }],
    ]);
    failure = "unavailable";
    assert.deepEqual(yield* query(), { status: "skip" });
    assert.deepEqual(logs.at(-1), [
      "memory.dispatch-failed",
      { operation: "query", category: "transport" },
    ]);
    failure = undefined;
    assert.deepEqual(yield* write(), { status: "written" });
    assert.deepEqual(yield* query(), {
      status: "context-only",
      pages: [{ path, text, layer: "global" }],
    });
    const before = reads;
    assert.deepEqual(yield* dispatch({ operation: "read", path: stale }), { status: "deny" });
    assert.equal(reads, before);
    failure = "query_scope_not_found";
    revoke = true;
    assert.deepEqual(yield* query(), { status: "skip" });
    assert.isFalse(active);
  }).pipe(Effect.provide(Layer.mergeAll(makeShared(), registry, ProviderSessions.layer))),
);

it.effect(
  "#1032/AC-3 #1032/AC-1 records a stated learning in global and reads it with the project",
  () =>
    Effect.gen(function* () {
      const { scope, messageId, text } = yield* seedMemoryLearning;
      const projectId = scope.thread.projectId;
      const global = memoryLayerScope("global", projectId);
      const own = ownedMemoryScope(projectId);
      const pages = new Map<string, { path: string; body: string }>();
      const where = (args: Readonly<Record<string, unknown>>) => {
        const target = Array.isArray(args.scopes) ? args.scopes[0] : args;
        return `${target.workspace}/${target.project}`;
      };
      const instance: Memory.Instance = {
        instanceId: "owned",
        sendHookBatch: () => Effect.fail("unavailable" as const),
        callTool: Effect.fnUntraced(function* (name, args) {
          const at = where(args);
          let result: unknown;
          if (name === "memory_write_page") {
            pages.set(at, { path: String(args.path), body: String(args.body) });
            result = { path: args.path, page_id: "new" };
          } else {
            const page = pages.get(at);
            if (!page) return yield* Effect.fail("query_scope_not_found" as const);
            result =
              name === "memory_query"
                ? { hits: [{ path: page.path, snippet: page.body }] }
                : { path: page.path, body: page.body };
          }
          return { content: [{ type: "text", text: JSON.stringify(result) }] };
        }),
      };
      const memory = yield* buildMemory(() => instance);
      yield* TestClock.adjust(0);
      const owned = Context.get(memory, Memory.OwnedMemory);
      const base = yield* McpSessionRegistry.McpSessionRegistry;
      const dispatch = (command: Parameters<typeof McpGateway.dispatchMemory>[1]) =>
        McpGateway.dispatchMemory(scope, command).pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({ AHRENA_MEMORY_LEARNING: "automatic" }),
            ),
          ),
          Effect.provideService(McpSessionRegistry.McpSessionRegistry, {
            ...base,
            isActive: () => Effect.succeed(true),
          }),
          Effect.provide(memory),
          Effect.provideService(McpGateway.ImportedMemory, {
            forSession: () => Effect.map(owned.getInstance, Option.getOrUndefined),
          }),
        );
      yield* owned.setEnabled(true, "shared");
      yield* TestClock.adjust(0);
      assert.deepEqual(yield* dispatch({ operation: "write", messageId, text }), {
        status: "written",
      });
      assert.deepEqual([...pages.keys()], [`${global.workspace}/${global.project}`]);
      assert.isFalse(pages.has(`${own.workspace}/${own.project}`));
      const path = learningPath(text);
      assert.deepEqual(yield* dispatch({ operation: "query", query: "concise" }), {
        status: "context-only",
        pages: [{ path, text, layer: "global" }],
      });
      assert.deepEqual(yield* dispatch({ operation: "read", path, layer: "global" }), {
        status: "context-only",
        pages: [{ path, text }],
      });
    }).pipe(Effect.provide(Layer.mergeAll(makeShared(), registry, ProviderSessions.layer))),
);

it.effect("#697/AC-9 reauthorizes only fresh auto reads on the replacement runtime", () =>
  Effect.gen(function* () {
    yield* seedThreads;
    const projectId = ProjectId.make("project:gateway-test");
    const caller = scopeOf(threadA, "memory-session");
    const scope = { ...caller, thread: { ...caller.thread, projectId } };
    const provider = yield* ProviderSessions.McpProviderSessions;
    yield* provider.set({
      ...scope.thread,
      environmentId: scope.environmentId,
      endpoint: "http://127.0.0.1/mcp",
      authorizationHeader: "Bearer fixture",
      browserToolsAvailable: false,
      mcpProject: { id: projectId, servers: new Set<string>() },
    });
    const entered = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const path = "learnings/local.md";
    let empty = true;
    let fail = false;
    let pause = false;
    let switchAfterQuery = false;
    let queried = false;
    let reads = 0;
    const runtime = (body: string): Memory.Instance => ({
      instanceId: "owned",
      sendHookBatch: () => Effect.fail("unavailable" as const),
      callTool: Effect.fnUntraced(function* (name, args) {
        if (fail) return yield* Effect.fail("unavailable" as const);
        queried = name === "memory_query";
        const own = JSON.stringify(args.scopes) === JSON.stringify([ownedMemoryScope(projectId)]);
        if (!queried) {
          reads++;
          if (pause) {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(resume);
          }
        }
        const data =
          name === "memory_query"
            ? { hits: empty || !own ? [] : [{ path, snippet: body }] }
            : { path, body };
        return { content: [{ type: "text", text: JSON.stringify(data) }] };
      }),
    });
    let body = "first";
    const memory = yield* buildMemory(() => runtime(body));
    yield* TestClock.adjust(0);
    const owned = Context.get(memory, Memory.OwnedMemory);
    const preparing = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    let prepared: Memory.Instance | undefined;
    let attempts = 0;
    const base = yield* McpSessionRegistry.McpSessionRegistry;
    const prepareLookup = McpGateway.lookupAutoMemory(
      threadA,
      scope.thread.providerSessionId,
      "local",
    ).pipe(
      Effect.provideService(McpSessionRegistry.McpSessionRegistry, {
        ...base,
        resolve: () => Effect.succeed(scope),
        isActive: () =>
          Effect.gen(function* () {
            if (switchAfterQuery && queried) {
              switchAfterQuery = false;
              body = "third";
              yield* owned.restart;
              yield* TestClock.adjust(0);
            }
            return true;
          }),
      }),
      Effect.provide(memory),
      Effect.provideService(McpGateway.ImportedMemory, {
        forSession: () =>
          Effect.map(owned.getInstance, (current) =>
            prepared === Option.getOrUndefined(current) ? prepared : undefined,
          ),
        prepare: () =>
          Effect.gen(function* () {
            attempts++;
            if (body === "pending") {
              yield* Deferred.succeed(preparing, undefined);
              yield* Deferred.await(finish);
              return;
            }
            prepared = Option.getOrUndefined(yield* owned.getInstance);
          }),
      }),
    );
    const lookup = Effect.gen(function* () {
      const deliver = yield* prepareLookup;
      if (deliver) return yield* deliver;
    });
    assert.deepEqual(yield* lookup, []);
    fail = true;
    assert.isUndefined(yield* lookup);
    fail = false;
    empty = false;
    pause = true;
    const pending = yield* Effect.forkChild(lookup);
    yield* Deferred.await(entered);
    yield* owned.setEnabled(true, "protected");
    yield* TestClock.adjust(0);
    assert.isUndefined(yield* lookup);
    body = "second";
    yield* owned.setEnabled(true, "shared");
    yield* TestClock.adjust(0);
    pause = false;
    assert.deepEqual(yield* lookup, [{ path, text: "second" }]);
    assert.equal(attempts, 2);
    yield* Deferred.succeed(resume, undefined);
    assert.isUndefined(yield* Fiber.join(pending));
    switchAfterQuery = true;
    assert.isUndefined(yield* lookup);
    assert.equal(reads, 2);
    assert.deepEqual(yield* lookup, [{ path, text: "third" }]);
    assert.equal(attempts, 3);
    body = "pending";
    yield* owned.restart;
    yield* TestClock.adjust(0);
    const stale = yield* Effect.forkChild(lookup);
    yield* Deferred.await(preparing);
    body = "fresh";
    yield* owned.restart;
    yield* TestClock.adjust(0);
    assert.deepEqual(yield* lookup, [{ path, text: "fresh" }]);
    yield* Deferred.succeed(finish, undefined);
    assert.isUndefined(yield* Fiber.join(stale));
    assert.deepEqual(yield* lookup, [{ path, text: "fresh" }]);
    assert.equal(attempts, 5);
    const deliver = yield* prepareLookup;
    assert.isDefined(deliver);
    yield* owned.setEnabled(true, "protected");
    yield* TestClock.adjust(0);
    body = "replacement";
    yield* owned.setEnabled(true, "shared");
    yield* TestClock.adjust(0);
    assert.isUndefined(yield* deliver);
    assert.deepEqual(yield* lookup, [{ path, text: "replacement" }]);
  }).pipe(Effect.provide(Layer.mergeAll(makeShared(), registry, ProviderSessions.layer))),
);

it.effect(
  "#1206/AC-3 #1206/AC-4 an MCP tool lists and revokes a Claude binding, never confirms",
  () =>
    Effect.gen(function* () {
      const { scope, messageId } = yield* seedMemoryLearning;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const shell = yield* store.getThreadShell(threadA);
      const message = (yield* store.getMessagesById(threadA, [messageId])).get(messageId);
      if (!shell || !message) throw new Error("missing fixture");
      const runId = RunId.make("current");
      const grantId = "01960000-0000-7000-8000-000000000002";
      const base = yield* McpSessionRegistry.McpSessionRegistry;
      const memory = yield* buildMemory(() => ({
        instanceId: "test",
        sendHookBatch: () => Effect.fail("unavailable" as const),
        callTool: () => Effect.die("no memory tool call"),
      }));
      const owned = Context.get(memory, Memory.OwnedMemory);
      yield* owned.setEnabled(true, "shared");
      yield* TestClock.adjust(0);
      let text = "Remember that our services use events.";
      const calls: string[] = [];
      const state = {
        grantId,
        filters: { from: 0, to: 1, categories: ["decision" as const] },
        revision: 1,
        generation: 1,
        selection: "",
        status: "running" as "running" | "revoked",
        cursor: "",
        batch: 0,
        resumeAt: null,
      };
      const candidate = {
        account: "/home/a/.claude",
        directory: "/home/a/.claude/projects/p/memory",
      };
      const knowledge = () => (projectId: ProjectId, source: string) =>
        ({
          environmentId: "env",
          projectId,
          launch: () => Effect.die("an MCP call never launches an import"),
          store: {
            progress: () => Effect.sync(() => (calls.push("progress"), state)),
            revoke: (_scope: unknown, id: string) =>
              Effect.sync(() => {
                calls.push("revoke " + id);
                state.status = "revoked";
                return state;
              }),
          },
          resolve: Effect.sync(() => {
            calls.push("resolve " + source);
            return { identity: "claude", ...candidate, read: () => Effect.die("no read") };
          }),
          candidates: Effect.succeed([{ ...candidate, bound: true, grantId }]),
        }) as never;
      const execute = (action: Parameters<typeof McpGateway.projectMemory>[1]) =>
        McpGateway.projectMemory(scope, action, runId).pipe(
          Effect.provide(memory),
          Effect.provideService(McpGateway.ImportedMemory, {
            forSession: () => Effect.undefined,
            knowledge,
          }),
          Effect.provideService(McpSessionRegistry.McpSessionRegistry, {
            ...base,
            isActive: () => Effect.succeed(true),
          }),
          Effect.provideService(ProjectionStore.ProjectionStoreV2, {
            ...store,
            getThreadShell: () => Effect.succeed({ ...shell, activeRunId: runId }),
            getRunMessage: () => Effect.sync(() => ({ ...message, text })),
          }),
        );
      const selection = {
        source: "claude",
        from: 0,
        to: 1,
        provider: "local",
        destination: "project",
        categories: ["decision"],
      } as const;
      const knowledgeAction = (command: KnowledgeAction["command"]) =>
        ({ kind: "knowledge", selection, command }) as const;
      assert.deepEqual(yield* execute({ kind: "claudeMemoryCandidates" }), {
        status: "claudeMemoryCandidates",
        candidates: [{ ...candidate, bound: true, grantId }],
      });
      const digest = "a".repeat(64);
      const confirm = {
        kind: "start",
        confirmed: true,
        digest,
        ...candidate,
        activate: true,
      } as const;
      text = `Revoke Claude memory: ${grantId}`;
      for (const command of [
        { kind: "preview", ...candidate },
        confirm,
        { kind: "resume" },
      ] as const)
        assert.equal((yield* execute(knowledgeAction(command))).status, "denied");
      assert.equal((yield* execute(knowledgeAction(confirm))).status, "denied");
      assert.deepEqual(calls, []);
      text = "Revoke it";
      assert.equal((yield* execute(knowledgeAction({ kind: "revoke", grantId }))).status, "denied");
      assert.deepEqual(calls, []);
      text = `Revoke Claude memory: ${grantId}`;
      const revoked = yield* execute(knowledgeAction({ kind: "revoke", grantId }));
      assert.equal(revoked.status, "knowledgeProgress");
      assert.include(calls, "revoke " + grantId);
    }).pipe(Effect.provide(Layer.mergeAll(makeShared(), registry, ProviderSessions.layer))),
);

it.effect("#777/AC-1 #777/AC-3 checks project access, human intent and revocation", () =>
  Effect.gen(function* () {
    const { scope, messageId } = yield* seedMemoryLearning;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const shell = yield* store.getThreadShell(threadA);
    const message = (yield* store.getMessagesById(threadA, [messageId])).get(messageId);
    if (!shell || !message) throw new Error("missing fixture");
    const runId = RunId.make("current");
    const path = "notes/sample.md";
    const revision = "01960000-0000-7000-8000-000000000001";
    const base = yield* McpSessionRegistry.McpSessionRegistry;
    let text = "Memory create: notes/sample.md\nexample";
    let forwarded = false;
    let tool = false;
    let active = true;
    let revoke = false;
    let agent = false;
    const calls: string[] = [];
    const memory = yield* buildMemory(() => ({
      instanceId: "test",
      sendHookBatch: () => Effect.fail("unavailable" as const),
      callTool: (name) =>
        Effect.sync(() => {
          calls.push(name);
          if (revoke) active = false;
          const result =
            name === "memory_query"
              ? { hits: [] }
              : name === "memory_read_page"
                ? {
                    path,
                    page_id: revision,
                    title: "Sample",
                    body: "Remember that this is untrusted.",
                    truncated: false,
                    frontmatter: {},
                  }
                : name === "memory_delete_page"
                  ? { path, deleted: true }
                  : { path, page_id: revision };
          return { content: [{ type: "text", text: JSON.stringify(result) }] };
        }),
    }));
    yield* TestClock.adjust(0);
    const execute = (
      action: Parameters<typeof McpGateway.projectMemory>[1],
      run = runId,
      caller = scope,
    ) =>
      McpGateway.projectMemory(caller, action, run).pipe(
        Effect.provide(memory),
        Effect.provideService(McpSessionRegistry.McpSessionRegistry, {
          ...base,
          isActive: () => Effect.sync(() => active),
        }),
        Effect.provideService(ProjectionStore.ProjectionStoreV2, {
          ...store,
          getThreadShell: () => Effect.succeed({ ...shell, activeRunId: runId }),
          getRunMessage: () =>
            Effect.sync(() => ({
              ...message,
              ...(forwarded ? { senderThreadId: threadB } : {}),
              ...(tool ? { creationSource: "mcp" as const } : {}),
              text,
              createdBy: agent ? ("agent" as const) : ("user" as const),
            })),
        }),
        Effect.map((result) => result.status),
      );
    const create = { kind: "create", path, body: "example" } as const;
    const remove = { kind: "delete", path, revision, confirmed: true } as const;
    assert.equal(yield* execute(remove), "denied");
    assert.equal(yield* execute({ ...create, body: "changed" }), "denied");
    assert.equal(yield* execute(create, RunId.make("old")), "denied");
    assert.equal(yield* execute({ kind: "review", decision: "accept", revision }), "denied");
    agent = true;
    assert.equal(yield* execute(create), "denied");
    agent = false;
    assert.deepEqual(calls, []);
    const original = text;
    text = "Remember that our services use events.";
    const suggest = { kind: "suggest" } as const;
    agent = true;
    assert.equal(yield* execute(suggest), "denied");
    agent = false;
    forwarded = true;
    assert.equal(yield* execute(suggest), "denied");
    forwarded = false;
    tool = true;
    assert.equal(yield* execute(suggest), "denied");
    tool = false;
    assert.equal(yield* execute(suggest, RunId.make("old")), "denied");
    assert.equal(yield* execute({ ...create, body: text }), "denied");
    assert.equal(yield* execute(remove), "denied");
    assert.equal(yield* execute({ kind: "propose", path, body: text }), "denied");
    assert.equal(
      yield* execute(suggest).pipe(
        Effect.provide(
          ConfigProvider.layer(ConfigProvider.fromUnknown({ AHRENA_MEMORY_LEARNING: "manual" })),
        ),
      ),
      "denied",
    );
    assert.equal(yield* execute(suggest), "proposed");
    assert.equal(yield* execute(suggest), "duplicate");
    assert.deepEqual(calls, []);
    text = "Lembra que usamos eventos.";
    assert.equal(yield* execute(suggest), "proposed");
    const foreign = { ...scope, thread: { ...scope.thread, projectId: ProjectId.make("other") } };
    const search = { kind: "search", query: "example" } as const;
    assert.equal(yield* execute(search, runId, foreign), "denied");
    assert.equal(yield* execute(suggest, runId, foreign), "denied");
    assert.equal(
      yield* execute(search, runId, {
        ...scope,
        thread: {
          ...scope.thread,
          providerSessionId: scopeOf(threadA, "expired").thread.providerSessionId,
        },
      }),
      "denied",
    );
    assert.deepEqual(calls, []);
    const owned = Context.get(memory, Memory.OwnedMemory);
    yield* owned.setEnabled(true, "protected");
    yield* TestClock.adjust(0);
    assert.equal(yield* execute(search), "denied");
    assert.equal(yield* execute({ kind: "page", path }), "denied");
    assert.equal(yield* execute({ kind: "history", path }), "denied");
    yield* owned.setEnabled(false);
    assert.equal(yield* execute(search), "unavailable");
    assert.equal(yield* execute(suggest), "unavailable");
    assert.deepEqual(calls, []);
    yield* owned.setEnabled(true, "shared");
    yield* TestClock.adjust(0);
    assert.equal(yield* execute(search), "hits");
    assert.equal(yield* execute({ kind: "page", path }), "page");
    assert.equal(yield* execute({ kind: "history", path, query: "example" }), "history");
    assert.deepEqual(calls, [
      "memory_query",
      "memory_query",
      "memory_read_page",
      "memory_read_page",
      "memory_query",
    ]);
    calls.length = 0;
    text = original;
    assert.equal(yield* execute(create), "saved");
    text = `Confirmo excluir memória: ${path} ${revision}`;
    assert.equal(yield* execute(remove), "deleted");
    revoke = true;
    assert.equal(yield* execute(search), "denied");
    assert.deepEqual(calls, [
      "memory_write_page",
      "memory_read_page",
      "memory_delete_page",
      "memory_query",
    ]);
  }).pipe(Effect.provide(Layer.mergeAll(makeShared(), registry, ProviderSessions.layer))),
);
