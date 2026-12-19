import {
  CreateTokenCommand,
  RegisterClientCommand,
  SSOOIDCClient,
  StartDeviceAuthorizationCommand,
} from "@aws-sdk/client-sso-oidc";
import {
  GetRoleCredentialsCommand,
  ListAccountRolesCommand,
  ListAccountsCommand,
  LogoutCommand,
  SSOClient,
} from "@aws-sdk/client-sso";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export interface AwsClientRegistration {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted<string>;
  readonly expiresAtMs: number;
}

export interface AwsDeviceAuthorization {
  readonly deviceCode: Redacted.Redacted<string>;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string;
  readonly expiresInSeconds: number;
  readonly intervalSeconds: number;
}

export interface AwsSsoToken {
  readonly accessToken: Redacted.Redacted<string>;
  readonly refreshToken: Redacted.Redacted<string> | null;
  readonly expiresAtMs: number;
}

export interface AwsRoleCredentials {
  readonly accessKeyId: Redacted.Redacted<string>;
  readonly secretAccessKey: Redacted.Redacted<string>;
  readonly sessionToken: Redacted.Redacted<string>;
  readonly expiresAtMs: number;
}

export interface AwsRegistrationInput {
  readonly region: string;
  readonly startUrl: string;
}

export interface AwsDeviceInput {
  readonly region: string;
  readonly startUrl: string;
  readonly registration: AwsClientRegistration;
}

export type AwsTokenGrant =
  | { readonly _tag: "device"; readonly deviceCode: Redacted.Redacted<string> }
  | { readonly _tag: "refresh"; readonly refreshToken: Redacted.Redacted<string> };

export interface AwsTokenInput {
  readonly region: string;
  readonly registration: AwsClientRegistration;
  readonly grant: AwsTokenGrant;
}

export interface AwsAccessInput {
  readonly region: string;
  readonly accessToken: Redacted.Redacted<string>;
}

export interface AwsAccountRolesInput extends AwsAccessInput {
  readonly accountId: string;
}

export interface AwsRoleCredentialsInput extends AwsAccountRolesInput {
  readonly roleName: string;
}

export interface AwsIdentityInput {
  readonly region: string;
  readonly credentials: AwsRoleCredentials;
}

export const AwsSsoApiFailureReason = Schema.Literals([
  "authorization-pending",
  "slow-down",
  "expired",
  "denied",
  "invalid-grant",
  "unauthorized",
  "failed",
]);

export class AwsSsoApiError extends Schema.TaggedError<AwsSsoApiError>()("AwsSsoApiError", {
  operation: Schema.String,
  reason: AwsSsoApiFailureReason,
  /** Named fields of the SDK exception. Its message and the exception itself are never kept. */
  exceptionName: Schema.optionalKey(Schema.String),
  requestId: Schema.optionalKey(Schema.String),
  httpStatusCode: Schema.optionalKey(Schema.Number),
}) {
  override get message(): string {
    return `AWS ${this.operation} did not complete (${this.reason}).`;
  }
}

/** The AWS SDK boundary: everything the sign-in flow asks of AWS, and nothing else. */
export class AwsSsoApi extends Context.Service<
  AwsSsoApi,
  {
    readonly registerClient: (
      input: AwsRegistrationInput,
    ) => Effect.Effect<AwsClientRegistration, AwsSsoApiError>;
    readonly startDeviceAuthorization: (
      input: AwsDeviceInput,
    ) => Effect.Effect<AwsDeviceAuthorization, AwsSsoApiError>;
    readonly createToken: (input: AwsTokenInput) => Effect.Effect<AwsSsoToken, AwsSsoApiError>;
    readonly listAccounts: (
      input: AwsAccessInput,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly accountId: string; readonly accountName: string }>,
      AwsSsoApiError
    >;
    readonly listAccountRoles: (
      input: AwsAccountRolesInput,
    ) => Effect.Effect<ReadonlyArray<string>, AwsSsoApiError>;
    readonly getRoleCredentials: (
      input: AwsRoleCredentialsInput,
    ) => Effect.Effect<AwsRoleCredentials, AwsSsoApiError>;
    readonly logout: (input: AwsAccessInput) => Effect.Effect<void, AwsSsoApiError>;
    readonly getCallerIdentity: (
      input: AwsIdentityInput,
    ) => Effect.Effect<{ readonly accountId: string }, AwsSsoApiError>;
  }
>()("@t3tools/desktop/cloud/AwsSsoApi") {}

type Call = { readonly abortSignal: AbortSignal };

