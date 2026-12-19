import * as NodePath from "@effect/platform-node/NodePath";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsAction,
  type DesktopAwsState,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as AwsSsoApi from "./AwsSsoApi.ts";
import * as AwsSsoStore from "./AwsSsoStore.ts";
import * as DesktopAwsCloud from "./DesktopAwsCloud.ts";
import * as DesktopAwsCredentials from "./DesktopAwsCredentials.ts";

const ACCESS = "access-token-value-1234567890";
const REFRESH = "refresh-token-value-abcdefghij";
const NEW_ACCESS = "rotated-access-token-9876543210";
const CLIENT_SECRET = "client-secret-value-zzzzzzzz";
const DEVICE_CODE = "device-code-value-qqqqqqqqqq";
const SECRET_KEY = "role-secret-access-key-wwwwwwww";
const SESSION_TOKEN = "role-session-token-vvvvvvvv";
const SECRETS = [
  ACCESS,
  REFRESH,
  NEW_ACCESS,
  CLIENT_SECRET,
  DEVICE_CODE,
  SECRET_KEY,
  SESSION_TOKEN,
];

const SETUP = { startUrl: "https://corp.awsapps.com/start", region: "eu-west-1" };
// Fixed instants keep the fakes off the wall clock: valid until 2100, expired since 1970.
const VALID_UNTIL = 4_102_444_800_000;
const EXPIRED_AT = 1_000;
const CONFIG = [
  "[sso-session corp]",
  "sso_start_url = https://corp.awsapps.com/start",
  "sso_region = eu-west-1",
].join("\n");

type Document = AwsSsoStore.AwsSsoStoredDocument;

const storedDocument = (overrides: Partial<Document> = {}): Document => ({
  setup: SETUP,
  registration: {
    clientId: "client-id",
    clientSecret: Redacted.make(CLIENT_SECRET),
    expiresAtMs: VALID_UNTIL,
  },
  token: {
    accessToken: Redacted.make(ACCESS),
    refreshToken: Redacted.make(REFRESH),
    expiresAtMs: VALID_UNTIL,
  },
  selection: { accountId: "111111111111", roleName: "Admin" },
  ...overrides,
});

interface Options {
  readonly enabled?: boolean;
  readonly document?: Document;
  readonly pending?: number;
  readonly blockedPolling?: boolean;
  readonly refreshFails?: AwsSsoApi.AwsSsoApiError["reason"];
  readonly failCredentials?: boolean;
  readonly failLogout?: boolean;
  readonly failSave?: boolean;
  readonly config?: string;
  readonly accounts?: ReadonlyArray<{ accountId: string; accountName: string }>;
}

