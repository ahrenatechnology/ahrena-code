import * as NodeFS from "node:fs"; // @effect-diagnostics nodeBuiltinImport:off - removes the stale socket file and tightens the one it made
import * as NodeNet from "node:net"; // @effect-diagnostics nodeBuiltinImport:off - the agent listens on a Unix socket
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";

import {
  MAX_LINE_BYTES,
  decodeRequestLine,
  encodeResponseLine,
  type SsmProxyRequest,
  type SsmProxyResponse,
} from "./SsmProxyProtocol.ts";
import { prepareDirectory } from "./SsmProxySocket.ts";

/** A peer that sends no line within this time is dropped. */
const READ_TIMEOUT_MS = 5_000;

const REFUSED_BAD_REQUEST: SsmProxyResponse = { ok: false, reason: "bad-request" };
const REFUSED_FAILED: SsmProxyResponse = { ok: false, reason: "failed" };

export interface SsmProxyAgentOptions {
  readonly directory: string;
  readonly socketPath: string;
  readonly uid: number;
  readonly grant: (request: SsmProxyRequest) => Effect.Effect<SsmProxyResponse>;
}

/** True when something answers on the socket: a stale file left by a crash does not. */
const isLive = (socketPath: string): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = NodeNet.createConnection(socketPath);
    probe.on("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.on("error", () => resolve(false));
  });

const listen = (server: NodeNet.Server, socketPath: string): Promise<boolean> =>
  new Promise((resolve) => {
    server.once("error", () => resolve(false));
    server.listen(socketPath, () => resolve(true));
  });

/**
 * Serves the ssm-proxy command from this app, for as long as the scope lives. The socket sits in
 * a directory only this user can enter, and the agent never writes a request or a reply to a log.
 * Returns false, serving nothing, when the directory is unsafe or another app already answers.
 */
export const serveSsmProxyAgent = Effect.fn("serveSsmProxyAgent")(function* (
  options: SsmProxyAgentOptions,
) {
  if (prepareDirectory(options.directory, options.uid) !== "ok") return false;
  if (yield* Effect.promise(() => isLive(options.socketPath))) return false;
  NodeFS.rmSync(options.socketPath, { force: true });
  const run = Effect.runPromiseWith(yield* Effect.context<never>());

  const server = NodeNet.createServer((socket) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let handled = false;
    const aborted = new AbortController();
    const reply = (response: SsmProxyResponse) => {
      if (!socket.destroyed) socket.end(encodeResponseLine(response));
    };
    socket.setTimeout(READ_TIMEOUT_MS, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("close", () => aborted.abort());
    socket.on("data", (chunk: Buffer) => {
      if (handled) return;
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_LINE_BYTES) {
        handled = true;
        return reply(REFUSED_BAD_REQUEST);
      }
      const text = Buffer.concat(chunks).toString("utf8");
      const end = text.indexOf("\n");
      if (end < 0) return;
      handled = true;
      socket.setTimeout(0);
      const parsed = decodeRequestLine(text.slice(0, end));
      if (parsed === null) return reply(REFUSED_BAD_REQUEST);
      run(options.grant(parsed).pipe(Effect.catchCause(() => Effect.succeed(REFUSED_FAILED))), {
        signal: aborted.signal,
      }).then(reply, () => undefined);
    });
  });

  const listening = yield* Effect.promise(() => listen(server, options.socketPath));
  if (!listening) return false;
  NodeFS.chmodSync(options.socketPath, 0o600);
  yield* Scope.addFinalizer(
    yield* Scope.Scope,
    Effect.sync(() => {
      server.close();
      NodeFS.rmSync(options.socketPath, { force: true });
    }),
  );
  return true;
});
