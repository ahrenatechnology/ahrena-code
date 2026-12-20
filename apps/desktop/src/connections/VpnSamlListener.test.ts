// oxlint-disable effecttsgo/node-builtin-import -- the listener is a loopback socket, so the tests talk to it over real sockets
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import {
  listen,
  LOOPBACK_HOST,
  MAX_CONNECTIONS,
  VpnSamlListenError,
  type VpnSamlListener,
} from "./VpnSamlListener.ts";
import { SAML_PROTOCOL_NAMESPACE } from "./VpnSamlXml.ts";

const PAGE = "<!doctype html><title>Done</title><p>You can return to the app.</p>";
const expected = { requestId: "_req-1", relayState: null };
const saml = (id: string) =>
  `<samlp:Response xmlns:samlp="${SAML_PROTOCOL_NAMESPACE}" InResponseTo="${id}"/>`;
const base64 = (id: string) => Buffer.from(saml(id)).toString("base64");
const validBody = `SAMLResponse=${encodeURIComponent(base64("_req-1"))}`;
const FORM = "application/x-www-form-urlencoded";

interface Reply {
  readonly status: number;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: string;
}
interface Post {
  readonly method?: string;
  readonly path?: string;
  readonly host?: string;
  readonly contentType?: string | null;
  readonly body?: string;
  readonly chunked?: boolean;
}

// One request on its own connection. A connection the listener drops reads as status 0.
const send = (port: number, post: Post = {}): Effect.Effect<Reply> =>
  Effect.callback<Reply>((resume) => {
    const body = post.body ?? validBody;
    const request = NodeHttp.request({
      host: LOOPBACK_HOST,
      port,
      agent: false,
      method: post.method ?? "POST",
      path: post.path ?? "/",
      headers: {
        host: post.host ?? `${LOOPBACK_HOST}:${port}`,
        ...(post.contentType === null ? {} : { "content-type": post.contentType ?? FORM }),
        ...(post.chunked ? {} : { "content-length": Buffer.byteLength(body) }),
      },
    });
    request.on("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resume(
          Effect.succeed({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        ),
      );
    });
    request.on("error", () => resume(Effect.succeed({ status: 0, headers: {}, body: "" })));
    request.write(body);
    request.end();
    return Effect.sync(() => request.destroy());
  });

const listening = listen({ port: 0, expected, page: PAGE });

const isFree = (port: number): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    const socket = NodeNet.connect({ host: LOOPBACK_HOST, port });
    socket.once("connect", () => resume(Effect.succeed(false)));
    socket.once("error", () => resume(Effect.succeed(true)));
    return Effect.sync(() => socket.destroy());
  });

const closedByPeer = (socket: NodeNet.Socket): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    socket.once("close", () => resume(Effect.void));
    socket.on("error", () => undefined);
  });

const connect = (port: number): Effect.Effect<NodeNet.Socket> =>
  Effect.callback<NodeNet.Socket>((resume) => {
    const socket = NodeNet.connect({ host: LOOPBACK_HOST, port });
    socket.on("error", () => undefined);
    socket.once("connect", () => resume(Effect.succeed(socket)));
    return Effect.sync(() => socket.destroy());
  });

const nobodyAnswered = (listener: VpnSamlListener) =>
  Effect.gen(function* () {
    const done = yield* Deferred.make<void>();
    yield* listener.answer.pipe(
      Effect.andThen(Deferred.succeed(done, undefined)),
      Effect.forkScoped,
    );
    return done;
  });

