import { SSMClient, StartSessionCommand } from "@aws-sdk/client-ssm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { AwsChildEnvironment } from "../../cloud/DesktopAwsCredentials.ts";
import {
  credentialsOfEnvironment,
  namedFieldsOf,
  reasonOfException,
  type SsmSdkCredentials,
} from "./SsmSdk.ts";
import type { SsmSessionPayload, SsmSessionRequest } from "./SsmTunnelSpec.ts";

export const SsmStartSessionFailureReason = Schema.Literals([
  "expired",
  "denied",
  "target-offline",
  "failed",
]);

export class SsmStartSessionError extends Schema.TaggedError<SsmStartSessionError>()(
  "SsmStartSessionError",
  {
    reason: SsmStartSessionFailureReason,
    /** Named fields of the SDK exception. Its message and the exception itself are never kept. */
    exceptionName: Schema.optionalKey(Schema.String),
    requestId: Schema.optionalKey(Schema.String),
    httpStatusCode: Schema.optionalKey(Schema.Number),
  },
) {
  override get message(): string {
    return `SSM StartSession did not complete (${this.reason}).`;
  }
}

export interface SsmStartSessionInput {
  readonly region: string;
  readonly targetId: string;
  readonly request: SsmSessionRequest;
  /** The role credentials of the linked session, as `DesktopAwsCredentials.environment` gives them. */
  readonly environment: AwsChildEnvironment;
}

/** The AWS SDK boundary of an SSM tunnel: the one call that opens a session. */
export class SsmStartSession extends Context.Service<
  SsmStartSession,
  {
    readonly start: (
      input: SsmStartSessionInput,
    ) => Effect.Effect<SsmSessionPayload, SsmStartSessionError>;
  }
>()("@t3tools/desktop/connections/ssm/SsmStartSession") {}

export interface SsmSdkStartInput {
  readonly region: string;
  readonly credentials: SsmSdkCredentials;
  readonly target: string;
  readonly documentName: string;
  readonly parameters: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly abortSignal: AbortSignal;
}

export interface SsmSdkStartOutput {
  readonly SessionId?: string | undefined;
  readonly TokenValue?: string | undefined;
  readonly StreamUrl?: string | undefined;
}

export type SsmSdkStart = (input: SsmSdkStartInput) => Promise<SsmSdkStartOutput>;

const REQUEST_TIMEOUT = "30 seconds";

export const makeSsmStartSession = (send: SsmSdkStart): SsmStartSession["Service"] => ({
  start: Effect.fn("SsmStartSession.start")(function* (input) {
    const credentials = credentialsOfEnvironment(input.environment);
    if (credentials === undefined) return yield* new SsmStartSessionError({ reason: "denied" });
    const out = yield* Effect.tryPromise({
      try: (abortSignal) =>
        send({
          region: input.region,
          credentials,
          target: input.targetId,
          documentName: input.request.documentName,
          parameters: input.request.parameters,
          abortSignal,
        }),
      catch: (thrown) =>
        new SsmStartSessionError({ reason: reasonOfException(thrown), ...namedFieldsOf(thrown) }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () => Effect.fail(new SsmStartSessionError({ reason: "failed" })),
      }),
    );
    if (
      out.SessionId === undefined ||
      out.TokenValue === undefined ||
      out.StreamUrl === undefined
    ) {
      return yield* new SsmStartSessionError({ reason: "failed" });
    }
    return {
      sessionId: out.SessionId,
      tokenValue: Redacted.make(out.TokenValue),
      streamUrl: out.StreamUrl,
    };
  }),
});

const sdkSend: SsmSdkStart = async (input) => {
  const client = new SSMClient({
    region: input.region,
    credentials: input.credentials,
    ignoreConfiguredEndpointUrls: true,
  });
  try {
    return await client.send(
      new StartSessionCommand({
        Target: input.target,
        DocumentName: input.documentName,
        Parameters: Object.fromEntries(
          Object.entries(input.parameters).map(([key, value]) => [key, [...value]]),
        ),
      }),
      { abortSignal: input.abortSignal },
    );
  } finally {
    client.destroy();
  }
};

export const layer = Layer.succeed(SsmStartSession, makeSsmStartSession(sdkSend));
