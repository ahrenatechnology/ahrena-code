import * as Redacted from "effect/Redacted";

import type { AwsChildEnvironment } from "../../cloud/DesktopAwsCredentials.ts";

/** What an SSM SDK exception means to the person, from its name alone. */
export type SsmSdkReason = "expired" | "denied" | "target-offline" | "failed";

const REASON_BY_EXCEPTION: Readonly<Record<string, SsmSdkReason>> = {
  ExpiredTokenException: "expired",
  ExpiredToken: "expired",
  RequestExpired: "expired",
  AccessDeniedException: "denied",
  UnauthorizedException: "denied",
  UnrecognizedClientException: "denied",
  InvalidClientTokenId: "denied",
  TargetNotConnected: "target-offline",
};

export const reasonOfException = (thrown: unknown): SsmSdkReason =>
  REASON_BY_EXCEPTION[thrown instanceof Error ? thrown.name : ""] ?? "failed";

/** The only parts of an SDK exception that are kept: never its message, never the exception itself. */
export interface SsmSdkNamedFields {
  readonly exceptionName?: string;
  readonly requestId?: string;
  readonly httpStatusCode?: number;
}

export const namedFieldsOf = (thrown: unknown): SsmSdkNamedFields => {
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

export interface SsmSdkCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken: string;
}

const plain = (value: Redacted.Redacted<string> | string | undefined): string | undefined =>
  value === undefined ? undefined : typeof value === "string" ? value : Redacted.value(value);

/** The role credentials of an environment `DesktopAwsCredentials` gave, or undefined when one is missing. */
export const credentialsOfEnvironment = (
  environment: AwsChildEnvironment,
): SsmSdkCredentials | undefined => {
  const accessKeyId = plain(environment["AWS_ACCESS_KEY_ID"]);
  const secretAccessKey = plain(environment["AWS_SECRET_ACCESS_KEY"]);
  const sessionToken = plain(environment["AWS_SESSION_TOKEN"]);
  return accessKeyId === undefined || secretAccessKey === undefined || sessionToken === undefined
    ? undefined
    : { accessKeyId, secretAccessKey, sessionToken };
};