function setup(options: Options = {}) {
  let enabled = options.enabled ?? true;
  let pending = options.pending ?? 1;
  let document: Option.Option<Document> = Option.fromNullishOr(options.document);
  const calls: string[] = [];
  const inputs: Array<{ name: string; input: Record<string, unknown> }> = [];
  const opened: string[] = [];
  const writes: string[] = [];
  const logs: string[] = [];
  const apiFail = (operation: string, reason: AwsSsoApi.AwsSsoApiError["reason"]) =>
    Effect.fail(new AwsSsoApi.AwsSsoApiError({ operation, reason, exceptionName: "SdkException" }));
  const record = (name: string, input: Record<string, unknown> = {}) => {
    calls.push(name);
    inputs.push({ name, input });
  };
  const api = Layer.succeed(
    AwsSsoApi.AwsSsoApi,
    AwsSsoApi.AwsSsoApi.of({
      registerClient: (input) => {
        record("registerClient", { ...input });
        return Effect.succeed({
          clientId: "client-id",
          clientSecret: Redacted.make(CLIENT_SECRET),
          expiresAtMs: VALID_UNTIL,
        });
      },
      startDeviceAuthorization: (input) => {
        record("startDeviceAuthorization", { startUrl: input.startUrl });
        return Effect.succeed({
          deviceCode: Redacted.make(DEVICE_CODE),
          userCode: "ABCD-EFGH",
          verificationUri: "https://device.sso.eu-west-1.amazonaws.com/",
          verificationUriComplete:
            "https://device.sso.eu-west-1.amazonaws.com/?user_code=ABCD-EFGH",
          expiresInSeconds: 600,
          intervalSeconds: 0,
        });
      },
      createToken: (input) => {
        record("createToken", { grant: input.grant._tag });
        if (input.grant._tag === "refresh") {
          return options.refreshFails
            ? apiFail("CreateToken", options.refreshFails)
            : Effect.succeed({
                accessToken: Redacted.make(NEW_ACCESS),
                refreshToken: null,
                expiresAtMs: VALID_UNTIL,
              });
        }
        if (options.blockedPolling) return apiFail("CreateToken", "authorization-pending");
        if (pending > 0) {
          pending -= 1;
          return apiFail("CreateToken", "authorization-pending");
        }
        return Effect.succeed({
          accessToken: Redacted.make(ACCESS),
          refreshToken: Redacted.make(REFRESH),
          expiresAtMs: VALID_UNTIL,
        });
      },
      listAccounts: (input) => {
        record("listAccounts", { token: Redacted.value(input.accessToken) });
        return Effect.succeed(
          options.accounts ?? [
            { accountId: "111111111111", accountName: "prod" },
            { accountId: "222222222222", accountName: "dev" },
          ],
        );
      },
      listAccountRoles: (input) => {
        record("listAccountRoles", { accountId: input.accountId });
        return Effect.succeed(["Admin", "ReadOnly"]);
      },
      getRoleCredentials: (input) => {
        record("getRoleCredentials", {
          token: Redacted.value(input.accessToken),
          roleName: input.roleName,
        });
        return options.failCredentials
          ? apiFail("GetRoleCredentials", "failed")
          : Effect.succeed({
              accessKeyId: Redacted.make("ASIAEXAMPLEKEYID1234"),
              secretAccessKey: Redacted.make(SECRET_KEY),
              sessionToken: Redacted.make(SESSION_TOKEN),
              expiresAtMs: VALID_UNTIL,
            });
      },
      logout: (input) => {
        record("logout", { token: Redacted.value(input.accessToken) });
        return options.failLogout ? apiFail("Logout", "failed") : Effect.void;
      },
      getCallerIdentity: (input) => {
        record("getCallerIdentity", { region: input.region });
        return Effect.succeed({ accountId: lastRoleAccount });
      },
    }),
  );
  let lastRoleAccount = "111111111111";
  const original = api;
  void original;
  const store = Layer.succeed(
    AwsSsoStore.AwsSsoStore,
    AwsSsoStore.AwsSsoStore.of({
      load: Effect.sync(() => document),
      save: (next) =>
        options.failSave
          ? Effect.fail(new AwsSsoStore.AwsSsoStoreError({ reason: "unavailable" }))
          : Effect.sync(() => {
              document = Option.some(next);
            }),
    }),
  );
  const shell = Layer.mock(ElectronShell.ElectronShell)({
    openExternal: (url) => Effect.sync(() => (opened.push(String(url)), true)),
  });
  const fileSystem = FileSystem.layerNoop({
    readFileString: (path) =>
      path === "/home/ada/.aws/config"
        ? Effect.succeed(options.config ?? CONFIG)
        : Effect.fail(
            PlatformError.systemError({ _tag: "NotFound", module: "FileSystem", method: "read" }),
          ),
    writeFile: (path) => Effect.sync(() => void writes.push(path)),
    writeFileString: (path) => Effect.sync(() => void writes.push(path)),
  });
  const logger = Logger.layer([
    Logger.make((entry) => {
      logs.push(JSON.stringify(entry.message) + JSON.stringify(entry.cause ?? ""));
    }),
  ]);
  const layer = DesktopAwsCloud.layer.pipe(
    Layer.provideMerge(DesktopAwsCredentials.layer),
    Layer.provide(
      Layer.mergeAll(
        api,
        store,
        shell,
        fileSystem,
        NodePath.layerPosix,
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          homeDirectory: "/home/ada",
        } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]), // The service has dozens of members and the cloud service reads only homeDirectory.
        Layer.mock(DesktopClientSettings.DesktopClientSettings, {
          get: Effect.sync(() =>
            Option.some({ ...DEFAULT_CLIENT_SETTINGS, cloudConnectionsEnabled: enabled }),
          ),
        }),
      ),
    ),
    Layer.provideMerge(logger),
  );
  return {
    layer,
    calls,
    inputs,
    opened,
    writes,
    logs,
    document: () => document,
    setEnabled: (value: boolean) => {
      enabled = value;
    },
    setRoleAccount: (value: string) => {
      lastRoleAccount = value;
    },
  };
}

