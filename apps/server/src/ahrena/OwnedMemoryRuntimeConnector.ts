// oxlint-disable-next-line effecttsgo/node-builtin-import -- lsof reports the child's accepted socket descriptors on macOS.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- procfs socket links and network table must be sampled together.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeEvents from "node:events";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- AbortSignal cancels this native socket acquisition before an Effect client exists.
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import type { buildConnector } from "undici";
import { readWindowsChildSockets, type TcpQuery } from "../process/windowsTcpListeners.ts";
import { loadUndici } from "../outboundHttp.ts";
import { hookBatch, initializeMcp, maxBytes } from "./OwnedMemoryRuntimeMcp.ts";
import type { Connector } from "./OwnedMemoryRuntime.ts";

const host = "127.0.0.1";
interface Endpoint {
  port: number;
  peer: number;
}
type Inspect = () => Promise<Endpoint[]>;
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export function linuxSockets(table: string, links: ReadonlySet<string>): Endpoint[] {
  const rows: Endpoint[] = [];
  for (const line of table.split("\n")) {
    const [, local, remote, state, , , , , , inode] = line.trim().split(/\s+/);
    if (!inode || inode === "0" || !links.has("socket:[" + inode + "]")) continue;
    if (!local || !/^0100007F:[0-9A-F]{4}$/.test(local)) continue;
    const port = parseInt(local.slice(-4), 16);
    if (state === "0A" && remote === "00000000:0000") rows.push({ port, peer: 0 });
    if (state === "01" && remote && /^0100007F:[0-9A-F]{4}$/.test(remote))
      rows.push({ port, peer: parseInt(remote.slice(-4), 16) });
  }
  return rows;
}

export function macSockets(data: string, pid: number): Endpoint[] {
  const rows: Endpoint[] = [];
  let selected = false;
  let name = "";
  for (const line of data.split("\n")) {
    if (line.startsWith("p")) selected = line === "p" + pid;
    if (!selected) continue;
    if (line.startsWith("f")) name = "";
    if (line.startsWith("n")) name = line.slice(1);
    const match = /^127\.0\.0\.1:(\d+)(?:->127\.0\.0\.1:(\d+))?$/.exec(name);
    if (!match) continue;
    if (line === "TST=LISTEN" && !match[2]) rows.push({ port: Number(match[1]), peer: 0 });
    if (line === "TST=ESTABLISHED" && match[2])
      rows.push({ port: Number(match[1]), peer: Number(match[2]) });
  }
  return rows;
}

async function linux(pid: number, signal: AbortSignal) {
  const root = "/proc/" + pid;
  const descriptors = await NodeFSP.readdir(root + "/fd");
  if (descriptors.length > 1024) throw new Error("unavailable");
  const links = await Promise.all(
    descriptors.map((fd) => NodeFSP.readlink(root + "/fd/" + fd).catch(() => "")),
  );
  const file = await NodeFSP.open(root + "/net/tcp", "r");
  try {
    const buffer = Buffer.alloc(65536);
    const owned = new Set(links);
    const rows: Endpoint[] = [];
    let pending = "";
    for (let i = 0; i < 128; i++) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (!bytesRead) return rows;
      const chunk = pending + buffer.toString("ascii", 0, bytesRead);
      const split = chunk.lastIndexOf("\n") + 1;
      if (!split) throw new Error("unavailable");
      rows.push(...linuxSockets(chunk.slice(0, split), owned));
      pending = chunk.slice(split);
    }
    throw new Error("unavailable");
  } finally {
    await file.close();
  }
}
async function mac(pid: number, signal: AbortSignal) {
  const { stdout } = await execFile(
    "/usr/sbin/lsof",
    ["-nP", "-a", "-p", String(pid), "-i4TCP", "-Ts", "-FpfnT"],
    { env: { LC_ALL: "C" }, signal, timeout: 2000, maxBuffer: 65536 },
  ).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === 1) return { stdout: "" };
    throw new Error("unavailable");
  });
  return macSockets(stdout, pid);
}
async function waitFor<T>(
  read: () => Promise<T | undefined>,
  signal: AbortSignal,
  attempts: number,
) {
  for (let i = 0; i < attempts; i++) {
    signal.throwIfAborted();
    if (i) await NodeTimersPromises.setTimeout(100, undefined, { signal });
    const value = await read();
    signal.throwIfAborted();
    if (value !== undefined) return value;
  }
  return undefined;
}

type Peer = Pick<
  NodeNet.Socket,
  "localPort" | "remotePort" | "remoteAddress" | "localAddress" | "destroyed"
