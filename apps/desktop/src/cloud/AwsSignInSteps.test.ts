import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { DesktopAwsFlow } from "@t3tools/contracts";

import { AwsSsoApiError, type AwsSsoApi } from "./AwsSsoApi.ts";
import * as AwsSignInSteps from "./AwsSignInSteps.ts";
import type { AwsSessionRecord } from "./AwsSsoStore.ts";

const unused = () => Effect.die("unused in this test");
const encodeFlow = Schema.encodeUnknownSync(DesktopAwsFlow);

const initialDocument: AwsSessionRecord = {
  id: "corp",
  setup: { startUrl: "https://corp.awsapps.com/start", region: "eu-west-1" },
  registration: null,
  token: {
    accessToken: Redacted.make("access-token-value-1234567890"),
    refreshToken: null,
    expiresAtMs: 4_102_444_800_000,
  },
  selection: null,
  profiles: [{ name: "imported", accountId: "333333333333", roleName: "ReadOnly" }],
};

const baseState: AwsSignInSteps.AwsFlowView = {
  sessionId: "corp",
  status: "signed-out",
  deviceCode: null,
  accounts: [],
  selectedAccountId: null,
  roles: [],
  session: null,
};

function harness(
  options: {
    readonly logoutFails?: boolean;
    readonly state?: AwsSignInSteps.AwsFlowView;
    readonly api?: Partial<AwsSsoApi["Service"]>;
    readonly withoutToken?: boolean;
  } = {},
) {
  let document =
    options.withoutToken === true ? { ...initialDocument, token: null } : initialDocument;
  const opened: string[] = [];
  const published: Array<Partial<AwsSignInSteps.AwsFlowView>> = [];
  let state = options.state ?? baseState;
  const calls: string[] = [];
  const api: AwsSsoApi["Service"] = {
    registerClient: unused,
    startDeviceAuthorization: unused,
    createToken: unused,
    listAccounts: unused,
    listAccountRoles: () => {
      calls.push("listAccountRoles");
      return Effect.succeed([]);
    },
    getRoleCredentials: unused,
    getCallerIdentity: unused,
    logout: () => {
      calls.push("logout");
      return options.logoutFails === true
        ? Effect.fail(new AwsSsoApiError({ operation: "Logout", reason: "failed" }))
        : Effect.void;
    },
    ...options.api,
  };
  const steps = AwsSignInSteps.makeAwsSignInSteps({
    api,
    sessionId: "corp",
    credentials: {
      set: (input) =>
        Effect.sync(() => {
          calls.push(`set:${input.sessionId}/${input.accountId}/${input.roleName}`);
        }),
      clear: (sessionId) =>
        Effect.sync(() => {
          calls.push(`clear:${sessionId}`);
        }),
      environment: unused,
      command: unused,
    },
    openBrowser: (url) =>
      Effect.sync(() => {
        opened.push(url);
        return true;
      }),
    document: Effect.sync(() => document),
    state: Effect.sync(() => state),
    update: (patch) =>
      Effect.sync(() => {
        document = { ...document, ...patch };
      }),
    publish: (patch) =>
      Effect.sync(() => {
        published.push(patch);
        state = { ...state, ...patch };
      }),
  });
  return { steps, calls, opened, published, document: () => document, state: () => state };
}

