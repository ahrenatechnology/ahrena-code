import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeNet from "node:net";

import { refusingProxy } from "./refusingProxy.ts";

// A SOCKS5 greeting, then a CONNECT for a name on port 443, as a browser sends them.
const attempt = (port: number, host: string) =>
  Effect.callback<Buffer>((resume) => {
    const chunks: Array<Buffer> = [];
    const socket = NodeNet.connect({ host: "127.0.0.1", port });
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("connect", () => {
      socket.write(Buffer.from([5, 1, 0]));
      socket.write(
        Buffer.concat([
          Buffer.from([5, 1, 0, 3, host.length]),
          Buffer.from(host, "latin1"),
          Buffer.from([0x01, 0xbb]),
        ]),
      );
    });
    socket.on("close", () => resume(Effect.succeed(Buffer.concat(chunks))));
    socket.on("error", () => socket.destroy());
    return Effect.sync(() => socket.destroy());
  });

describe("refusingProxy", () => {
  it.live("#501/AC-5 closes every connection without a reply, whatever name is asked for", () =>
    Effect.gen(function* () {
      const proxy = yield* refusingProxy;
      expect(proxy.port).toBeGreaterThan(0);

      for (const host of ["leaked-data-7f3a.attacker.example", "203.0.113.9", "localhost"]) {
        // Not even a SOCKS reply: the browser sees a proxy that is down.
        expect((yield* attempt(proxy.port, host)).byteLength, host).toBe(0);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("stops listening when its scope closes", () =>
    Effect.gen(function* () {
      const port = yield* Effect.scoped(refusingProxy.pipe(Effect.map((proxy) => proxy.port)));
      const reachable = yield* Effect.callback<boolean>((resume) => {
        const socket = NodeNet.connect({ host: "127.0.0.1", port });
        socket.on("connect", () => {
          socket.destroy();
          resume(Effect.succeed(true));
        });
        socket.on("error", () => resume(Effect.succeed(false)));
      });
      expect(reachable).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
