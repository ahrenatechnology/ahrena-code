import { assert, describe, it } from "@effect/vitest";
import type { DesktopAwsState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";

import { AwsSsoApiError, type AwsSsoApi } from "./AwsSsoApi.ts";
import * as AwsSignInSteps from "./AwsSignInSteps.ts";
import type { AwsSsoStoredDocument } from "./AwsSsoStore.ts";

const unused = () => Effect.die("unused in this test");

const initialDocument: AwsSsoStoredDocument = {
  setup: { startUrl: "https://corp.awsapps.com/start", region: "eu-west-1" },
  registration: null,
  token: {
    accessToken: Redacted.make("access-token-value-1234567890"),
    refreshToken: null,
    expiresAtMs: 4_102_444_800_000,
  },
  selection: null,
};

const baseState: DesktopAwsState = {
  status: "signed-out",
  setup: initialDocument.setup,
  importable: [],
  deviceCode: null,
  accounts: [],
  selectedAccountId: null,
  roles: [],
  session: null,
  problem: null,
};

function harness(
  options: {
    readonly logoutFails?: boolean;
    readonly state?: DesktopAwsState;
    readonly api?: Partial<AwsSsoApi["Service"]>;
    readonly withoutToken?: boolean;
  } = {},
) {
  let document =
    options.withoutToken === true ? { ...initialDocument, token: null } : initialDocument;
  const opened: string[] = [];
  const published: Array<Partial<DesktopAwsState>> = [];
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
    credentials: {
      set: unused,
      clear: Effect.sync(() => {
        calls.push("clear");
      }),
      environment: unused(),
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
        assert.deepStrictEqual(h.calls, ["logout", "clear"]);
        assert.strictEqual(h.document().token, null);
        assert.strictEqual(h.state().status, "signed-out");
      }),
  );

  it.effect("#442/AC-2 still removes the stored token when the logout request fails", () =>
    Effect.gen(function* () {
      const h = harness({ logoutFails: true });
      yield* h.steps.signOut;
      assert.deepStrictEqual(h.calls, ["logout", "clear"]);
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
});
