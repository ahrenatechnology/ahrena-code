// oxlint-disable effecttsgo/node-builtin-import -- the agent listens on a real Unix socket in a temporary directory
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import { askAgent } from "./SsmProxyClient.ts";
import {
  decodeResponseLine,
  encodeRequestLine,
  type SsmProxyRequest,
  type SsmProxyResponse,
} from "./SsmProxyProtocol.ts";
import { serveSsmProxyAgent } from "./SsmProxyAgent.ts";

const uid = process.getuid?.() ?? 0;
const request: SsmProxyRequest = {
  v: 1,
  sessionId: "acme",
  region: "sa-east-1",
  targetId: "i-0123456789abcdef0",
  port: 22,
};
const granted: SsmProxyResponse = {
  ok: true,
  session: { SessionId: "s-1", TokenValue: "token-value", StreamUrl: "wss://ssm.example/x" },
};

let root = "";
beforeEach(() => {
  root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ssm-agent-"));
});
afterEach(() => {
  NodeFS.rmSync(root, { recursive: true, force: true });
});

const locate = () => {
  const directory = NodePath.join(root, "run");
  return { directory, socketPath: NodePath.join(directory, "ssm-proxy.sock") };
};

const ask = (socketPath: string, line: string) =>
  Effect.promise(() => askAgent(socketPath, line)).pipe(
    Effect.map((answer) => (answer.kind === "line" ? decodeResponseLine(answer.line) : null)),
  );

describe("#444/AC-7 the app side of the ssm-proxy socket", () => {
  it.live("#444/AC-7 relays one request to the grant and writes back its answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const seen: SsmProxyRequest[] = [];
        const place = locate();
        yield* serveSsmProxyAgent({
          ...place,
          uid,
          grant: (asked) => Effect.sync(() => (seen.push(asked), granted)),
        });
        assert.deepEqual(yield* ask(place.socketPath, encodeRequestLine(request)), granted);
        assert.deepEqual(seen, [request]);
      }),
    ),
  );

  it.live(
    "#444/AC-7 answers bad-request, without calling the grant, to a line that is not a request",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let calls = 0;
          const place = locate();
          yield* serveSsmProxyAgent({
            ...place,
            uid,
            grant: () => Effect.sync(() => (calls++, granted)),
          });
          const garbage = yield* ask(place.socketPath, "not json\n");
          const extra = yield* ask(
            place.socketPath,
            `${JSON.stringify({ ...request, extra: true })}\n`,
          );
          assert.deepEqual(garbage, { ok: false, reason: "bad-request" });
          assert.deepEqual(extra, { ok: false, reason: "bad-request" });
          assert.equal(calls, 0);
        }),
      ),
  );

  it.live("#444/AC-7 keeps the directory at 0700 and the socket at 0600", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const place = locate();
        yield* serveSsmProxyAgent({ ...place, uid, grant: () => Effect.succeed(granted) });
        assert.equal(NodeFS.statSync(place.directory).mode & 0o777, 0o700);
        assert.equal(NodeFS.statSync(place.socketPath).mode & 0o777, 0o600);
      }),
    ),
  );

  it.live("#444/AC-7 removes the socket when the scope closes", () =>
    Effect.gen(function* () {
      const place = locate();
      const scope = yield* Scope.make();
      yield* serveSsmProxyAgent({ ...place, uid, grant: () => Effect.succeed(granted) }).pipe(
        Scope.provide(scope),
      );
      assert.isTrue(NodeFS.existsSync(place.socketPath));
      yield* Scope.close(scope, Exit.void);
      assert.isFalse(NodeFS.existsSync(place.socketPath));
    }),
  );

  it.live("#444/AC-7 replaces a stale socket file and refuses to take over a live one", () =>
    Effect.gen(function* () {
      const place = locate();
      NodeFS.mkdirSync(place.directory, { mode: 0o700 });
      NodeFS.writeFileSync(place.socketPath, "");
      const first = yield* Scope.make();
      const serving = yield* serveSsmProxyAgent({
        ...place,
        uid,
        grant: () => Effect.succeed(granted),
      }).pipe(Scope.provide(first));
      assert.equal(serving, "ok");
      assert.deepEqual(yield* ask(place.socketPath, encodeRequestLine(request)), granted);
      const second = yield* Scope.make();
      const again = yield* serveSsmProxyAgent({
        ...place,
        uid,
        grant: () => Effect.succeed({ ok: false, reason: "failed" }),
      }).pipe(Scope.provide(second));
      assert.equal(again, "already-served");
      assert.deepEqual(yield* ask(place.socketPath, encodeRequestLine(request)), granted);
      yield* Scope.close(second, Exit.void);
      yield* Scope.close(first, Exit.void);
    }),
  );

  it.live("#444/AC-7 does not serve from a directory another user owns", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const place = locate();
        const serving = yield* serveSsmProxyAgent({
          ...place,
          uid: uid + 1,
          grant: () => Effect.succeed(granted),
        });
        assert.equal(serving, "wrong-owner");
        assert.isFalse(NodeFS.existsSync(place.socketPath));
      }),
    ),
  );
});
