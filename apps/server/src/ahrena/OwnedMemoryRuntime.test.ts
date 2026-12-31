// oxlint-disable-next-line effecttsgo/node-builtin-import -- Exercise a synthetic loopback listener without launching the bundled binary.
import * as NodeHttp from "node:http";
import * as NodeEvents from "node:events";
import * as Config from "effect/Config";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { it } from "@effect/vitest";
import { expect, vi } from "vite-plus/test";
import { ToolFailure } from "./OwnedMemoryRuntimeMcp.ts";
import { connectorFor } from "./OwnedMemoryRuntimeConnector.ts";
import { make, type Connector } from "./OwnedMemoryRuntime.ts";

const input = {
  directory: "/fixture/owned-memory",
  host: "127.0.0.1",
  token: Redacted.make("fixture"),
  inheritEnvironment: false,
} as const;

function fixture(platform: NodeJS.Platform = "darwin") {
  const child = Object.assign(new NodeEvents.EventEmitter(), { pid: 42, kill: vi.fn(() => true) });
  const warn = vi.fn();
  const spawn = vi.fn(
    (_file: string, _args: string[], _options: import("node:child_process").SpawnOptions) => child,
  );
  const binary = vi.fn(async () => "/private/ai-memory");
  const client = {
    callTool: vi.fn(async () => "ok"),
    sendHookBatch: vi.fn(async (_body: string, count: number, _signal: AbortSignal) =>
      Array.from({ length: count }, () => "stored" as const),
    ),
  };
  const initialize = vi.fn(async () => client);
  const connect = vi.fn(async () => ({ initialize }));
  const start = (open: Connector = connect) =>
    make({
      platform,
      binary,
      spawn,
      connect: open,
      warn,
      isAbsolute: (file) => file.startsWith("/"),
    }).start(input);
  return { child, warn, spawn, binary, client, initialize, connect, start };
}

const uiFlags = ["AI_MEMORY_ENABLE_WEB", "AI_MEMORY_ENABLE_MANAGEMENT_UI"] as const;

it.effect(
  "#775/AC-1 disables both UIs on every launch without changing the parent environment",
  () =>
    Effect.gen(function* () {
      try {
        for (const flag of uiFlags) vi.stubEnv(flag, "true");
        const f = fixture();
        for (let launch = 0; launch < 2; launch++) {
          const handle = f.start();
          yield* Effect.promise(() => Promise.resolve());
          const [, args, options] = f.spawn.mock.calls[launch]!;
          expect(args).toEqual(["serve", "--transport", "http", "--bind", "127.0.0.1:0"]);
          for (const flag of uiFlags) {
            expect(options.env?.[flag]).toBe("false");
            expect(yield* Config.String(flag)).toBe("true");
          }
          handle.requestStop();
          f.child.emit("exit", 0, null);
          yield* Deferred.await(handle.exited);
        }
      } finally {
        vi.unstubAllEnvs();
      }
    }),
);