describe("#447/AC-4 the sign-in listener", () => {
  it.live("binds exactly to the loopback address", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const listener = yield* listening;
        assert.equal(listener.host, "127.0.0.1");
        assert.isAbove(listener.port, 0);
      }),
    ),
  );

  it.live("takes the first valid post, answers it with the static page, and frees the port", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const listener = yield* Scope.provide(listening, scope);
      const reply = yield* send(listener.port);
      assert.equal(reply.status, 200);
      assert.equal(reply.body, PAGE);
      assert.equal(reply.headers["content-type"], "text/html; charset=utf-8");
      assert.equal(reply.headers["cache-control"], "no-store");
      assert.equal(reply.headers["x-content-type-options"], "nosniff");
      assert.equal(reply.headers["referrer-policy"], "no-referrer");
      assert.include(String(reply.headers["content-security-policy"]), "default-src 'none'");
      assert.equal(reply.headers["connection"], "close");
      const answer = yield* listener.answer;
      assert.equal(Redacted.value(answer), encodeURIComponent(base64("_req-1")));
      yield* Scope.close(scope, Exit.void);
      assert.isTrue(yield* isFree(listener.port));
    }),
  );

  it.live("stops accepting connections before it replies, and refuses a second post", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const listener = yield* listening;
        const replies = yield* Effect.all([send(listener.port), send(listener.port)], {
          concurrency: "unbounded",
        });
        assert.deepStrictEqual(
          replies.map((reply) => reply.status).filter((s) => s === 200),
          [200],
        );
        assert.isTrue(yield* isFree(listener.port));
        assert.equal((yield* send(listener.port)).status, 0);
      }),
    ),
  );

  it.live("refuses what is not the pending sign-in's post, and keeps waiting for it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const listener = yield* listening;
        const answered = yield* nobodyAnswered(listener);
        const refused: ReadonlyArray<readonly [Post, number]> = [
          [{ method: "GET" }, 405],
          [{ method: "PUT" }, 405],
          [{ path: "/saml" }, 404],
          [{ path: "/?a=1" }, 404],
          [{ host: "localhost" }, 400],
          [{ host: `localhost:${listener.port}` }, 400],
          [{ host: `127.0.0.1:${listener.port + 1}` }, 400],
          [{ contentType: "text/plain" }, 415],
          [{ contentType: "application/json" }, 415],
          [{ contentType: null }, 415],
          [{ chunked: true }, 411],
          [{ body: "SAMLResponse=" }, 400],
          [{ body: "nothing=here" }, 400],
          [{ body: `SAMLResponse=${encodeURIComponent(base64("_other"))}` }, 400],
          [{ body: `${validBody}&${validBody}` }, 400],
          [{ body: `${validBody}&Extra=1` }, 400],
          [{ body: `SAMLResponse=${"A".repeat(200 * 1024)}` }, 413],
        ];
        for (const [post, status] of refused) {
          const reply = yield* send(listener.port, post);
          assert.equal(reply.status, status, JSON.stringify(post).slice(0, 80));
          assert.equal(reply.body, "");
        }
        assert.isFalse(yield* Deferred.isDone(answered));
        assert.equal((yield* send(listener.port)).status, 200);
        yield* Deferred.await(answered);
      }),
    ),
  );

  it.live("refuses a post to the wrong request id with an empty body, and echoes nothing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const listener = yield* listening;
        const reply = yield* send(listener.port, {
          body: `SAMLResponse=${encodeURIComponent(base64("_reflect-me"))}&RelayState=reflect-me-too`,
        });
        assert.equal(reply.status, 400);
        assert.notInclude(JSON.stringify(reply), "reflect-me");
      }),
    ),
  );

  it.live("fails with a closed reason when the port is in use, and leaves nothing open", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const holder = yield* Effect.acquireRelease(
          Effect.callback<NodeNet.Server>((resume) => {
            const server = NodeNet.createServer();
            server.listen(0, LOOPBACK_HOST, () => resume(Effect.succeed(server)));
          }),
          (server) => Effect.sync(() => server.close()),
        );
        const port = (holder.address() as NodeNet.AddressInfo).port;
        const failure = yield* listen({ port, expected, page: PAGE }).pipe(Effect.flip);
        assert.instanceOf(failure, VpnSamlListenError);
        assert.equal(failure.reason, "port-busy");
        assert.notInclude(failure.message, String(port));
      }),
    ),
  );

  it.live("destroys every open connection when its scope closes, and frees the port", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const listener = yield* Scope.provide(listening, scope);
      const idle = yield* connect(listener.port);
      const gone = closedByPeer(idle);
      yield* Scope.close(scope, Exit.void);
      yield* gone;
      assert.isTrue(yield* isFree(listener.port));
    }),
  );

  it.live("drops a connection past the cap", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const listener = yield* listening;
        const held = yield* Effect.all(
          Array.from({ length: MAX_CONNECTIONS }, () => connect(listener.port)),
        );
        assert.equal(held.length, MAX_CONNECTIONS);
        const extra = yield* connect(listener.port);
        yield* closedByPeer(extra);
        held.forEach((socket) => socket.destroy());
      }),
    ),
  );

  it.live("closes a connection that stays silent", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const listener = yield* listen({ port: 0, expected, page: PAGE, idleMillis: 50 });
        const silent = yield* connect(listener.port);
        yield* closedByPeer(silent);
        assert.equal((yield* send(listener.port)).status, 200);
      }),
    ),
  );
});

describe("#447/AC-5 a refused answer leaves a trace", () => {
  it.live("logs each closed reason once per sign-in, and nothing from the request", () => {
    const logged: string[] = [];
    const logger = Logger.make(({ message }) => {
      logged.push(JSON.stringify(message));
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const listener = yield* listen({
          port: 0,
          expected: { requestId: "_req-1", relayState: "relay-1" },
          page: PAGE,
        });
        const refused = [
          "nothing=here&reflect-me-form=1",
          `SAMLResponse=${encodeURIComponent(base64("_req-1"))}&RelayState=reflect-me-relay`,
          `SAMLResponse=${encodeURIComponent(base64("_reflect-me-id"))}&RelayState=relay-1`,
        ];
        for (const body of [...refused, ...refused]) {
          assert.equal((yield* send(listener.port, { body })).status, 400);
        }
        const reasons = logged.map((line) => /"reason":"([a-z_]+)"/.exec(line)?.[1]);
        assert.deepStrictEqual(reasons, [
          "malformed_form",
          "relay_state_mismatch",
          "not_the_pending_request",
        ]);
        const everything = logged.join("\n");
        for (const text of ["reflect-me", "relay-1", base64("_req-1"), "SAMLResponse"]) {
          assert.notInclude(everything, text);
        }
      }),
    ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
  });
});
