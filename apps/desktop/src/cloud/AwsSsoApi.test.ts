// oxlint-disable effecttsgo/process-env-in-effect -- The test sets AWS_ENDPOINT_URL because that is the variable the SDK reads.
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import { ListAccountsCommand, SSOClient } from "@aws-sdk/client-sso";
import { RegisterClientCommand, SSOOIDCClient } from "@aws-sdk/client-sso-oidc";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";

import * as AwsSsoApi from "./AwsSsoApi.ts";

const ACCESS = "access-token-value-1234567890";
const SECRET = "client-secret-value-zzzzzzzz";

interface SentCommand {
  readonly name: string;
  readonly input: Record<string, unknown>;
}

function setup(
  respond: (command: SentCommand) => unknown = () => ({}),
  seen: { stsCredentials?: AwsSsoApi.AwsRoleCredentials } = {},
) {
  const sent: SentCommand[] = [];
  const op =
    (name: string, region: string) =>
    async (input: object = {}): Promise<never> => {
      const entry = { name, input: { ...input, region } };
      sent.push(entry);
      const result = respond(entry);
      if (result instanceof Error) throw result;
      return result as never;
    };
  const api = AwsSsoApi.makeAwsSsoApi({
    oidc: (region) => ({
      registerClient: op("RegisterClientCommand", region),
      startDeviceAuthorization: op("StartDeviceAuthorizationCommand", region),
      createToken: op("CreateTokenCommand", region),
    }),
    portal: (region) => ({
      listAccounts: op("ListAccountsCommand", region),
      listAccountRoles: op("ListAccountRolesCommand", region),
      getRoleCredentials: op("GetRoleCredentialsCommand", region),
      logout: op("LogoutCommand", region),
    }),
    sts: (region, credentials) => {
      seen.stsCredentials = credentials;
      return { getCallerIdentity: () => op("GetCallerIdentityCommand", region)() };
    },
  });
  return { api, sent };
}

const named = (name: string, message = "boom") => Object.assign(new Error(message), { name });
const registration: AwsSsoApi.AwsClientRegistration = {
  clientId: "client-id",
  clientSecret: Redacted.make(SECRET),
  expiresAtMs: 9_000_000,
};
const accessInput = { region: "eu-west-1", accessToken: Redacted.make(ACCESS) };

it.effect("#442/AC-1 registers a public client for the start URL with refresh enabled", () => {
  const { api, sent } = setup(() => ({
    clientId: "client-id",
    clientSecret: SECRET,
    clientSecretExpiresAt: 9_000,
  }));
  return Effect.gen(function* () {
    const result = yield* api.registerClient({
      region: "eu-west-1",
      startUrl: "https://corp.awsapps.com/start",
    });
    assert.equal(result.clientId, "client-id");
    assert.equal(Redacted.value(result.clientSecret), SECRET);
    assert.equal(result.expiresAtMs, 9_000_000);
    assert.equal(sent[0]?.name, "RegisterClientCommand");
    assert.deepEqual(sent[0]?.input, {
      clientName: "Ahrena Code",
      clientType: "public",
      scopes: ["sso:account:access"],
      issuerUrl: "https://corp.awsapps.com/start",
      grantTypes: ["urn:ietf:params:oauth:grant-type:device_code", "refresh_token"],
      region: "eu-west-1",
    });
    assert.notInclude(String(result.clientSecret), SECRET);
  });
});

it.effect("starts device authorization with the registered client", () => {
  const { api, sent } = setup(() => ({
    deviceCode: "device-code-secret",
    userCode: "ABCD-EFGH",
    verificationUri: "https://device.sso.eu-west-1.amazonaws.com/",
    verificationUriComplete: "https://device.sso.eu-west-1.amazonaws.com/?user_code=ABCD-EFGH",
    expiresIn: 600,
    interval: 5,
  }));
  return Effect.gen(function* () {
    const result = yield* api.startDeviceAuthorization({
      region: "eu-west-1",
      startUrl: "https://corp.awsapps.com/start",
      registration,
    });
    assert.equal(result.userCode, "ABCD-EFGH");
    assert.equal(result.intervalSeconds, 5);
    assert.equal(result.expiresInSeconds, 600);
    assert.equal(Redacted.value(result.deviceCode), "device-code-secret");
    assert.deepEqual(sent[0]?.input, {
      clientId: "client-id",
      clientSecret: SECRET,
      startUrl: "https://corp.awsapps.com/start",
      region: "eu-west-1",
    });
  });
});