>;
export async function prove(
  socket: Peer,
  inspect: Inspect,
  signal: AbortSignal,
  attempts: number,
): Promise<boolean> {
  const found = await waitFor(
    async () => {
      const rows = await inspect();
      return rows.filter(
        (row) => row.peer === socket.localPort && row.port === socket.remotePort && row.peer > 0,
      ).length === 1
        ? true
        : undefined;
    },
    signal,
    attempts,
  );
  return (
    found === true &&
    !socket.destroyed &&
    socket.localAddress === host &&
    socket.remoteAddress === host
  );
}

export function singleSocket(
  socket: NodeNet.Socket,
  lifetime: AbortSignal,
): buildConnector.connector {
  let used = false;
  return (options, callback) => {
    if (
      used ||
      socket.destroyed ||
      lifetime.aborted ||
      options.hostname !== host ||
      options.protocol !== "http:" ||
      Number(options.port) !== socket.remotePort
    )
      return queueMicrotask(() => callback(new Error("unavailable"), null));
    used = true;
    // Undici drops a reentrant resume while its initial connect is still on the stack.
    queueMicrotask(() => {
      if (socket.destroyed || lifetime.aborted) return callback(new Error("unavailable"), null);
      callback(null, socket);
    });
  };
}

type Session = Awaited<ReturnType<Awaited<ReturnType<Connector>>["initialize"]>>;
function pin(
  socket: NodeNet.Socket,
  port: number,
  lifetime: AbortSignal,
): (token: Parameters<typeof initializeMcp>[1]) => Promise<Session> {
  const client = new (loadUndici().Client)("http://" + host + ":" + port, {
    maxResponseSize: maxBytes,
    headersTimeout: 15000,
    bodyTimeout: 15000,
    keepAliveTimeout: 600000,
    keepAliveMaxTimeout: 600000,
    connect: singleSocket(socket, lifetime),
  });
  lifetime.addEventListener(
    "abort",
    () => {
      void client.destroy().catch(() => undefined);
    },
    { once: true },
  );
  const postHook: Parameters<typeof hookBatch>[0] = async (request) => {
    const response = await client.request({
      ...request,
      path: "/hook/batch",
      method: "POST",
      idempotent: false,
    });
    const type = response.headers["content-type"];
    if (Array.isArray(type)) {
      await response.body.dump();
      throw new Error("unavailable");
    }
    return { status: response.statusCode, type, text: await response.body.text() };
  };
  return async (token: Parameters<typeof initializeMcp>[1]) => {
    const mcp = await initializeMcp(
      async (request) => {
        const response = await client.request({
          ...request,
          path: "/mcp",
          method: "POST",
          idempotent: false,
        });
        const session = response.headers["mcp-session-id"];
        const type = response.headers["content-type"];
        if (
          Array.isArray(session) ||
          Array.isArray(type) ||
          (response.statusCode !== 200 && response.statusCode !== 202)
        ) {
          await response.body.dump();
          throw new Error("unavailable");
        }
        return { status: response.statusCode, session, type, text: await response.body.text() };
      },
      token,
      lifetime,
      () => socket.destroy(),
    );
    return { callTool: mcp.callTool, sendHookBatch: hookBatch(postHook, token, lifetime) };
  };
}

export function connectorFor(platform: string, query?: TcpQuery | null): Connector | undefined {
  const windows =
    platform === "win32" && query
      ? async (pid: number) => {
          const rows = readWindowsChildSockets(query, pid);
          if (!rows) throw new Error("unavailable");
          return rows;
        }
      : undefined;
  const sample = platform === "linux" ? linux : platform === "darwin" ? mac : windows;
  if (!sample) return undefined;
  return async (pid, lifetime, onDisconnect) => {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("unavailable");
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(12000)]);
    const inspect = () => sample(pid, signal);
    const port = await waitFor(
      async () => {
        const listeners = (await inspect()).filter((row) => row.peer === 0);
        if (listeners.length > 1) throw new Error("unavailable");
        return listeners[0]?.port;
      },
      signal,
      100,
    );
    if (!port || port > 65535) throw new Error("unavailable");
    const socket = NodeNet.createConnection({
      host,
      port,
      localAddress: host,
      family: 4,
      signal: lifetime,
    });
    socket.on("error", () => socket.destroy());
    try {
      await NodeEvents.EventEmitter.once(socket, "connect", { signal });
      if (!(await prove(socket, inspect, signal, 15))) throw new Error("unavailable");
      const initialize = pin(socket, port, lifetime);
      socket.once("close", onDisconnect);
      return { initialize: ({ token }) => initialize(token) };
    } catch {
      socket.destroy();
      throw new Error("unavailable");
    }
  };
}
