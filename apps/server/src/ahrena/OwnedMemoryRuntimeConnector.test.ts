// oxlint-disable-next-line effecttsgo/node-builtin-import -- Exercise the raw HTTP connection already opened by the connector.
import * as NodeHttp from "node:http";
import * as NodeEvents from "node:events";
import * as Redacted from "effect/Redacted";
import { it, expect, vi } from "vite-plus/test";
import * as NodeNet from "node:net";
import {
  linuxSockets,
  macSockets,
  connectorFor,
  prove,
  singleSocket,
} from "./OwnedMemoryRuntimeConnector.ts";

const listener = { port: 4300, peer: 0 };
const accepted = { port: 4300, peer: 50000 };
it("Linux matches only loopback TCP sockets held by the child", () => {
  const tcp = [
    "0: 0100007F:10CC 00000000:0000 0A 0 0 0 1000 0 123",
    "1: 0100007F:10CC 0100007F:C350 01 0 0 0 1000 0 456",
    "2: 0100007F:10CC 0100007F:C351 01 0 0 0 1000 0 789",
    "3: 00000000:10CC 00000000:0000 0A 0 0 0 1000 0 123",
  ].join("\n");
  expect(linuxSockets(tcp, new Set(["socket:[123]", "socket:[456]"]))).toEqual([
    listener,
    accepted,
  ]);
});
it("macOS matches only the child's numeric IPv4 endpoints and TCP state", () => {
  const data =
    "p42\nf3\nn127.0.0.1:4300\nTST=LISTEN\nf4\nn127.0.0.1:4300->127.0.0.1:50000\nTST=ESTABLISHED\np43\nf4\nn127.0.0.1:4300->127.0.0.1:50001\nTST=ESTABLISHED\n";
  expect(macSockets(data, 42)).toEqual([listener, accepted]);
});
it("Windows requires the native table binding and rejects a cancelled sample", async () => {
  expect(connectorFor("win32", null)).toBeUndefined();
  const lifetime = new AbortController();
  const query = vi.fn(() => {
    lifetime.abort();
    return 0;
  });
  const connect = connectorFor("win32", query);
  if (!connect) throw new Error("missing connector");
  await expect(connect(42, lifetime.signal, vi.fn())).rejects.toThrow();
  expect(query).toHaveBeenCalledOnce();
});
it("requires both ports on the child's established connection before handing off the socket", async () => {
  const signal = new AbortController().signal;
  const inspect = vi.fn(async () => [listener, { port: 4300, peer: 50001 }]);
  const socket = {
    localPort: 50000,
    remotePort: 4300,
    localAddress: "127.0.0.1",
    remoteAddress: "127.0.0.1",
    destroyed: false,
  };
  expect(await prove(socket, inspect, signal, 1)).toBe(false);
  inspect.mockResolvedValue([listener, accepted]);
  expect(await prove(socket, inspect, signal, 1)).toBe(true);
  expect(await prove({ ...socket, destroyed: true }, inspect, signal, 1)).toBe(false);
  inspect.mockResolvedValue([listener, accepted, accepted]);
  expect(await prove(socket, inspect, signal, 1)).toBe(false);
  const controller = new AbortController();
  inspect.mockImplementation(async () => {
    controller.abort();
    return [listener, accepted];
  });
  await expect(prove(socket, inspect, controller.signal, 1)).rejects.toThrow();
});

it("hands the proven socket to HTTP once and refuses reconnects", async () => {
  const socket = new NodeNet.Socket();
  Object.defineProperty(socket, "remotePort", { value: 4300 });
  try {
    const connect = singleSocket(socket, new AbortController().signal);
    const callback = vi.fn();
    connect({ hostname: "127.0.0.1", protocol: "http:", port: "4300" }, callback);
    expect(callback).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(callback).toHaveBeenCalledWith(null, socket);
    callback.mockClear();
    connect({ hostname: "127.0.0.1", protocol: "http:", port: "4300" }, callback);
    await Promise.resolve();
    expect(callback).toHaveBeenCalledExactlyOnceWith(expect.any(Error), null);
  } finally {
    socket.destroy();
  }
});