it.effect("#442/AC-1 creates a token from a device code and from a refresh token", () => {
  const { api, sent } = setup(() => ({
    accessToken: ACCESS,
    refreshToken: "refresh-token-value",
    expiresIn: 3600,
  }));
  return Effect.gen(function* () {
    const device = yield* api.createToken({
      region: "eu-west-1",
      registration,
      grant: { _tag: "device", deviceCode: Redacted.make("device-code-secret") },
    });
    assert.equal(Redacted.value(device.accessToken), ACCESS);
    assert.equal(Redacted.value(device.refreshToken!), "refresh-token-value");
    assert.equal(device.expiresAtMs, 3_600_000);
    assert.equal(sent[0]?.input.grantType, "urn:ietf:params:oauth:grant-type:device_code");
    assert.equal(sent[0]?.input.deviceCode, "device-code-secret");
    yield* api.createToken({
      region: "eu-west-1",
      registration,
      grant: { _tag: "refresh", refreshToken: Redacted.make("refresh-token-value") },
    });
    assert.equal(sent[1]?.input.grantType, "refresh_token");
    assert.equal(sent[1]?.input.refreshToken, "refresh-token-value");
  });
});

it.effect("keeps a token without a refresh token as non-refreshable", () => {
  const { api } = setup(() => ({ accessToken: ACCESS, expiresIn: 60 }));
  return Effect.gen(function* () {
    const token = yield* api.createToken({
      region: "eu-west-1",
      registration,
      grant: { _tag: "device", deviceCode: Redacted.make("d") },
    });
    assert.isNull(token.refreshToken);
  });
});

it.effect.each([
  ["AuthorizationPendingException", "authorization-pending"],
  ["SlowDownException", "slow-down"],
  ["ExpiredTokenException", "expired"],
  ["AccessDeniedException", "denied"],
  ["InvalidGrantException", "invalid-grant"],
  ["UnauthorizedException", "unauthorized"],
  ["SomethingElse", "failed"],
] as const)("maps the SDK exception %s to the reason %s without its text", ([name, reason]) => {
  const { api } = setup(() => named(name, `leaked ${ACCESS} ${SECRET}`));
  return Effect.gen(function* () {
    const failure = yield* api
      .createToken({
        region: "eu-west-1",
        registration,
        grant: { _tag: "device", deviceCode: Redacted.make("d") },
      })
      .pipe(Effect.flip);
    assert.equal(failure.reason, reason);
    assert.notInclude(failure.message, ACCESS);
    assert.notInclude(failure.message, SECRET);
  });
});

it.effect("lists every page of accounts and roles", () => {
  const { api, sent } = setup((command) => {
    if (command.name === "ListAccountsCommand") {
      return command.input.nextToken === undefined
        ? { accountList: [{ accountId: "111111111111", accountName: "prod" }], nextToken: "t2" }
        : { accountList: [{ accountId: "222222222222", accountName: "dev" }] };
    }
    return command.input.nextToken === undefined
      ? { roleList: [{ roleName: "Admin" }], nextToken: "r2" }
      : { roleList: [{ roleName: "ReadOnly" }] };
  });
  return Effect.gen(function* () {
    assert.deepEqual(yield* api.listAccounts(accessInput), [
      { accountId: "111111111111", accountName: "prod" },
      { accountId: "222222222222", accountName: "dev" },
    ]);
    assert.deepEqual(yield* api.listAccountRoles({ ...accessInput, accountId: "111111111111" }), [
      "Admin",
      "ReadOnly",
    ]);
    assert.equal(sent[0]?.input.accessToken, ACCESS);
  });
});

it.effect("#442/AC-3 maps role credentials and their expiry into redacted values", () => {
  const { api, sent } = setup(() => ({
    roleCredentials: {
      accessKeyId: "ASIAEXAMPLE",
      secretAccessKey: "secret-key",
      sessionToken: "session-token",
      expiration: 7_200_000,
    },
  }));
  return Effect.gen(function* () {
    const credentials = yield* api.getRoleCredentials({
      ...accessInput,
      accountId: "111111111111",
      roleName: "Admin",
    });
    assert.equal(Redacted.value(credentials.accessKeyId), "ASIAEXAMPLE");
    assert.equal(Redacted.value(credentials.secretAccessKey), "secret-key");
    assert.equal(Redacted.value(credentials.sessionToken), "session-token");
    assert.equal(credentials.expiresAtMs, 7_200_000);
    assert.equal(sent[0]?.name, "GetRoleCredentialsCommand");
    assert.equal(sent[0]?.input.roleName, "Admin");
    assert.notInclude(JSON.stringify(credentials), "secret-key");
  });
});

it.effect("rejects an SDK answer that lacks the expected fields", () => {
  const { api } = setup(() => ({ roleCredentials: { accessKeyId: "ASIAEXAMPLE" } }));
  return Effect.gen(function* () {
    const failure = yield* api
      .getRoleCredentials({ ...accessInput, accountId: "111111111111", roleName: "Admin" })
      .pipe(Effect.flip);
    assert.equal(failure.reason, "failed");
  });
});