type Fixture = ReturnType<typeof setup>;

/** Subscribes now; the returned effect resolves with the first state, past or future, that satisfies the predicate. */
const watch = (predicate: (state: DesktopAwsState) => boolean) =>
  Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const reached = yield* Deferred.make<DesktopAwsState>();
    const seen: DesktopAwsState[] = [];
    yield* cloud.subscribe((state) => {
      seen.push(state);
      return predicate(state) ? Deferred.succeed(reached, state).pipe(Effect.asVoid) : Effect.void;
    });
    return Effect.gen(function* () {
      const current = yield* cloud.getState;
      return predicate(current)
        ? { state: current, seen }
        : { state: yield* Deferred.await(reached), seen };
    });
  });

const until = (predicate: (state: DesktopAwsState) => boolean) =>
  watch(predicate).pipe(Effect.flatten);

const act = (action: DesktopAwsAction, predicate: (state: DesktopAwsState) => boolean) =>
  Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const wait = yield* watch(predicate);
    yield* cloud.control(action);
    return yield* wait;
  });

const isCalled = (fixture: Fixture, name: string) => fixture.calls.includes(name);
const noSecrets = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const secret of SECRETS) assert.notInclude(text, secret);
};
const configure = (cloud: DesktopAwsCloud.DesktopAwsCloud["Service"]) =>
  cloud.control({ action: "configure", ...SETUP });

