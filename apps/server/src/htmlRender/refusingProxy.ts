import * as NodeNet from "node:net";

import * as Effect from "effect/Effect";

/**
 * A proxy that is up and refuses everything: each connection is closed on arrival, unread. A browser
 * pointed at it reaches nothing and, since the name travels to the proxy and stops there, nothing is
 * resolved. An exported page gets this instead of `publicProxy`, so it has no route out at all.
 */
export const refusingProxy = Effect.acquireRelease(
  Effect.callback<
    { readonly server: NodeNet.Server; readonly sockets: Set<NodeNet.Socket> },
    Error
  >((resume) => {
    const sockets = new Set<NodeNet.Socket>();
    const server = NodeNet.createServer((client) => {
      sockets.add(client);
      client.on("close", () => sockets.delete(client));
      client.on("error", () => client.destroy());
      client.destroy();
    });
    let listening = false;
    server.on("error", (error) => {
      if (!listening) resume(Effect.fail(error));
    });
    server.listen(0, "127.0.0.1", () => {
      listening = true;
      resume(Effect.succeed({ server, sockets }));
    });
  }),
  ({ server, sockets }) =>
    Effect.callback<void>((resume) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resume(Effect.void));
    }),
).pipe(
  Effect.map(({ server }) => {
    const address = server.address();
    return {
      port: typeof address === "object" && address !== null ? address.port : 0,
      // Nothing is ever resolved, so there is never a fake-IP host to report.
      fakeIpHosts: new Map<string, string>() as ReadonlyMap<string, string>,
    };
  }),
);