function windowsConnector(connections: ReadonlySet<NodeNet.Socket>, port: number) {
  return connectorFor("win32", (buffer, size, family, kind) => {
    if (family !== 2 || kind !== 5) return 87;
    const peer = connections.values().next().value?.remotePort;
    buffer.writeUInt32LE(peer ? 2 : 1);
    size.writeUInt32LE(peer ? 52 : 28);
    buffer.writeUInt32LE(2, 4);
    buffer.writeUInt32BE(0x7f000001, 8);
    buffer.writeUInt16BE(port, 12);
    buffer.writeUInt32LE(42, 24);
    if (peer) {
      buffer.writeUInt32LE(5, 28);
      buffer.writeUInt32BE(0x7f000001, 32);
      buffer.writeUInt16BE(port, 36);
      buffer.writeUInt32BE(0x7f000001, 40);
      buffer.writeUInt16BE(peer, 44);
      buffer.writeUInt32LE(42, 48);
    }
    return 0;
  });
}

const initialized = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  result: {
    protocolVersion: "2025-06-18",
    serverInfo: { name: "fixture", version: "1" },
    capabilities: { tools: {} },
  },
});

it("sends MCP over the preconnected loopback socket and cancels without reconnecting", async () => {
  const connections = new Set<NodeNet.Socket>();
  const received = Promise.withResolvers<void>();
  const requests: string[] = [];
  const server = NodeHttp.createServer((req, res) => {
    req.resume();
    requests.push(req.url ?? "");
    if (req.headers.authorization !== "Bearer fixture") {
      res.writeHead(401).end();
      return;
    }
    if (requests.length === 1) {
      res.writeHead(200, { "content-type": "application/json" }).end(initialized);
    } else if (requests.length === 2) res.writeHead(202).end();
    else received.resolve();
  });
  server.on("connection", (socket) => connections.add(socket));
  server.listen(0, "127.0.0.1");
  await NodeEvents.EventEmitter.once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing listener");
  const lifetime = new AbortController();
  const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(2500)]);
  const connect = windowsConnector(connections, address.port);
  try {
    if (!connect) throw new Error("missing connector");
    const connection = await connect(42, signal, () => lifetime.abort());
    const client = await connection.initialize({
      token: Redacted.make("fixture"),
      path: "/mcp",
      redirect: "error",
      proxy: false,
    });
    const cancel = new AbortController();
    const call = client.callTool("read", {}, cancel.signal);
    const rejected = expect(call).rejects.toThrow();
    await Promise.race([received.promise, call]);
    cancel.abort();
    await rejected;
    await expect(client.callTool("read", {}, signal)).rejects.toThrow();
    expect(requests).toEqual(["/mcp", "/mcp", "/mcp"]);
    expect(connections.size).toBe(1);
  } finally {
    lifetime.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("#1279/AC-1 sends a hook batch on the proven MCP socket with the same token", async () => {
  const connections = new Set<NodeNet.Socket>();
  const requests: Array<{ url: string; authorization?: string | undefined; body: string }> = [];
  const server = NodeHttp.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += String(chunk);
    requests.push({ url: req.url ?? "", authorization: req.headers.authorization, body });
    if (req.headers.authorization !== "Bearer fixture") return res.writeHead(401).end();
    if (req.url === "/hook/batch")
      return res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ accepted: 1, results: [{ index: 0, outcome: "stored" }] }));
    if (requests.length === 1)
      return res.writeHead(200, { "content-type": "application/json" }).end(initialized);
    res.writeHead(202).end();
  });
  server.on("connection", (socket) => connections.add(socket));
  server.listen(0, "127.0.0.1");
  await NodeEvents.EventEmitter.once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing listener");
  const lifetime = new AbortController();
  const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(2500)]);
  try {
    const connect = windowsConnector(connections, address.port);
    if (!connect) throw new Error("missing connector");
    const connection = await connect(42, signal, () => lifetime.abort());
    const client = await connection.initialize({
      token: Redacted.make("fixture"),
      path: "/mcp",
      redirect: "error",
      proxy: false,
    });
    const item = { url: "/hook?event=session-start&ingest_key=k1", body: { session_id: "s1" } };
    expect(await client.sendHookBatch(JSON.stringify([item]), 1, signal)).toEqual(["stored"]);
    expect(requests.map(({ url, authorization }) => [url, authorization])).toEqual([
      ["/mcp", "Bearer fixture"],
      ["/mcp", "Bearer fixture"],
      ["/hook/batch", "Bearer fixture"],
    ]);
    expect(JSON.parse(requests[2]!.body)).toEqual([item]);
    expect(connections.size).toBe(1);
  } finally {
    lifetime.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