it.live("does not call AWS or read anything when Labs is disabled", () => {
  const fixture = setup({ enabled: false });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    assert.equal((yield* cloud.getState).status, "disabled");
    yield* cloud.refresh;
    yield* cloud.control({ action: "sign-in" });
    assert.equal((yield* cloud.control({ action: "configure", ...SETUP })).status, "disabled");
    assert.lengthOf(fixture.calls, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("#442/AC-1 imports sso-session profiles read-only and configures from one", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const refreshed = yield* cloud.refresh;
    assert.equal(refreshed.status, "needs-setup");
    assert.deepEqual(refreshed.importable, [{ name: "corp", ...SETUP }]);
    const imported = yield* cloud.control({ action: "import", sessionName: "corp" });
    assert.equal(imported.status, "signed-out");
    assert.deepEqual(imported.setup, SETUP);
    assert.lengthOf(fixture.calls, 0);
    assert.equal(
      (yield* cloud.control({ action: "import", sessionName: "nope" })).problem,
      "unknown-selection",
    );
    assert.deepEqual(
      Option.map(fixture.document(), (doc) => doc.setup),
      Option.some(SETUP),
    );
    assert.lengthOf(fixture.writes, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.live(
  "#442/AC-1 signs in with the device flow, picks an account and a role, and verifies",
  () => {
    const fixture = setup({ pending: 2 });
    return Effect.gen(function* () {
      const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
      const credentials = yield* DesktopAwsCredentials.DesktopAwsCredentials;
      assert.equal((yield* configure(cloud)).status, "signed-out");
      const signedIn = yield* act({ action: "sign-in" }, (s) => s.status === "choosing-account");
      assert.deepEqual(fixture.calls, [
        "registerClient",
        "startDeviceAuthorization",
        "createToken",
        "createToken",
        "createToken",
        "listAccounts",
      ]);
      assert.deepEqual(fixture.opened, [
        "https://device.sso.eu-west-1.amazonaws.com/?user_code=ABCD-EFGH",
      ]);
      assert.isNull(signedIn.state.deviceCode);
      assert.deepEqual(
        signedIn.state.accounts.map((account) => account.accountId),
        ["111111111111", "222222222222"],
      );
      const roles = yield* act(
        { action: "select-account", accountId: "111111111111" },
        (s) => s.status === "choosing-role",
      );
      assert.deepEqual(roles.state.roles, ["Admin", "ReadOnly"]);
      const ready = yield* act(
        { action: "select-role", accountId: "111111111111", roleName: "Admin" },
        (s) => s.status === "ready",
      );
      assert.equal(ready.state.session?.accountId, "111111111111");
      assert.equal(ready.state.session?.roleName, "Admin");
      assert.equal(ready.state.session?.expiresAt, "2100-01-01T00:00:00.000Z");
      assert.isTrue(isCalled(fixture, "getCallerIdentity"));
      const stored = Option.getOrThrow(fixture.document());
      assert.equal(Redacted.value(stored.token!.accessToken), ACCESS);
      assert.deepEqual(stored.selection, { accountId: "111111111111", roleName: "Admin" });
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(credentials.environment)));
      noSecrets([signedIn.seen, roles.seen, ready.seen, ready.state]);
      assert.lengthOf(fixture.writes, 0);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.live(
  "skips the browser when the stored token is still valid and the selection is remembered",
  () => {
    const fixture = setup({ document: storedDocument() });
    return Effect.gen(function* () {
      const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
      assert.equal((yield* cloud.getState).status, "signed-out");
      const ready = yield* act({ action: "sign-in" }, (s) => s.status === "ready");
      assert.equal(ready.state.session?.roleName, "Admin");
      assert.deepEqual(fixture.opened, []);
      assert.isFalse(isCalled(fixture, "registerClient"));
      assert.isFalse(isCalled(fixture, "startDeviceAuthorization"));
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.live("#442/AC-1 refreshes an expired access token when AWS allows it", () => {
  const expired = storedDocument();
  const fixture = setup({
    document: { ...expired, token: { ...expired.token!, expiresAtMs: EXPIRED_AT } },
  });
  return Effect.gen(function* () {
    const ready = yield* act({ action: "sign-in" }, (s) => s.status === "ready");
    assert.equal(ready.state.session?.accountId, "111111111111");
    assert.deepEqual(fixture.inputs.find((i) => i.name === "createToken")?.input, {
      grant: "refresh",
    });
    assert.deepEqual(fixture.opened, []);
    const stored = Option.getOrThrow(fixture.document());
    assert.equal(Redacted.value(stored.token!.accessToken), NEW_ACCESS);
    assert.equal(Redacted.value(stored.token!.refreshToken!), REFRESH);
    noSecrets(ready.seen);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("falls back to the device flow when AWS refuses the refresh token", () => {
  const expired = storedDocument();
  const fixture = setup({
    document: { ...expired, token: { ...expired.token!, expiresAtMs: EXPIRED_AT } },
    refreshFails: "invalid-grant",
    pending: 0,
  });
  return Effect.gen(function* () {
    const ready = yield* act({ action: "sign-in" }, (s) => s.status === "ready");
    assert.isTrue(isCalled(fixture, "startDeviceAuthorization"));
    assert.lengthOf(fixture.opened, 1);
    assert.equal(ready.state.problem, null);
  }).pipe(Effect.provide(fixture.layer));
});

it.live(
  "#442/AC-1 #442/AC-2 signs out through the SSO logout API and deletes the stored token",
  () => {
    const fixture = setup({ document: storedDocument() });
    return Effect.gen(function* () {
      const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
      const credentials = yield* DesktopAwsCredentials.DesktopAwsCredentials;
      yield* act({ action: "sign-in" }, (s) => s.status === "ready");
      const out = yield* act({ action: "sign-out" }, (s) => s.status === "signed-out");
      assert.deepEqual(fixture.inputs.find((i) => i.name === "logout")?.input, { token: ACCESS });
      const stored = Option.getOrThrow(fixture.document());
      assert.isNull(stored.token);
      assert.isNull(stored.registration);
      assert.deepEqual(stored.setup, SETUP);
      assert.isNull(out.state.session);
      assert.isTrue(Exit.isFailure(yield* Effect.exit(credentials.environment)));
      assert.equal((yield* cloud.getState).status, "signed-out");
      noSecrets(out.seen);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.live("deletes the stored token even when the logout request fails", () => {
  const fixture = setup({ document: storedDocument(), failLogout: true });
  return Effect.gen(function* () {
    const out = yield* act(
      { action: "sign-out" },
      (s) => s.status === "signed-out" && s.problem === null,
    );
    assert.isNull(Option.getOrThrow(fixture.document()).token);
    assert.isTrue(isCalled(fixture, "logout"));
    assert.equal(out.state.status, "signed-out");
    for (const line of fixture.logs) for (const secret of SECRETS) assert.notInclude(line, secret);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("cancels a pending sign-in without calling logout", () => {
  const fixture = setup({ document: storedDocument({ token: null }), blockedPolling: true });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const waiting = yield* watch((s) => s.deviceCode !== null);
    yield* cloud.control({ action: "sign-in" });
    const shown = yield* waiting;
    assert.equal(shown.state.deviceCode?.userCode, "ABCD-EFGH");
    assert.equal((yield* cloud.control({ action: "sign-in" })).problem, "busy");
    const cancelled = yield* act({ action: "cancel" }, (s) => s.problem === "cancelled");
    assert.equal(cancelled.state.status, "signed-out");
    assert.isNull(cancelled.state.deviceCode);
    assert.isFalse(isCalled(fixture, "logout"));
  }).pipe(Effect.provide(fixture.layer));
});

it.live("cancels a pending sign-in when Labs is turned off", () => {
  const fixture = setup({ document: storedDocument({ token: null }), blockedPolling: true });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const waiting = yield* watch((s) => s.deviceCode !== null);
    yield* cloud.control({ action: "sign-in" });
    yield* waiting;
    fixture.setEnabled(false);
    yield* cloud.configure;
    fixture.setEnabled(true);
    const settled = yield* until((s) => s.problem === "cancelled");
    assert.equal(settled.state.status, "signed-out");
  }).pipe(Effect.provide(fixture.layer));
});

it.live("#442/AC-4 reports only a problem code and logs no secret when AWS fails", () => {
  const fixture = setup({ document: storedDocument(), failCredentials: true });
  return Effect.gen(function* () {
    const failed = yield* act({ action: "sign-in" }, (s) => s.problem === "failed");
    assert.equal(failed.state.status, "choosing-account");
    noSecrets([failed.seen, failed.state]);
    for (const line of fixture.logs) for (const secret of SECRETS) assert.notInclude(line, secret);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("rejects selections the listing did not offer", () => {
  const fixture = setup({ document: storedDocument({ selection: null }) });
  return Effect.gen(function* () {
    yield* act({ action: "sign-in" }, (s) => s.status === "choosing-account");
    const unknownAccount = yield* act(
      { action: "select-account", accountId: "999999999999" },
      (s) => s.problem === "unknown-selection",
    );
    assert.equal(unknownAccount.state.status, "choosing-account");
    const unknownRole = yield* act(
      { action: "select-role", accountId: "111111111111", roleName: "Admin" },
      (s) => s.problem === "unknown-selection",
    );
    assert.equal(unknownRole.state.status, "choosing-account");
    assert.isFalse(isCalled(fixture, "getRoleCredentials"));
  }).pipe(Effect.provide(fixture.layer));
});

it.live("does not trust a role whose identity belongs to another account", () => {
  const fixture = setup({ document: storedDocument() });
  fixture.setRoleAccount("999999999999");
  return Effect.gen(function* () {
    const credentials = yield* DesktopAwsCredentials.DesktopAwsCredentials;
    const failed = yield* act({ action: "verify" }, (s) => s.problem === "failed");
    assert.notEqual(failed.state.status, "ready");
    assert.isTrue(Exit.isFailure(yield* Effect.exit(credentials.environment)));
  }).pipe(Effect.provide(fixture.layer));
});

it.live("keeps working in memory and says so when safeStorage cannot persist", () => {
  const fixture = setup({ failSave: true, pending: 0 });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    yield* configure(cloud);
    const reached = yield* act({ action: "sign-in" }, (s) => s.status === "choosing-account");
    assert.equal(reached.state.problem, "storage-unavailable");
    assert.lengthOf(fixture.writes, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("logs the old session out when the setup changes", () => {
  const fixture = setup({ document: storedDocument() });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const moved = yield* act(
      { action: "configure", startUrl: "https://other.awsapps.com/start", region: "us-east-1" },
      (s) => s.setup?.region === "us-east-1" && s.status === "signed-out",
    );
    assert.deepEqual(moved.state.setup, {
      startUrl: "https://other.awsapps.com/start",
      region: "us-east-1",
    });
    assert.isTrue(isCalled(fixture, "logout"));
    const stored = Option.getOrThrow(fixture.document());
    assert.isNull(stored.token);
    assert.isNull(stored.selection);
    assert.equal((yield* cloud.getState).setup?.region, "us-east-1");
  }).pipe(Effect.provide(fixture.layer));
});
