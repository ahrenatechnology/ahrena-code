import { RemoteEnvironmentAuthorization } from "@t3tools/client-runtime/authorization";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import type {
  makeEnvironmentHttpApiGroupClient,
  makeEnvironmentHttpApiUrlBuilder,
} from "@t3tools/client-runtime/rpc";
import { executeAuthenticatedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { type AgentAvatarName, type AutoIconErrorReason, AutoIconError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";

const isAutoIconError = Schema.is(AutoIconError);

/** What the Auto icon row shows for a failed call: a typed reason, or a generic failure. */
export type AutoIconFailure = AutoIconErrorReason | "failed";

/** Keeps only the typed reason; the call's own text never reaches the screen. */
export function autoIconFailure(error: unknown): AutoIconFailure {
  return isAutoIconError(error) ? error.reason : "failed";
}

type AutoIconClient = Effect.Success<
  ReturnType<typeof makeEnvironmentHttpApiGroupClient<"autoIcon">>
>;
type AutoIconUrls = ReturnType<typeof makeEnvironmentHttpApiUrlBuilder>["autoIcon"];
type AutoIconHeaders = { readonly authorization?: string; readonly dpop?: string };

function send<A, E>(
  prepared: PreparedConnection,
  method: "GET" | "POST",
  url: (urls: AutoIconUrls) => string,
  request: (input: {
    readonly client: AutoIconClient;
    readonly headers: AutoIconHeaders;
  }) => Effect.Effect<A, E>,
): Promise<A> {
  return runEnvironmentSpeech(
    Effect.gen(function* () {
      return yield* executeAuthenticatedEnvironmentHttpRequest({
        group: "autoIcon",
        prepared,
        signer: yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
        remoteAuthorization: yield* Effect.serviceOption(
          RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
        ),
        method,
        url,
        // Generating an image can take up to a minute.
        timeoutMs: 120_000,
        // Credentials and images never follow a redirect to another host.
        requestInit: { redirect: "error" },
        request,
      });
    }),
  );
}

const toImage = <E>(response: {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly arrayBuffer: Effect.Effect<ArrayBuffer, E>;
}) =>
  response.status === 200
    ? response.arrayBuffer.pipe(
        Effect.map(
          (buffer) => new Blob([buffer], { type: response.headers["content-type"] ?? "" }),
        ),
      )
    : Effect.succeed(null);

/** The environment calls behind the Auto icon and image model rows. */
export const autoIconRequests = {
  models: (prepared: PreparedConnection) =>
    send(
      prepared,
      "GET",
      (urls) => urls.imageModels(),
      ({ client, headers }) => client.imageModels({ headers }),
    ),
  generate: (prepared: PreparedConnection, description: string) =>
    send(
      prepared,
      "POST",
      (urls) => urls.generate(),
      ({ client, headers }) =>
        client.generate({ headers, payload: description ? { description } : {} }),
    ),
  upload: (prepared: PreparedConnection, bytes: Uint8Array) =>
    send(
      prepared,
      "POST",
      (urls) => urls.upload(),
      ({ client, headers }) => client.upload({ headers, payload: bytes }),
    ),
  accept: (prepared: PreparedConnection, previewId: string) =>
    send(
      prepared,
      "POST",
      (urls) => urls.accept(),
      ({ client, headers }) => client.accept({ headers, payload: { previewId } }),
    ),
  remove: (prepared: PreparedConnection) =>
    send(
      prepared,
      "POST",
      (urls) => urls.remove(),
      ({ client, headers }) => client.remove({ headers }),
    ),
  /** The applied icon, or `null` while Auto has the default icon. */
  image: (prepared: PreparedConnection) =>
    send(
      prepared,
      "GET",
      (urls) => urls.image(),
      ({ client, headers }) =>
        client.image({ headers, responseMode: "response-only" }).pipe(Effect.flatMap(toImage)),
    ),
  agentUpload: (prepared: PreparedConnection, agent: AgentAvatarName, bytes: Uint8Array) =>
    send(
      prepared,
      "POST",
      (urls) => urls.agentUpload({ params: { agent } }),
      ({ client, headers }) => client.agentUpload({ headers, params: { agent }, payload: bytes }),
    ),
  agentAccept: (prepared: PreparedConnection, agent: AgentAvatarName, previewId: string) =>
    send(
      prepared,
      "POST",
      (urls) => urls.agentAccept({ params: { agent } }),
      ({ client, headers }) =>
        client.agentAccept({ headers, params: { agent }, payload: { previewId } }),
    ),
  agentRemove: (prepared: PreparedConnection, agent: AgentAvatarName) =>
    send(
      prepared,
      "POST",
      (urls) => urls.agentRemove({ params: { agent } }),
      ({ client, headers }) => client.agentRemove({ headers, params: { agent } }),
    ),
  /** The agent's applied avatar, or `null` while it has none. */
  agentImage: (prepared: PreparedConnection, agent: AgentAvatarName) =>
    send(
      prepared,
      "GET",
      (urls) => urls.agentImage({ params: { agent } }),
      ({ client, headers }) =>
        client
          .agentImage({ headers, params: { agent }, responseMode: "response-only" })
          .pipe(Effect.flatMap(toImage)),
    ),
};

export type AutoIconRequests = typeof autoIconRequests;