/** The operations this module needs from `@aws-sdk/client-sso-oidc`, as plain promises. */
export interface AwsOidcClient {
  readonly registerClient: (
    input: {
      readonly clientName: string;
      readonly clientType: string;
      readonly scopes: string[];
      readonly issuerUrl: string;
      readonly grantTypes: string[];
    },
    call: Call,
  ) => Promise<{
    clientId?: string | undefined;
    clientSecret?: string | undefined;
    clientSecretExpiresAt?: number | undefined;
  }>;
  readonly startDeviceAuthorization: (
    input: { readonly clientId: string; readonly clientSecret: string; readonly startUrl: string },
    call: Call,
  ) => Promise<{
    deviceCode?: string | undefined;
    userCode?: string | undefined;
    verificationUri?: string | undefined;
    verificationUriComplete?: string | undefined;
    expiresIn?: number | undefined;
    interval?: number | undefined;
  }>;
  readonly createToken: (
    input: {
      readonly clientId: string;
      readonly clientSecret: string;
      readonly grantType: string;
      readonly deviceCode?: string;
      readonly refreshToken?: string;
    },
    call: Call,
  ) => Promise<{
    accessToken?: string | undefined;
    refreshToken?: string | undefined;
    expiresIn?: number | undefined;
  }>;
}

/** The operations this module needs from `@aws-sdk/client-sso`. */
export interface AwsPortalClient {
  readonly listAccounts: (
    input: { readonly accessToken: string; readonly nextToken?: string },
    call: Call,
  ) => Promise<{
    accountList?:
      | ReadonlyArray<{ accountId?: string | undefined; accountName?: string | undefined }>
      | undefined;
    nextToken?: string | undefined;
  }>;
  readonly listAccountRoles: (
    input: {
      readonly accessToken: string;
      readonly accountId: string;
      readonly nextToken?: string;
    },
    call: Call,
  ) => Promise<{
    roleList?: ReadonlyArray<{ roleName?: string | undefined }> | undefined;
    nextToken?: string | undefined;
  }>;
  readonly getRoleCredentials: (
    input: { readonly accessToken: string; readonly accountId: string; readonly roleName: string },
    call: Call,
  ) => Promise<{
    roleCredentials?:
      | {
          accessKeyId?: string | undefined;
          secretAccessKey?: string | undefined;
          sessionToken?: string | undefined;
          expiration?: number | undefined;
        }
      | undefined;
  }>;
  readonly logout: (input: { readonly accessToken: string }, call: Call) => Promise<unknown>;
}

/** The operation this module needs from `@aws-sdk/client-sts`. */
export interface AwsStsClient {
  readonly getCallerIdentity: (call: Call) => Promise<{ Account?: string | undefined }>;
}

export interface AwsSdkClientFactory {
  readonly oidc: (region: string) => AwsOidcClient;
  readonly portal: (region: string) => AwsPortalClient;
  readonly sts: (region: string, credentials: AwsRoleCredentials) => AwsStsClient;
}

const REASON_BY_EXCEPTION: Readonly<Record<string, typeof AwsSsoApiFailureReason.Type>> = {
  AuthorizationPendingException: "authorization-pending",
  SlowDownException: "slow-down",
  ExpiredTokenException: "expired",
  AccessDeniedException: "denied",
  InvalidGrantException: "invalid-grant",
  UnauthorizedException: "unauthorized",
};

const reasonOf = (cause: unknown): typeof AwsSsoApiFailureReason.Type => {
  const name = cause instanceof Error ? cause.name : "";
  return REASON_BY_EXCEPTION[name] ?? "failed";
};

