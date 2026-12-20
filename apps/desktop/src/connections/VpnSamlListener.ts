// oxlint-disable effecttsgo/node-builtin-import -- the sign-in answer arrives on a loopback socket; Node's http server gives the header, body and socket limits this needs
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { MAX_FORM_BYTES, readSignInAnswer, type SignInRefusal } from "./VpnSamlResponse.ts";

export const LOOPBACK_HOST = "127.0.0.1";
/** A browser opens one or two connections; the rest are somebody else's. */
export const MAX_CONNECTIONS = 8;
const DEFAULT_IDLE_MILLIS = 10_000;
const MAX_HEADER_BYTES = 8 * 1024;
const FORM_CONTENT_TYPE = /^application\/x-www-form-urlencoded(?:; ?charset=utf-8)?$/i;
const REPLY_FLUSH_GRACE = "1 second";

export class VpnSamlListenError extends Schema.TaggedError<VpnSamlListenError>()(
  "VpnSamlListenError",
  { reason: Schema.Literals(["port-busy", "unavailable"]) },
) {
  override get message() {
    return "The sign-in listener could not start.";
  }
}

export interface VpnSamlListenerOptions {
  /** Production fixes this; a test asks for a free one with 0. */
  readonly port: number;
  readonly expected: { readonly requestId: string; readonly relayState: string | null };
  /** The text shown to the person once the answer is in: static, never built from the request. */
  readonly page: string;
  readonly idleMillis?: number;
}

export interface VpnSamlListener {
  readonly host: typeof LOOPBACK_HOST;
  readonly port: number;
  /** The first valid post for the pending sign-in. */
  readonly answer: Effect.Effect<Redacted.Redacted<string>>;
}

const HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  connection: "close",
} as const;

// A refusal says nothing about why: not even the request's own text comes back.
const refuse = (response: NodeHttp.ServerResponse, status: number) => {
  const allow = status === 405 ? { allow: "POST" } : {};
  response.writeHead(status, { ...HEADERS, ...allow, "content-length": 0 }).end();
};

// The status to refuse with, read from the head of a request alone, or null to read its body.
function problemWith(request: NodeHttp.IncomingMessage, port: number): number | null {
  if (request.method !== "POST") return 405;
  if (request.url !== "/") return 404;
  if (request.headers.host !== `${LOOPBACK_HOST}:${port}`) return 400;
  if (!FORM_CONTENT_TYPE.test(request.headers["content-type"] ?? "")) return 415;
  const length = request.headers["content-length"];
  if (length === undefined || request.headers["transfer-encoding"] !== undefined) return 411;
  if (!/^[0-9]{1,9}$/.test(length)) return 400;
  return Number(length) > MAX_FORM_BYTES ? 413 : null;
}

function readBody(request: NodeHttp.IncomingMessage, done: (body: Buffer | null) => void) {
  const chunks: Buffer[] = [];
  let size = 0;
  request.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size <= MAX_FORM_BYTES) chunks.push(chunk);
  });
  request.on("end", () => done(size <= MAX_FORM_BYTES ? Buffer.concat(chunks) : null));
  request.on("error", () => done(null));
}

function utf8(body: Buffer | null): string | null {
  try {
    return body === null ? null : new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return null;
  }
}

const bind = (server: NodeHttp.Server, port: number) =>
  Effect.callback<void, VpnSamlListenError>((resume) => {
    const failed = (error: NodeJS.ErrnoException) =>
      resume(
        Effect.fail(
          new VpnSamlListenError({
            reason: error.code === "EADDRINUSE" ? "port-busy" : "unavailable",
          }),
        ),
      );
    server.once("error", failed);
    server.listen({ host: LOOPBACK_HOST, port, exclusive: true }, () => {
      server.off("error", failed);
      resume(Effect.void);
    });
  });

// Stops listening at once, drops every connection and waits until the port is free.
const shutDown = (server: NodeHttp.Server) =>
  Effect.callback<void>((resume) => {
    server.close(() => resume(Effect.void));
    server.closeAllConnections();
  });

/**
 * Listens on the loopback address for the one post that answers the pending sign-in. It accepts
 * the first valid one, stops accepting before it replies, and refuses everything else without
 * ending the wait. The listener, and every connection, lives as long as the scope.
 */
export const listen = Effect.fn("VpnSamlListener.listen")(function* (
  options: VpnSamlListenerOptions,
): Effect.fn.Return<VpnSamlListener, VpnSamlListenError, Scope.Scope> {
  const answered = Deferred.makeUnsafe<Redacted.Redacted<string>>();
  const replied = Deferred.makeUnsafe<void>();
  const idleMillis = options.idleMillis ?? DEFAULT_IDLE_MILLIS;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const warned = new Set<SignInRefusal>();
  let port = options.port;
  let accepted = false;

  // A page can post over and over: each reason is logged once per sign-in, and only the reason.
  const warnOnce = (reason: SignInRefusal) => {
    if (warned.has(reason)) return;
    warned.add(reason);
    runFork(Effect.logWarning("The sign-in listener refused a post.", { reason }));
  };

  const accept = (response: NodeHttp.ServerResponse, answer: Redacted.Redacted<string>) => {
    accepted = true;
    server.close();
    Deferred.doneUnsafe(answered, Effect.succeed(answer));
    response.once("close", () => Deferred.doneUnsafe(replied, Effect.void));
    response
      .writeHead(200, {
        ...HEADERS,
        "content-type": "text/html; charset=utf-8",
        "content-length": Buffer.byteLength(options.page),
      })
      .end(options.page);
  };
  const onBody = (response: NodeHttp.ServerResponse, body: Buffer | null) => {
    const form = utf8(body);
    const answer =
      form === null
        ? Result.fail("malformed_form" as const)
        : readSignInAnswer(form, options.expected);
    if (accepted) return refuse(response, 409);
    if (Result.isFailure(answer)) {
      warnOnce(answer.failure);
      return refuse(response, 400);
    }
    accept(response, answer.success);
  };
  const server = NodeHttp.createServer(
    { maxHeaderSize: MAX_HEADER_BYTES, headersTimeout: idleMillis, requestTimeout: idleMillis },
    (request, response) => {
      const problem = accepted ? 409 : problemWith(request, port);
      if (problem !== null) return refuse(response, problem);
      readBody(request, (body) => onBody(response, body));
    },
  );
  server.maxConnections = MAX_CONNECTIONS;
  server.on("connection", (socket: NodeNet.Socket) => {
    socket.setTimeout(idleMillis, () => socket.destroy());
    socket.on("error", () => undefined);
  });
  server.on("error", () => undefined);

  yield* Effect.acquireRelease(bind(server, options.port), () =>
    Effect.gen(function* () {
      server.close();
      if (accepted) {
        yield* Deferred.await(replied).pipe(Effect.timeoutOption(REPLY_FLUSH_GRACE));
      }
      yield* shutDown(server);
    }),
  );
  const address = server.address();
  port = typeof address === "object" && address !== null ? address.port : options.port;
  return { host: LOOPBACK_HOST, port, answer: Deferred.await(answered) };
});
