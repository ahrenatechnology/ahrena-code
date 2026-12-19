import { SSMClient, StartSessionCommand } from "@aws-sdk/client-ssm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { AwsChildEnvironment } from "../../cloud/DesktopAwsCredentials.ts";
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
  readonly credentials: {
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly sessionToken: string;
  };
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

const REASON_BY_EXCEPTION: Readonly<Record<string, typeof SsmStartSessionFailureReason.Type>> = {
  ExpiredTokenException: "expired",
  ExpiredToken: "expired",
  RequestExpired: "expired",
  AccessDeniedException: "denied",
  UnauthorizedException: "denied",
  UnrecognizedClientException: "denied",
  InvalidClientTokenId: "denied",
  TargetNotConnected: "target-offline",
};

const reasonOf = (thrown: unknown): typeof SsmStartSessionFailureReason.Type =>
  REASON_BY_EXCEPTION[thrown instanceof Error ? thrown.name : ""] ?? "failed";

const namedFields = (
  thrown: unknown,
): Pick<SsmStartSessionError, "exceptionName" | "requestId" | "httpStatusCode"> => {
  if (!(thrown instanceof Error)) return {};
  const metadata: { requestId?: unknown; httpStatusCode?: unknown } =
    "$metadata" in thrown && typeof thrown.$metadata === "object" && thrown.$metadata !== null
      ? thrown.$metadata
      : {};
  return {
    exceptionName: thrown.name,
    ...(typeof metadata.requestId === "string" ? { requestId: metadata.requestId } : {}),
    ...(typeof metadata.httpStatusCode === "number"
      ? { httpStatusCode: metadata.httpStatusCode }
      : {}),
  };
};

const plain = (value: Redacted.Redacted<string> | string | undefined): string | undefined =>
  value === undefined ? undefined : typeof value === "string" ? value : Redacted.value(value);

export const makeSsmStartSession = (send: SsmSdkStart): SsmStartSession["Service"] => ({
  start: Effect.fn("SsmStartSession.start")(function* (input) {
    const accessKeyId = plain(input.environment["AWS_ACCESS_KEY_ID"]);
    const secretAccessKey = plain(input.environment["AWS_SECRET_ACCESS_KEY"]);
    const sessionToken = plain(input.environment["AWS_SESSION_TOKEN"]);
    if (accessKeyId === undefined || secretAccessKey === undefined || sessionToken === undefined) {
      return yield* new SsmStartSessionError({ reason: "denied" });
    }
    const out = yield* Effect.tryPromise({
      try: (abortSignal) =>
        send({
          region: input.region,
          credentials: { accessKeyId, secretAccessKey, sessionToken },
          target: input.targetId,
          documentName: input.request.documentName,
          parameters: input.request.parameters,
          abortSignal,
        }),
      catch: (thrown) =>
        new SsmStartSessionError({ reason: reasonOf(thrown), ...namedFields(thrown) }),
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