const namedFields = (
  thrown: unknown,
): Pick<AwsSsoApiError, "exceptionName" | "requestId" | "httpStatusCode"> => {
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

const REQUEST_TIMEOUT = "30 seconds";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const SCOPES = ["sso:account:access"];

export const makeAwsSsoApi = (clients: AwsSdkClientFactory): AwsSsoApi["Service"] => {
  const call = <A>(operation: string, run: (call: Call) => Promise<A>) =>
    Effect.tryPromise({
      try: (abortSignal) => run({ abortSignal }),
      catch: (thrown) =>
        new AwsSsoApiError({ operation, reason: reasonOf(thrown), ...namedFields(thrown) }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () => Effect.fail(new AwsSsoApiError({ operation, reason: "failed" })),
      }),
    );
  const malformed = (operation: string) => new AwsSsoApiError({ operation, reason: "failed" });
  const required = <A>(operation: string, value: A | undefined) =>
    value === undefined ? Effect.fail(malformed(operation)) : Effect.succeed(value);
  const secondsFromNow = (seconds: number) =>
    Clock.currentTimeMillis.pipe(Effect.map((now) => now + seconds * 1000));
  const pages = Effect.fn("AwsSsoApi.pages")(function* <Item>(
    operation: string,
    fetch: (
      nextToken: string | undefined,
      call: Call,
    ) => Promise<{ items: readonly Item[]; nextToken: string | undefined }>,
  ) {
    const collected: Item[] = [];
    let nextToken: string | undefined;
    do {
      const page = yield* call(operation, (current) => fetch(nextToken, current));
      collected.push(...page.items);
      nextToken = page.nextToken;
    } while (nextToken !== undefined);
    return collected;
  });
  return AwsSsoApi.of({
    registerClient: Effect.fn("AwsSsoApi.registerClient")(function* (input) {
      const out = yield* call("RegisterClient", (c) =>
        clients.oidc(input.region).registerClient(
          {
            clientName: "Ahrena Code",
            clientType: "public",
            scopes: SCOPES,
            issuerUrl: input.startUrl,
            grantTypes: [DEVICE_GRANT, "refresh_token"],
          },
          c,
        ),
      );
      const clientId = yield* required("RegisterClient", out.clientId);
      const clientSecret = yield* required("RegisterClient", out.clientSecret);
      const expiresAt = yield* required("RegisterClient", out.clientSecretExpiresAt);
      return { clientId, clientSecret: Redacted.make(clientSecret), expiresAtMs: expiresAt * 1000 };
    }),
    startDeviceAuthorization: Effect.fn("AwsSsoApi.startDeviceAuthorization")(function* (input) {
      const out = yield* call("StartDeviceAuthorization", (c) =>
        clients.oidc(input.region).startDeviceAuthorization(
          {
            clientId: input.registration.clientId,
            clientSecret: Redacted.value(input.registration.clientSecret),
            startUrl: input.startUrl,
          },
          c,
        ),
      );
      const op = "StartDeviceAuthorization";
      return {
        deviceCode: Redacted.make(yield* required(op, out.deviceCode)),
        userCode: yield* required(op, out.userCode),
        verificationUri: yield* required(op, out.verificationUri),
        verificationUriComplete: yield* required(op, out.verificationUriComplete),
        expiresInSeconds: yield* required(op, out.expiresIn),
        intervalSeconds: out.interval ?? 5,
      };
    }),
    createToken: Effect.fn("AwsSsoApi.createToken")(function* (input) {
      const grant = input.grant;
      const out = yield* call("CreateToken", (c) =>
        clients.oidc(input.region).createToken(
          {
            clientId: input.registration.clientId,
            clientSecret: Redacted.value(input.registration.clientSecret),
            ...(grant._tag === "device"
              ? { grantType: DEVICE_GRANT, deviceCode: Redacted.value(grant.deviceCode) }
              : { grantType: "refresh_token", refreshToken: Redacted.value(grant.refreshToken) }),
          },
          c,
        ),
      );
      const accessToken = yield* required("CreateToken", out.accessToken);
      const expiresIn = yield* required("CreateToken", out.expiresIn);
      return {
        accessToken: Redacted.make(accessToken),
        refreshToken: out.refreshToken === undefined ? null : Redacted.make(out.refreshToken),
        expiresAtMs: yield* secondsFromNow(expiresIn),
      };
    }),
    listAccounts: Effect.fn("AwsSsoApi.listAccounts")(function* (input) {
      const token = Redacted.value(input.accessToken);
      return yield* pages("ListAccounts", async (nextToken, c) => {
        const out = await clients
          .portal(input.region)
          .listAccounts({ accessToken: token, ...(nextToken ? { nextToken } : {}) }, c);
        const items = (out.accountList ?? []).flatMap((account) =>
          account.accountId === undefined
            ? []
            : [{ accountId: account.accountId, accountName: account.accountName ?? "" }],
        );
        return { items, nextToken: out.nextToken };
      });
    }),
    listAccountRoles: Effect.fn("AwsSsoApi.listAccountRoles")(function* (input) {
      const token = Redacted.value(input.accessToken);
      return yield* pages("ListAccountRoles", async (nextToken, c) => {
        const out = await clients
          .portal(input.region)
          .listAccountRoles(
            { accessToken: token, accountId: input.accountId, ...(nextToken ? { nextToken } : {}) },
            c,
          );
        const items = (out.roleList ?? []).flatMap((role) =>
          role.roleName === undefined ? [] : [role.roleName],
        );
        return { items, nextToken: out.nextToken };
      });
    }),
    getRoleCredentials: Effect.fn("AwsSsoApi.getRoleCredentials")(function* (input) {
      const out = yield* call("GetRoleCredentials", (c) =>
        clients.portal(input.region).getRoleCredentials(
          {
            accessToken: Redacted.value(input.accessToken),
            accountId: input.accountId,
            roleName: input.roleName,
          },
          c,
        ),
      );
      const op = "GetRoleCredentials";
      const raw = yield* required(op, out.roleCredentials);
      return {
        accessKeyId: Redacted.make(yield* required(op, raw.accessKeyId)),
        secretAccessKey: Redacted.make(yield* required(op, raw.secretAccessKey)),
        sessionToken: Redacted.make(yield* required(op, raw.sessionToken)),
        expiresAtMs: yield* required(op, raw.expiration),
      };
    }),
    logout: Effect.fn("AwsSsoApi.logout")(function* (input) {
      yield* call("Logout", (c) =>
        clients.portal(input.region).logout({ accessToken: Redacted.value(input.accessToken) }, c),
      );
    }),
    getCallerIdentity: Effect.fn("AwsSsoApi.getCallerIdentity")(function* (input) {
      const out = yield* call("GetCallerIdentity", (c) =>
        clients.sts(input.region, input.credentials).getCallerIdentity(c),
      );
      return { accountId: yield* required("GetCallerIdentity", out.Account) };
    }),
  });
};

const withClient = <Client extends { readonly destroy: () => void }, A>(
  client: Client,
  run: (client: Client) => Promise<A>,
): Promise<A> => run(client).finally(() => client.destroy());

export interface AwsClientOptions {
  readonly region: string;
  readonly ignoreConfiguredEndpointUrls: true;
}

/**
 * `ignoreConfiguredEndpointUrls` keeps AWS_ENDPOINT_URL and config-file endpoints from receiving
 * the bearer token. The SDK still reads proxy variables, the FIPS and dual-stack switches, and
 * `~/.aws/config` defaults; credentials are explicit and `~/.aws/sso/cache` is never read.
 */
export const awsClientOptions = (region: string): AwsClientOptions => ({
  region,
  ignoreConfiguredEndpointUrls: true,
});

/** Real SDK clients. */
const sdkClients: AwsSdkClientFactory = {
  oidc: (region) => ({
    registerClient: (input, { abortSignal }) =>
      withClient(new SSOOIDCClient(awsClientOptions(region)), (client) =>
        client.send(new RegisterClientCommand(input), { abortSignal }),
      ),
    startDeviceAuthorization: (input, { abortSignal }) =>
      withClient(new SSOOIDCClient(awsClientOptions(region)), (client) =>
        client.send(new StartDeviceAuthorizationCommand(input), { abortSignal }),
      ),
    createToken: (input, { abortSignal }) =>
      withClient(new SSOOIDCClient(awsClientOptions(region)), (client) =>
        client.send(new CreateTokenCommand(input), { abortSignal }),
      ),
  }),
  portal: (region) => ({
    listAccounts: (input, { abortSignal }) =>
      withClient(new SSOClient(awsClientOptions(region)), (client) =>
        client.send(new ListAccountsCommand(input), { abortSignal }),
      ),
    listAccountRoles: (input, { abortSignal }) =>
      withClient(new SSOClient(awsClientOptions(region)), (client) =>
        client.send(new ListAccountRolesCommand(input), { abortSignal }),
      ),
    getRoleCredentials: (input, { abortSignal }) =>
      withClient(new SSOClient(awsClientOptions(region)), (client) =>
        client.send(new GetRoleCredentialsCommand(input), { abortSignal }),
      ),
    logout: (input, { abortSignal }) =>
      withClient(new SSOClient(awsClientOptions(region)), (client) =>
        client.send(new LogoutCommand(input), { abortSignal }),
      ),
  }),
  sts: (region, credentials) => ({
    getCallerIdentity: ({ abortSignal }) =>
      withClient(
        new STSClient({
          ...awsClientOptions(region),
          credentials: {
            accessKeyId: Redacted.value(credentials.accessKeyId),
            secretAccessKey: Redacted.value(credentials.secretAccessKey),
            sessionToken: Redacted.value(credentials.sessionToken),
          },
        }),
        (client) => client.send(new GetCallerIdentityCommand({}), { abortSignal }),
      ),
  }),
};

export const layer = Layer.succeed(AwsSsoApi, makeAwsSsoApi(sdkClients));
