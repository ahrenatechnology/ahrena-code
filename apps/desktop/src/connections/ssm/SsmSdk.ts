/** What an SSM SDK exception means to the person, from its name alone. */
export type SsmSdkReason = "expired" | "denied" | "target-offline" | "failed";

const REASON_BY_EXCEPTION: Readonly<Record<string, SsmSdkReason>> = {
  ExpiredTokenException: "expired",
  ExpiredToken: "expired",
  TokenProviderError: "expired",
  CredentialsProviderError: "expired",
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

/**
 * The environment a child process gets for a profile of the AWS CLI's own session cache: the
 * profile to sign with and the region of the call, never a key. `AWS_REGION` is the connection's
 * region, not the `sso_region` of the session.
 */
export const profileEnvironment = (profile: string, region: string): Record<string, string> => ({
  AWS_PROFILE: profile,
  AWS_REGION: region,
  AWS_DEFAULT_REGION: region,
});