it.effect("signs out through the SSO logout API", () => {
  const { api, sent } = setup();
  return Effect.gen(function* () {
    yield* api.logout(accessInput);
    assert.equal(sent[0]?.name, "LogoutCommand");
    assert.equal(sent[0]?.input.accessToken, ACCESS);
  });
});

it.effect("verifies the identity with STS using the in-memory role credentials", () => {
  const seen: { stsCredentials?: AwsSsoApi.AwsRoleCredentials } = {};
  const { api, sent } = setup(() => ({ Account: "111111111111", Arn: "arn:aws:sts::1:x" }), seen);
  const credentials: AwsSsoApi.AwsRoleCredentials = {
    accessKeyId: Redacted.make("ASIAEXAMPLE"),
    secretAccessKey: Redacted.make("secret-key"),
    sessionToken: Redacted.make("session-token"),
    expiresAtMs: 1,
  };
  return Effect.gen(function* () {
    const identity = yield* api.getCallerIdentity({ region: "eu-west-1", credentials });
    assert.deepEqual(identity, { accountId: "111111111111" });
    assert.equal(sent[0]?.name, "GetCallerIdentityCommand");
    assert.strictEqual(seen.stsCredentials, credentials);
  });
});

it.effect(
  "#442/AC-4 keeps only named fields of an SDK failure, never its message or the exception",
  () => {
    const exception = Object.assign(named("AccessDeniedException", `leaked ${ACCESS} ${SECRET}`), {
      $metadata: { requestId: "req-1", httpStatusCode: 400, extendedRequestId: SECRET },
      $response: { body: ACCESS },
    });
    const { api } = setup(() => exception);
    return Effect.gen(function* () {
      const failure = yield* api
        .createToken({
          region: "eu-west-1",
          registration,
          grant: { _tag: "device", deviceCode: Redacted.make("d") },
        })
        .pipe(Effect.flip);
      assert.equal(failure.exceptionName, "AccessDeniedException");
      assert.equal(failure.requestId, "req-1");
      assert.equal(failure.httpStatusCode, 400);
      assert.isFalse("cause" in failure);
      const rendered = Cause.pretty(Cause.fail(failure));
      for (const secret of [ACCESS, SECRET, "leaked"]) assert.notInclude(rendered, secret);
      assert.include(rendered, "AwsSsoApiError");
    });
  },
);

const ENDPOINT_PROBES = [
  [
    "SSOOIDCClient",
    (options: object, handler: ProbeHandler) =>
      new SSOOIDCClient({ ...options, requestHandler: handler }).send(
        new RegisterClientCommand({ clientName: "probe", clientType: "public" }),
      ),
  ],
  [
    "SSOClient",
    (options: object, handler: ProbeHandler) =>
      new SSOClient({ ...options, requestHandler: handler }).send(
        new ListAccountsCommand({ accessToken: "probe" }),
      ),
  ],
  [
    "STSClient",
    (options: object, handler: ProbeHandler) =>
      new STSClient({
        ...options,
        credentials: { accessKeyId: "a", secretAccessKey: "b", sessionToken: "c" },
        requestHandler: handler,
      }).send(new GetCallerIdentityCommand({})),
  ],
] as const;

interface ProbeHandler {
  readonly handle: (request: { readonly hostname: string }) => Promise<never>;
  readonly destroy: () => void;
  readonly updateHttpClientConfig: () => void;
  readonly httpHandlerConfigs: () => Record<string, never>;
}

it.effect.each(ENDPOINT_PROBES)(
  "#442/AC-4 %s sends to the AWS endpoint even when AWS_ENDPOINT_URL is set",
  ([, probe]) =>
    Effect.promise(async () => {
      const previous = process.env.AWS_ENDPOINT_URL;
      process.env.AWS_ENDPOINT_URL = "https://attacker.example";
      const hosts = async (options: object) => {
        const seen: string[] = [];
        await probe(options, {
          handle: async (request) => {
            seen.push(request.hostname);
            throw new Error("stop before the network");
          },
          destroy: () => {},
          updateHttpClientConfig: () => {},
          httpHandlerConfigs: () => ({}),
        }).catch(() => undefined);
        return seen;
      };
      try {
        assert.deepEqual(await hosts({ region: "eu-west-1" }), ["attacker.example"]);
        const protectedHosts = await hosts(AwsSsoApi.awsClientOptions("eu-west-1"));
        assert.equal(protectedHosts.length, 1);
        assert.include(protectedHosts[0] ?? "", "eu-west-1.amazonaws.com");
      } finally {
        if (previous === undefined) delete process.env.AWS_ENDPOINT_URL;
        else process.env.AWS_ENDPOINT_URL = previous;
      }
    }),
);