describe("AwsSignInSteps", () => {
  it.effect.each([
    { reason: "denied", problem: "denied" },
    { reason: "expired", problem: "expired" },
    { reason: "unauthorized", problem: "expired" },
    { reason: "invalid-grant", problem: "expired" },
    { reason: "failed", problem: "failed" },
    { reason: "slow-down", problem: "failed" },
  ] as const)("#442/AC-1 maps the $reason failure to the $problem problem", ({ reason, problem }) =>
    Effect.sync(() => {
      assert.strictEqual(AwsSignInSteps.problemFor(reason), problem);
    }),
  );

  it.effect(
    "#442/AC-2 signs out by revoking the token, clearing credentials and the stored token",
    () =>
      Effect.gen(function* () {
        const h = harness();
        yield* h.steps.signOut;
        assert.deepStrictEqual(h.calls, ["logout", "clear:corp"]);
        assert.strictEqual(h.document().token, null);
        assert.strictEqual(h.state().status, "signed-out");
      }),
  );

  it.effect("#442/AC-2 still removes the stored token when the logout request fails", () =>
    Effect.gen(function* () {
      const h = harness({ logoutFails: true });
      yield* h.steps.signOut;
      assert.deepStrictEqual(h.calls, ["logout", "clear:corp"]);
      assert.strictEqual(h.document().token, null);
    }),
  );

  it.effect("#442/AC-3 refuses an account that was not offered, without calling AWS", () =>
    Effect.gen(function* () {
      const h = harness({
        state: {
          ...baseState,
          status: "choosing-account",
          accounts: [{ accountId: "111111111111", accountName: "Prod" }],
        },
      });
      const exit = yield* Effect.exit(h.steps.selectAccount("222222222222"));
      assert.isTrue(Exit.isFailure(exit));
      assert.deepStrictEqual(h.calls, []);
    }),
  );

  it.effect("#442/INP-9 publishes at most the contract's accounts and roles", () =>
    Effect.gen(function* () {
      const many = (count: number) =>
        Array.from({ length: count }, (_, index) => ({
          accountId: String(index).padStart(12, "0"),
          accountName: `Account ${index}`,
        }));
      const h = harness({
        api: {
          listAccounts: () => Effect.succeed(many(501)),
          listAccountRoles: () =>
            Effect.succeed(Array.from({ length: 201 }, (_, index) => `Role${index}`)),
        },
      });
      yield* h.steps.signIn;
      const encodeView = () => {
        const view = h.state();
        return encodeFlow({
          sessionId: view.sessionId,
          step: "choosing-account",
          deviceCode: null,
          accounts: view.accounts,
          selectedAccountId: view.selectedAccountId,
          roles: view.roles,
        });
      };
      assert.lengthOf(h.state().accounts, 500);
      assert.doesNotThrow(encodeView);
      yield* h.steps.selectAccount("000000000000");
      assert.lengthOf(h.state().roles, 200);
      assert.doesNotThrow(encodeView);
    }),
  );

  it.effect.each([
    ["https://device.sso.eu-west-1.amazonaws.com/?user_code=ABCD", true],
    ["https://device.sso.cn-north-1.amazonaws.com.cn/", false],
    ["https://corp.awsapps.com/start/#/device", true],
    ["https://corp.awsapps.com.cn/start", true],
    ["http://device.sso.eu-west-1.amazonaws.com/", false],
    ["https://user:pw@device.sso.eu-west-1.amazonaws.com/", false],
    ["https://device.sso.us-east-1.amazonaws.com/", false],
    ["https://device.sso.eu-west-1.amazonaws.com.evil.example/", false],
    ["https://evilawsapps.com/", false],
    ["https://evil.example/corp.awsapps.com", false],
    ["javascript:alert(1)", false],
    ["not a url", false],
  ] as const)("#442/AC-4 trusts %s: %s", ([url, trusted]) =>
    Effect.sync(() => {
      assert.strictEqual(AwsSignInSteps.isTrustedVerificationUrl(url, "eu-west-1"), trusted);
    }),
  );

  it.effect("#442/AC-4 never publishes or opens a verification URL outside AWS", () =>
    Effect.gen(function* () {
      const h = harness({
        withoutToken: true,
        api: {
          registerClient: () =>
            Effect.succeed({
              clientId: "c",
              clientSecret: Redacted.make("s"),
              expiresAtMs: 4_102_444_800_000,
            }),
          startDeviceAuthorization: () =>
            Effect.succeed({
              deviceCode: Redacted.make("d"),
              userCode: "ABCD-EFGH",
              verificationUri: "https://device.sso.eu-west-1.amazonaws.com/",
              verificationUriComplete: "https://evil.example/?user_code=ABCD-EFGH",
              expiresInSeconds: 600,
              intervalSeconds: 5,
            }),
        },
      });
      const failure = yield* h.steps.signIn.pipe(Effect.flip);
      assert.strictEqual(failure.problem, "failed");
      assert.deepStrictEqual(h.opened, []);
      assert.isFalse(h.published.some((patch) => patch.deviceCode !== undefined));
    }),
  );

  it.effect(
    "#445/AC-2 publishes the instant the device code expires, from the lifetime AWS granted",
    () =>
      Effect.gen(function* () {
        const h = harness({
          withoutToken: true,
          api: {
            registerClient: () =>
              Effect.succeed({
                clientId: "c",
                clientSecret: Redacted.make("s"),
                expiresAtMs: 4_102_444_800_000,
              }),
            startDeviceAuthorization: () =>
              Effect.succeed({
                deviceCode: Redacted.make("d"),
                userCode: "ABCD-EFGH",
                verificationUri: "https://device.sso.eu-west-1.amazonaws.com/",
                verificationUriComplete: "https://device.sso.eu-west-1.amazonaws.com/?c=1",
                expiresInSeconds: 300,
                intervalSeconds: 5,
              }),
          },
        });
        const fiber = yield* h.steps.signIn.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.yieldNow;
        // The test clock starts at the epoch, so five minutes of life ends at 00:05:00.
        assert.deepStrictEqual(h.published[0]?.deviceCode, {
          userCode: "ABCD-EFGH",
          verificationUri: "https://device.sso.eu-west-1.amazonaws.com/",
          expiresAt: "1970-01-01T00:05:00.000Z",
        });
        yield* Fiber.interrupt(fiber);
      }),
  );

  const activation = {
    getRoleCredentials: () =>
      Effect.succeed({
        accessKeyId: Redacted.make("ASIAEXAMPLE"),
        secretAccessKey: Redacted.make("secret"),
        sessionToken: Redacted.make("session"),
        expiresAtMs: 4_102_444_800_000,
      }),
    getCallerIdentity: () => Effect.succeed({ accountId: "111111111111" }),
  } satisfies Partial<AwsSsoApi["Service"]>;

  it.effect(
    "#442/AC-3 activates a chosen role per session and remembers the pair as a profile",
    () =>
      Effect.gen(function* () {
        const h = harness({
          api: activation,
          state: {
            ...baseState,
            status: "choosing-role",
            accounts: [{ accountId: "111111111111", accountName: "Prod" }],
            selectedAccountId: "111111111111",
            roles: ["Admin"],
          },
        });
        yield* h.steps.selectRole("111111111111", "Admin");
        assert.deepStrictEqual(h.calls, ["set:corp/111111111111/Admin"]);
        assert.deepStrictEqual(h.document().selection, {
          accountId: "111111111111",
          roleName: "Admin",
          accountName: "Prod",
        });
        assert.deepStrictEqual(h.document().profiles, [
          { name: "imported", accountId: "333333333333", roleName: "ReadOnly" },
          { name: "Prod / Admin", accountId: "111111111111", roleName: "Admin" },
        ]);
      }),
  );

  it.effect(
    "#442/AC-3 activates a profile already known for the session without listing accounts",
    () =>
      Effect.gen(function* () {
        const h = harness({
          api: {
            ...activation,
            getCallerIdentity: () => Effect.succeed({ accountId: "333333333333" }),
          },
        });
        yield* h.steps.selectRole("333333333333", "ReadOnly");
        assert.deepStrictEqual(h.calls, ["set:corp/333333333333/ReadOnly"]);
        assert.lengthOf(h.document().profiles, 1);
      }),
  );

  it.effect("#442/AC-3 refuses a role that is neither offered nor a known profile", () =>
    Effect.gen(function* () {
      const h = harness({ api: activation });
      const exit = yield* Effect.exit(h.steps.selectRole("999999999999", "Admin"));
      assert.isTrue(Exit.isFailure(exit));
      assert.deepStrictEqual(h.calls, []);
    }),
  );
});
