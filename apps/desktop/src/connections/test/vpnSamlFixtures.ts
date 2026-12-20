// oxlint-disable effecttsgo/node-builtin-import -- the sign-in listens on a loopback socket, so the tests talk to real sockets
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeZlib from "node:zlib";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { SAML_PROTOCOL_NAMESPACE } from "../VpnSamlXml.ts";

// What a browser, an identity provider and a free port look like to the sign-in tests.
export const HOST = "127.0.0.1";
export const REQUEST_ID = "_aws-request-1";
export const RELAY_STATE = "relay-state-for-test";
const authnRequest = `<samlp:AuthnRequest xmlns:samlp="${SAML_PROTOCOL_NAMESPACE}" ID="${REQUEST_ID}"/>`;
export const SAML_REQUEST = NodeZlib.deflateRawSync(authnRequest).toString("base64");
export const IDP_URL = `https://portal.sso.example.com/saml/assertion/abc?SAMLRequest=${encodeURIComponent(SAML_REQUEST)}&RelayState=${RELAY_STATE}`;
const responseXml = (padding = 0) =>
  `<samlp:Response xmlns:samlp="${SAML_PROTOCOL_NAMESPACE}" InResponseTo="${REQUEST_ID}"><a>${"x".repeat(padding)}</a></samlp:Response>`;
export const answerBase64 = (padding = 0): string =>
  Buffer.from(responseXml(padding)).toString("base64");
export const formFor = (padding = 0, relayState = RELAY_STATE): string =>
  `SAMLResponse=${encodeURIComponent(answerBase64(padding))}&RelayState=${relayState}`;

export const freePort = Effect.callback<number>((resume) => {
  const server = NodeNet.createServer();
  server.listen({ host: HOST, port: 0 }, () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    server.close(() => resume(Effect.succeed(port)));
  });
});

export const isFree = (port: number): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    const socket = NodeNet.connect({ host: HOST, port });
    socket.once("connect", () => resume(Effect.succeed(false)));
    socket.once("error", () => resume(Effect.succeed(true)));
    return Effect.sync(() => socket.destroy());
  });

export interface Reply {
  readonly status: number;
  readonly body: string;
}
export const post = (port: number, body: string): Effect.Effect<Reply> =>
  Effect.callback<Reply>((resume) => {
    const request = NodeHttp.request({
      host: HOST,
      port,
      agent: false,
      method: "POST",
      path: "/",
      headers: {
        host: `${HOST}:${port}`,
        "content-type": "application/x-www-form-urlencoded",
        "content-length": Buffer.byteLength(body),
      },
    });
    request.on("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resume(
          Effect.succeed({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        ),
      );
    });
    request.on("error", () => resume(Effect.succeed({ status: 0, body: "" })));
    request.end(body);
    return Effect.sync(() => request.destroy());
  });

/** Takes the port for the length of the scope, as another program would. */
export const holdPort = (port: number): Effect.Effect<NodeNet.Server, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.callback<NodeNet.Server>((resume) => {
      const holder = NodeNet.createServer();
      holder.listen({ host: HOST, port }, () => resume(Effect.succeed(holder)));
    }),
    (holder) => Effect.callback<void>((resume) => void holder.close(() => resume(Effect.void))),
  );