async function checkListener(env: NodeJS.ProcessEnv) {
  // Model a helper whose defaults enable both UIs so omission also fails the test.
  const server = NodeHttp.createServer((req, res) => {
    const path = req.url ?? "/";
    if (path === "/healthz") return res.end("ok");
    if (path === "/mcp") {
      res.statusCode =
        req.headers.authorization === `Bearer ${env.AI_MEMORY_AUTH_TOKEN}` ? 200 : 401;
      return res.end();
    }
    const flag = path.startsWith("/manage") ? uiFlags[1] : uiFlags[0];
    if (env[flag] === "false") return res.writeHead(404).end();
    if (path === "/") return res.writeHead(302, { Location: "/web/login" }).end();
    return res.writeHead(200, { "Content-Type": "text/html" }).end("fixture");
  });
  server.listen(0, "127.0.0.1");
  try {
    await NodeEvents.EventEmitter.once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture address");
    const read = (path: string, authorized = false) =>
      new Promise<NodeHttp.IncomingMessage>((resolve, reject) => {
        NodeHttp.get(
          {
            host: "127.0.0.1",
            port: address.port,
            path,
            headers: {
              Accept: "text/html",
              ...(authorized ? { Authorization: `Bearer ${Redacted.value(input.token)}` } : {}),
            },
          },
          (response) => {
            response.resume();
            resolve(response);
          },
        ).on("error", reject);
      });
    expect((await read("/healthz")).statusCode).toBe(200);
    expect((await read("/mcp")).statusCode).toBe(401);
    expect((await read("/mcp", true)).statusCode).toBe(200);
    for (const path of [
      "/",
      "/web",
      "/web/login",
      "/login",
      "/manage",
      "/manage/login",
      "/web/assets/app.js",
      "/favicon.ico",
    ]) {
      const response = await read(path);
      expect(response.statusCode, path).toBe(404);
      expect(response.headers.location).toBeUndefined();
      expect(response.headers["content-type"]).toBeUndefined();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

it("#775/AC-2 keeps browser routes off a synthetic listener with health and authenticated MCP", async () => {
  const f = fixture();
  const handle = f.start();
  await Promise.resolve();
  try {
    await checkListener(f.spawn.mock.calls[0]![2].env!);
  } finally {
    handle.requestStop();
    f.child.emit("exit", 0, null);
  }
});

it.effect("cancels pending verification without a late launch", () =>
  Effect.gen(function* () {
    const f = fixture();
    const pending = Promise.withResolvers<string>();
    f.binary.mockReturnValue(pending.promise);
    const handle = f.start();
    handle.requestStop();
    pending.resolve("/private/ai-memory");
    yield* Deferred.await(handle.exited);
    expect(f.spawn).not.toHaveBeenCalled();
  }),
);

it.effect("launches privately and waits for authenticated MCP on the proven connection", () =>
  Effect.gen(function* () {
    const f = fixture();
    const pending = Promise.withResolvers<typeof f.client>();
    const initializing = Promise.withResolvers<void>();
    f.initialize.mockImplementation(() => {
      initializing.resolve();
      return pending.promise;
    });
    const handle = f.start();
    yield* Effect.promise(() => Promise.resolve());
    expect(f.spawn).toHaveBeenCalledWith(
      "/private/ai-memory",
      ["serve", "--transport", "http", "--bind", "127.0.0.1:0"],
      {
        env: {
          AI_MEMORY_ENABLE_WEB: "false",
          AI_MEMORY_ENABLE_MANAGEMENT_UI: "false",
          AI_MEMORY_DATA_DIR: input.directory,
          HOME: input.directory,
          TMPDIR: input.directory,
          AI_MEMORY_EMBEDDING_PROVIDER: "none",
          AI_MEMORY_DECAY__OBSERVATION_RETENTION_DAYS: "0",
          AI_MEMORY_RERANKER: "",
          AI_MEMORY_AUTH_TOKEN: Redacted.value(input.token),
        },
        cwd: input.directory,
        stdio: "ignore",
        windowsHide: true,
        shell: false,
      },
    );
    f.child.emit("spawn");
    yield* Effect.promise(() => initializing.promise);
    expect(f.connect).toHaveBeenCalledWith(42, expect.any(AbortSignal), expect.any(Function));
    expect(f.initialize).toHaveBeenCalledWith({
      path: "/mcp",
      token: input.token,
      redirect: "error",
      proxy: false,
    });
    expect(Deferred.isDoneUnsafe(handle.ready)).toBe(false);
    pending.resolve(f.client);
    const instance = yield* Deferred.await(handle.ready);
    expect(yield* instance.callTool("read", {})).toBe("ok");
    f.client.callTool.mockRejectedValueOnce(new Error("sensitive"));
    expect(yield* Effect.flip(Effect.asVoid(instance.callTool("read", {})))).toBe("unavailable");
    f.child.emit("exit", 1, null);
    expect(f.warn).not.toHaveBeenCalled();
    expect(yield* Effect.flip(Effect.asVoid(instance.callTool("read", {})))).toBe("unavailable");
  }),
);

it.effect(
  "withholds authorization on uncertain ownership and waits for confirmed exit after escalation",
  () =>
    Effect.gen(function* () {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const f = fixture();
        f.connect.mockRejectedValue(new Error("sensitive"));
        const handle = f.start();
        yield* Effect.promise(() => Promise.resolve());
        f.child.emit("spawn");
        expect(yield* Effect.flip(Deferred.await(handle.ready))).toBe("identity_uncertain");
        expect(f.initialize).not.toHaveBeenCalled();
        handle.requestStop();
        f.child.emit("error", new Error("signal failed"));
        vi.advanceTimersByTime(3000);
        expect(f.child.kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
        expect(Deferred.isDoneUnsafe(handle.exited)).toBe(false);
        f.child.emit("exit");
        expect(Deferred.isDoneUnsafe(handle.exited)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    }),
);

it.effect(
  "local unauthenticated /healthz cannot replace authenticated MCP on a proven connection",
  () =>
    Effect.gen(function* () {
      const f = fixture();
      f.initialize.mockRejectedValue(new Error("sensitive"));
      const handle = f.start();
      yield* Effect.promise(() => Promise.resolve());
      f.child.emit("spawn");
      expect(yield* Effect.flip(Deferred.await(handle.ready))).toBe("start_failed");
      expect(f.initialize).toHaveBeenCalledExactlyOnceWith({
        path: "/mcp",
        token: input.token,
        proxy: false,
        redirect: "error",
      });
      expect(f.child.kill).toHaveBeenCalledWith("SIGTERM");
      f.child.emit("exit");
    }),
);

it.effect("never spawns without a verified connector or with a PATH command", () =>
  Effect.gen(function* () {
    const f = fixture();
    const deps = {
      platform: "darwin" as const,
      binary: f.binary,
      warn: f.warn,
      spawn: f.spawn,
      isAbsolute: (file: string) => file.startsWith("/"),
    };
    const missing = make(deps).start(input);
    expect(yield* Effect.flip(Deferred.await(missing.ready))).toBe("runtime_unavailable");
    yield* Deferred.await(missing.exited);
    f.binary.mockResolvedValue("ai-memory");
    const relative = f.start();
    expect(yield* Effect.flip(Deferred.await(relative.ready))).toBe("runtime_unavailable");
    yield* Deferred.await(relative.exited);
    expect(f.spawn).not.toHaveBeenCalled();
  }),
);

it.effect("fails readiness on early exit code 1 and never authorizes a late proof", () =>
  Effect.gen(function* () {
    const f = fixture();
    const pending = Promise.withResolvers<{ initialize: typeof f.initialize }>();
    f.connect.mockReturnValue(pending.promise);
    const handle = f.start();
    yield* Effect.promise(() => Promise.resolve());
    f.child.emit("spawn");
    expect(f.connect).toHaveBeenCalledOnce();
    expect(Deferred.isDoneUnsafe(handle.ready)).toBe(false);
    expect(Deferred.isDoneUnsafe(handle.exited)).toBe(false);
    f.child.emit("exit", 1, null);
    expect(yield* Effect.flip(Deferred.await(handle.ready))).toBe("start_failed");
    yield* Deferred.await(handle.exited);
    pending.resolve({ initialize: f.initialize });
    yield* Effect.promise(() => pending.promise);
    expect(f.initialize).not.toHaveBeenCalled();
    expect(Deferred.isDoneUnsafe(handle.exited)).toBe(true);
    expect(f.warn).toHaveBeenCalledExactlyOnceWith({
      operation: "OwnedMemoryRuntime.start",
      stage: "before_ready",
      exitCode: 1,
    });
  }),
);

it.effect("only carries classified tool failures while the runtime is live", () =>
  Effect.gen(function* () {
    const f = fixture();
    const handle = f.start();
    yield* Effect.promise(() => Promise.resolve());
    f.child.emit("spawn");
    const client = yield* Deferred.await(handle.ready);
    for (const reason of [
      "page_not_found",
      "precondition_failed",
      "query_scope_not_found",
    ] as const) {
      f.client.callTool.mockRejectedValueOnce(new ToolFailure({ reason }));
      expect(yield* Effect.flip(Effect.asVoid(client.callTool("read", {})))).toBe(reason);
    }
    f.client.callTool.mockImplementationOnce(async () => {
      handle.requestStop();
      throw new ToolFailure({ reason: "query_scope_not_found" });
    });
    expect(yield* Effect.flip(Effect.asVoid(client.callTool("read", {})))).toBe("unavailable");
    f.child.emit("exit");
  }),
);

it.effect("reports only validated signals on early exit and ignores requested stops", () =>
  Effect.gen(function* () {
    for (const signal of ["SIGTERM", "private fixture detail"]) {
      const f = fixture();
      const handle = f.start();
      yield* Effect.promise(() => Promise.resolve());
      f.child.emit("exit", null, signal);
      yield* Deferred.await(handle.exited);
      expect(f.warn).toHaveBeenCalledExactlyOnceWith({
        operation: "OwnedMemoryRuntime.start",
        stage: "before_ready",
        ...(signal === "SIGTERM" ? { signal: "SIGTERM" } : {}),
      });
    }
    const stopped = fixture();
    const handle = stopped.start();
    yield* Effect.promise(() => Promise.resolve());
    handle.requestStop();
    stopped.child.emit("exit", null, "SIGTERM");
    yield* Deferred.await(handle.exited);
    expect(stopped.warn).not.toHaveBeenCalled();
  }),
);

it.effect("keeps Windows profile and temp files inside owned storage", () =>
  Effect.gen(function* () {
    const f = fixture("win32");
    const handle = f.start();
    yield* Effect.promise(() => Promise.resolve());
    expect(f.spawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({
        env: {
          HOME: input.directory,
          TMPDIR: input.directory,
          TEMP: input.directory,
          TMP: input.directory,
          USERPROFILE: input.directory,
          AI_MEMORY_ENABLE_WEB: "false",
          AI_MEMORY_ENABLE_MANAGEMENT_UI: "false",
          AI_MEMORY_DATA_DIR: input.directory,
          AI_MEMORY_AUTH_TOKEN: Redacted.value(input.token),
          AI_MEMORY_EMBEDDING_PROVIDER: "none",
          AI_MEMORY_DECAY__OBSERVATION_RETENTION_DAYS: "0",
          AI_MEMORY_RERANKER: "",
        },
      }),
    );
    handle.requestStop();
    f.child.emit("exit", 0, null);
  }),
);

it.effect.each(["failure", "ambiguous"] as const)(
  "warns once without native details on Windows verification %s",
  (mode) =>
    Effect.gen(function* () {
      const f = fixture("win32");
      const connect = connectorFor("win32", (buffer) => {
        if (mode === "failure") throw new Error("private fixture detail");
        buffer.writeUInt32LE(2);
        for (const offset of [4, 28]) {
          buffer.writeUInt32LE(2, offset);
          buffer.writeUInt32BE(0x7f000001, offset + 4);
          buffer.writeUInt16BE(4300, offset + 8);
          buffer.writeUInt32LE(f.child.pid, offset + 20);
        }
        return 0;
      });
      if (!connect) throw new Error("missing connector");
      const handle = f.start(connect);
      yield* Effect.promise(() => Promise.resolve());
      f.child.emit("spawn");
      expect(yield* Effect.flip(Deferred.await(handle.ready))).toBe("identity_uncertain");
      f.child.emit("exit", null, "SIGTERM");
      yield* Deferred.await(handle.exited);
      expect(f.warn).toHaveBeenCalledExactlyOnceWith({
        operation: "OwnedMemoryRuntime.verifyWindowsConnection",
        category: "identity_uncertain",
      });
    }),
);
it.effect("silently cancels Windows verification before authentication", () =>
  Effect.gen(function* () {
    const f = fixture("win32");
    const pending = Promise.withResolvers<{ initialize: typeof f.initialize }>();
    f.connect.mockReturnValue(pending.promise);
    const handle = f.start();
    yield* Effect.promise(() => Promise.resolve());
    f.child.emit("spawn");
    handle.requestStop();
    pending.resolve({ initialize: f.initialize });
    yield* Effect.promise(() => pending.promise);
    f.child.emit("exit", null, "SIGTERM");
    yield* Deferred.await(handle.exited);
    expect(f.initialize).not.toHaveBeenCalled();
    expect(f.warn).not.toHaveBeenCalled();
  }),
);

it.effect("#795/AC-1 refuses to launch local embeddings without a complete offline model", () =>
  Effect.gen(function* () {
    const f = fixture();
    const service = make({ ...f, platform: "linux", isAbsolute: () => true });
    const h = service.start({
      ...input,
      preferences: {
        localEmbeddings: true,
        semanticDedup: true,
        coldCompression: true,
        maintenance: "daily",
        observationRetentionDays: null,
      },
    });
    yield* Effect.flip(Deferred.await(h.ready));
    expect(f.spawn).not.toHaveBeenCalled();
    yield* Deferred.await(h.exited);
  }),
);

const hookItem = (key: string, prompt = "Continue.") => ({
  url: `/hook?event=user-prompt-submit&agent=claude-code&workspace=ahrena&project=app&ingest_key=${key}`,
  body: { session_id: "native-session-17", cwd: "/work/app", prompt },
});

const readyFixture = Effect.fnUntraced(function* () {
  const f = fixture();
  const handle = f.start();
  yield* Effect.promise(() => Promise.resolve());
  f.child.emit("spawn");
  const instance = yield* Deferred.await(handle.ready);
  return { f, handle, instance };
});

it.effect("#1279/AC-1 sends a hook batch through the authenticated connection", () =>
  Effect.gen(function* () {
    const { f, instance } = yield* readyFixture();
    const items = [hookItem("a"), hookItem("b")];
    expect(yield* instance.sendHookBatch(items)).toEqual(["stored", "stored"]);
    const [body, count] = f.client.sendHookBatch.mock.calls[0]!;
    expect(JSON.parse(body)).toEqual(items);
    expect(count).toBe(2);
    f.child.emit("exit");
  }),
);

it.effect("#1279/AC-3 refuses an oversized hook batch before any request is made", () =>
  Effect.gen(function* () {
    const { f, instance } = yield* readyFixture();
    const many = Array.from({ length: 257 }, (_, i) => hookItem(`key-${i}`));
    expect(yield* Effect.flip(instance.sendHookBatch(many))).toBe("batch_refused");
    const large = [hookItem("large", "x".repeat(10 * 1024 * 1024))];
    expect(yield* Effect.flip(instance.sendHookBatch(large))).toBe("batch_refused");
    expect(f.client.sendHookBatch).not.toHaveBeenCalled();
    f.child.emit("exit");
  }),
);

it.effect("#1279/AC-4 fails a hook batch as unavailable when the service is down", () =>
  Effect.gen(function* () {
    const { f, instance } = yield* readyFixture();
    f.client.sendHookBatch.mockRejectedValueOnce(new Error("sensitive"));
    expect(yield* Effect.flip(instance.sendHookBatch([hookItem("a")]))).toBe("unavailable");
    f.child.emit("exit", 1, null);
    expect(yield* Effect.flip(instance.sendHookBatch([hookItem("a")]))).toBe("unavailable");
    expect(f.client.sendHookBatch).toHaveBeenCalledOnce();
  }),
);

it.effect("#1279/AC-4 never opens hook delivery on a listener that fails the ownership proof", () =>
  Effect.gen(function* () {
    const f = fixture();
    f.connect.mockRejectedValue(new Error("sensitive"));
    const handle = f.start();
    yield* Effect.promise(() => Promise.resolve());
    f.child.emit("spawn");
    expect(yield* Effect.flip(Deferred.await(handle.ready))).toBe("identity_uncertain");
    expect(f.initialize).not.toHaveBeenCalled();
    expect(f.client.sendHookBatch).not.toHaveBeenCalled();
    f.child.emit("exit");
  }),
);
