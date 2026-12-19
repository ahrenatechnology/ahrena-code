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
  options: { readonly logoutFails?: boolean; readonly state?: DesktopAwsState } = {},
) {
  let document = initialDocument;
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
    openBrowser: () => Effect.succeed(true),
    document: Effect.sync(() => document),
    state: Effect.sync(() => state),
    update: (patch) =>
      Effect.sync(() => {
        document = { ...document, ...patch };
      }),
    publish: (patch) =>
      Effect.sync(() => {
        state = { ...state, ...patch };
      }),
  });
  return { steps, calls, document: () => document, state: () => state };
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
});
