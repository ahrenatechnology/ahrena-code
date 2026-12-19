import * as NodeNet from "node:net"; // @effect-diagnostics nodeBuiltinImport:off - the probe is tested against real loopback sockets
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { makeSsmPortProbe } from "./SsmPortProbe.ts";

const listen = (onConnection: (socket: NodeNet.Socket) => void) =>
  Effect.acquireRelease(
    Effect.callback<NodeNet.Server>((resume) => {
      const server = NodeNet.createServer(onConnection);
      server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
    }),
    (server) => Effect.sync(() => server.close()),
  );
const portOf = (server: NodeNet.Server): number => {
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
};
const probe = makeSsmPortProbe({ holderOf: () => Effect.succeed("node") });

describe("#444/AC-4 the probe of a forwarded local port", () => {
  it.live("#444/AC-4 a listener that keeps the connection open responds", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const server = yield* listen(() => undefined);
        const outcome = yield* probe.probe(portOf(server), true);
        assert.deepEqual(outcome, { probe: "responding", holder: null });
      }),
    ),
  );

  it.live("#444/AC-4 a listener that closes at once is the far side not answering", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const server = yield* listen((socket) => socket.destroy());
        const outcome = yield* probe.probe(portOf(server), true);
        assert.deepEqual(outcome, { probe: "unanswered", holder: null });
      }),
    ),
  );

  it.live("#444/AC-4 a listener while this app owns no tunnel is another process, by name", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const server = yield* listen(() => undefined);
        const outcome = yield* probe.probe(portOf(server), false);
        assert.deepEqual(outcome, { probe: "busy", holder: "node" });
      }),
    ),
  );

  it.live("#444/AC-4 a port nobody listens on is outside the tunnel", () =>
    Effect.gen(function* () {
      const port = yield* probe.freePort;
      const outcome = yield* probe.probe(port, true);
      assert.deepEqual(outcome, { probe: "outside", holder: null });
    }),
  );

  it.live("#444/AC-6 a free port is a loopback port nobody holds", () =>
    Effect.gen(function* () {
      const port = yield* probe.freePort;
      assert.isAbove(port, 1023);
    }),
  );
});
