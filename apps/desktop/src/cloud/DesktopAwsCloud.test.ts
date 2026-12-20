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
const OTHER_ACCESS = "other-access-token-value-5555555";
const SECRETS = [
  ACCESS,
  OTHER_ACCESS,
  REFRESH,
  NEW_ACCESS,
  CLIENT_SECRET,
  DEVICE_CODE,
  SECRET_KEY,
  SESSION_TOKEN,
];

const CORP = { startUrl: "https://corp.awsapps.com/start", region: "eu-west-1" };
const OTHER = { startUrl: "https://other.awsapps.com/start", region: "us-east-1" };
// Fixed instants keep the fakes off the wall clock: valid until 2100, expired since 1970.
const VALID_UNTIL = 4_102_444_800_000;
const EXPIRED_AT = 1_000;
const CONFIG = [
  "[sso-session corp]",
  "sso_start_url = https://corp.awsapps.com/start",
  "sso_region = eu-west-1",
  "[sso-session other]",
  "sso_start_url = https://other.awsapps.com/start",
  "sso_region = us-east-1",
  "[profile corp-prod]",
  "sso_session = corp",
  "sso_account_id = 111111111111",
  "sso_role_name = Admin",
  "[profile corp-dev]",
  "sso_session = corp",
  "sso_account_id = 222222222222",
  "sso_role_name = ReadOnly",
  "[profile other-ops]",
  "sso_session = other",
  "sso_account_id = 333333333333",
  "sso_role_name = Ops",
].join("\n");

type Document = AwsSsoStore.AwsSsoStoredDocument;
type SessionRecord = AwsSsoStore.AwsSessionRecord;

const session = (id: string, overrides: Partial<SessionRecord> = {}): SessionRecord => ({
  id,
  setup: id === "other" ? OTHER : CORP,
  registration: {
    clientId: "client-id",
    clientSecret: Redacted.make(CLIENT_SECRET),
    expiresAtMs: VALID_UNTIL,
  },
  token: {
    accessToken: Redacted.make(id === "other" ? OTHER_ACCESS : ACCESS),
    refreshToken: Redacted.make(REFRESH),
    expiresAtMs: VALID_UNTIL,
  },
  selection: { accountId: "111111111111", roleName: "Admin" },
  profiles: [{ name: "prod / Admin", accountId: "111111111111", roleName: "Admin" }],
  ...overrides,
});

const documentOf = (...sessions: ReadonlyArray<SessionRecord>): Document => ({ sessions });
const loggedOut = (id: string): SessionRecord =>
  session(id, { registration: null, token: null, selection: null });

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

const entry = (state: DesktopAwsState, id: string) => state.sessions.find((s) => s.id === id);
const stepOf = (state: DesktopAwsState) => state.flow?.step ?? null;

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

/** Runs the action and waits for a state that satisfies the predicate once the operation has settled. */
const act = (action: DesktopAwsAction, predicate: (state: DesktopAwsState) => boolean) =>
  Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const wait = yield* watch((state) => state.status === "idle" && predicate(state));
    yield* cloud.control(action);
    return yield* wait;
  });

const isCalled = (fixture: Fixture, name: string) => fixture.calls.includes(name);
const noSecrets = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const secret of SECRETS) assert.notInclude(text, secret);
};
const noSecretLogs = (fixture: Fixture) => {
  for (const line of fixture.logs) for (const secret of SECRETS) assert.notInclude(line, secret);
};
const corpReady = (state: DesktopAwsState) =>
  entry(state, "corp")?.status === "valid" && state.flow === null && state.status === "idle";
const profileOf = (id: string, accountId = "111111111111", roleName = "Admin") => ({
  sessionId: id,
  accountId,
  roleName,
});

it.live("does not call AWS or read anything when Labs is disabled", () => {
  const fixture = setup({ enabled: false });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    assert.equal((yield* cloud.getState).status, "disabled");
    yield* cloud.refresh;
    yield* cloud.control({ action: "sign-in", sessionId: "corp" });
    const added = yield* cloud.control({ action: "add-session", sessionId: "corp", ...CORP });
    assert.equal(added.status, "disabled");
    assert.lengthOf(added.sessions, 0);
    assert.lengthOf(fixture.calls, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.live(
  "#442/AC-1 imports every session and its profiles from ~/.aws/config at once, read-only",
  () => {
    const fixture = setup();
    return Effect.gen(function* () {
      const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
      const refreshed = yield* cloud.refresh;
      assert.deepEqual(
        refreshed.importable.map((found) => found.name),
        ["corp", "other"],
      );
      assert.lengthOf(refreshed.sessions, 0);
      const imported = yield* cloud.control({ action: "import" });
      assert.deepEqual(
        imported.sessions.map((s) => [s.id, s.status, s.profiles.map((p) => p.name)]),
        [
          ["corp", "signed-out", ["corp-prod", "corp-dev"]],
          ["other", "signed-out", ["other-ops"]],
        ],
      );
      assert.deepEqual(imported.sessions[1]?.setup, OTHER);
      assert.lengthOf(imported.importable, 0);
      assert.lengthOf(Option.getOrThrow(fixture.document()).sessions, 2);
      assert.lengthOf(fixture.calls, 0);
      assert.lengthOf(fixture.writes, 0);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.live("adds the profiles of ~/.aws/config to a session that already exists", () => {
  const fixture = setup({ document: documentOf(loggedOut("corp")) });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const refreshed = yield* cloud.refresh;
    assert.deepEqual(
      refreshed.importable.map((found) => found.name),
      ["corp", "other"],
    );
    const imported = yield* cloud.control({ action: "import" });
    assert.deepEqual(
      imported.sessions.map((s) => s.id),
      ["corp", "other"],
    );
    assert.lengthOf(entry(imported, "corp")?.profiles ?? [], 2);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("adds, rejects duplicates, caps and removes sessions", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const added = yield* cloud.control({ action: "add-session", sessionId: "corp", ...CORP });
    assert.deepEqual(
      added.sessions.map((s) => [s.id, s.status, s.expiresAt]),
      [["corp", "signed-out", null]],
    );
    const again = yield* cloud.control({ action: "add-session", sessionId: "corp", ...OTHER });
    assert.equal(again.problem, "session-exists");
    assert.deepEqual(entry(again, "corp")?.setup, CORP);
    for (let index = 1; index < 32; index += 1)
      yield* cloud.control({ action: "add-session", sessionId: `s${index}`, ...CORP });
    const over = yield* cloud.control({ action: "add-session", sessionId: "extra", ...CORP });
    assert.equal(over.problem, "too-many-sessions");
    assert.lengthOf(over.sessions, 32);
    const removed = yield* cloud.control({ action: "remove-session", sessionId: "s1" });
    assert.lengthOf(removed.sessions, 31);
    assert.isUndefined(entry(removed, "s1"));
    assert.isFalse(isCalled(fixture, "logout"));
  }).pipe(Effect.provide(fixture.layer));
});

it.live("answers unknown-session for an action on a session that does not exist", () => {
  const fixture = setup();
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const actions: ReadonlyArray<DesktopAwsAction> = [
      { action: "sign-in", sessionId: "nope" },
      { action: "select-account", sessionId: "nope", accountId: "111111111111" },
      { action: "select-role", sessionId: "nope", accountId: "111111111111", roleName: "Admin" },
      { action: "verify", sessionId: "nope" },
      { action: "sign-out", sessionId: "nope" },
      { action: "remove-session", sessionId: "nope" },
    ];
    for (const action of actions)
      assert.equal((yield* cloud.control(action)).problem, "unknown-session");
    assert.lengthOf(fixture.calls, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.live(
  "#442/AC-1 signs in with the device flow, picks an account and a role, and verifies",
  () => {
    const fixture = setup({ document: documentOf(loggedOut("corp")), pending: 2 });
    return Effect.gen(function* () {
      const credentials = yield* DesktopAwsCredentials.DesktopAwsCredentials;
      const signedIn = yield* act(
        { action: "sign-in", sessionId: "corp" },
        (s) => stepOf(s) === "choosing-account",
      );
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
      assert.equal(signedIn.state.flow?.sessionId, "corp");
      assert.isNull(signedIn.state.flow?.deviceCode);
      assert.deepEqual(
        signedIn.state.flow?.accounts.map((account) => account.accountId),
        ["111111111111", "222222222222"],
      );
      const roles = yield* act(
        { action: "select-account", sessionId: "corp", accountId: "111111111111" },
        (s) => stepOf(s) === "choosing-role",
      );
      assert.deepEqual(roles.state.flow?.roles, ["Admin", "ReadOnly"]);
      const ready = yield* act(
        { action: "select-role", sessionId: "corp", accountId: "111111111111", roleName: "Admin" },
        corpReady,
      );
      const corp = entry(ready.state, "corp");
      assert.equal(corp?.expiresAt, "2100-01-01T00:00:00.000Z");
      assert.deepEqual(corp?.activeProfile, {
        accountId: "111111111111",
        roleName: "Admin",
        accountName: "prod",
      });
      assert.deepEqual(
        corp?.profiles.map((p) => p.name),
        ["prod / Admin"],
      );
      assert.isTrue(isCalled(fixture, "getCallerIdentity"));
      const stored = Option.getOrThrow(fixture.document()).sessions[0]!;
      assert.equal(Redacted.value(stored.token!.accessToken), ACCESS);
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(credentials.environment(profileOf("corp")))));
      noSecrets([signedIn.seen, roles.seen, ready.seen]);
      assert.lengthOf(fixture.writes, 0);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.live(
  "#445/AC-2 keeps the account name chosen with the role, and none for an unnamed account",
  () => {
    const fixture = setup({
      document: documentOf(loggedOut("corp")),
      pending: 2,
      accounts: [{ accountId: "111111111111", accountName: "" }],
    });
    return Effect.gen(function* () {
      yield* act({ action: "sign-in", sessionId: "corp" }, (s) => stepOf(s) === "choosing-account");
      yield* act(
        { action: "select-account", sessionId: "corp", accountId: "111111111111" },
        (s) => stepOf(s) === "choosing-role",
      );
      const ready = yield* act(
        { action: "select-role", sessionId: "corp", accountId: "111111111111", roleName: "Admin" },
        corpReady,
      );
      assert.deepEqual(entry(ready.state, "corp")?.activeProfile, {
        accountId: "111111111111",
        roleName: "Admin",
      });
      const stored = Option.getOrThrow(fixture.document()).sessions[0]!;
      assert.deepEqual(stored.selection, { accountId: "111111111111", roleName: "Admin" });
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.live("#445/AC-2 persists the account name with the selection and keeps it on verify", () => {
  const fixture = setup({ document: documentOf(loggedOut("corp")), pending: 2 });
  return Effect.gen(function* () {
    yield* act({ action: "sign-in", sessionId: "corp" }, (s) => stepOf(s) === "choosing-account");
    yield* act(
      { action: "select-account", sessionId: "corp", accountId: "111111111111" },
      (s) => stepOf(s) === "choosing-role",
    );
    yield* act(
      { action: "select-role", sessionId: "corp", accountId: "111111111111", roleName: "Admin" },
      corpReady,
    );
    const stored = Option.getOrThrow(fixture.document()).sessions[0]!;
    assert.deepEqual(stored.selection, {
      accountId: "111111111111",
      roleName: "Admin",
      accountName: "prod",
    });
    const verified = yield* act({ action: "verify", sessionId: "corp" }, corpReady);
    assert.equal(entry(verified.state, "corp")?.activeProfile?.accountName, "prod");
  }).pipe(Effect.provide(fixture.layer));
});

it.live(
  "skips the browser when the stored token is still valid and the selection is remembered",
  () => {
    const fixture = setup({ document: documentOf(session("corp")) });
    return Effect.gen(function* () {
      const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
      assert.equal(entry(yield* cloud.getState, "corp")?.status, "valid");
      assert.isNull(entry(yield* cloud.getState, "corp")?.activeProfile);
      const ready = yield* act({ action: "sign-in", sessionId: "corp" }, (s) =>
        Boolean(corpReady(s) && entry(s, "corp")?.activeProfile),
      );
      assert.equal(entry(ready.state, "corp")?.activeProfile?.roleName, "Admin");
      assert.deepEqual(fixture.opened, []);
      assert.isFalse(isCalled(fixture, "registerClient"));
      assert.isFalse(isCalled(fixture, "startDeviceAuthorization"));
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.live("#442/AC-1 refreshes an expired access token when AWS allows it", () => {
  const expired = session("corp");
  const fixture = setup({
    document: documentOf({ ...expired, token: { ...expired.token!, expiresAtMs: EXPIRED_AT } }),
  });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    assert.equal(entry(yield* cloud.getState, "corp")?.status, "expired");
    const ready = yield* act({ action: "sign-in", sessionId: "corp" }, corpReady);
    assert.deepEqual(fixture.inputs.find((i) => i.name === "createToken")?.input, {
      grant: "refresh",
    });
    assert.deepEqual(fixture.opened, []);
    const stored = Option.getOrThrow(fixture.document()).sessions[0]!;
    assert.equal(Redacted.value(stored.token!.accessToken), NEW_ACCESS);
    assert.equal(Redacted.value(stored.token!.refreshToken!), REFRESH);
    noSecrets(ready.seen);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("falls back to the device flow when AWS refuses the refresh token", () => {
  const expired = session("corp");
  const fixture = setup({
    document: documentOf({ ...expired, token: { ...expired.token!, expiresAtMs: EXPIRED_AT } }),
    refreshFails: "invalid-grant",
    pending: 0,
  });
  return Effect.gen(function* () {
    const ready = yield* act({ action: "sign-in", sessionId: "corp" }, corpReady);
    assert.isTrue(isCalled(fixture, "startDeviceAuthorization"));
    assert.lengthOf(fixture.opened, 1);
    assert.isNull(entry(ready.state, "corp")?.problem);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("#442/AC-2 signs out of one session and leaves the others signed in", () => {
  const fixture = setup({ document: documentOf(session("corp"), session("other")) });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const credentials = yield* DesktopAwsCredentials.DesktopAwsCredentials;
    yield* act({ action: "sign-in", sessionId: "corp" }, corpReady);
    yield* act(
      { action: "sign-in", sessionId: "other" },
      (s) => entry(s, "other")?.activeProfile != null && s.flow === null,
    );
    const out = yield* act(
      { action: "sign-out", sessionId: "corp" },
      (s) => entry(s, "corp")?.status === "signed-out" && s.status === "idle",
    );
    assert.deepEqual(
      fixture.inputs.filter((i) => i.name === "logout"),
      [{ name: "logout", input: { token: ACCESS } }],
    );
    const [corp, other] = Option.getOrThrow(fixture.document()).sessions;
    assert.isNull(corp?.token);
    assert.isNull(corp?.registration);
    assert.deepEqual(corp?.setup, CORP);
    assert.equal(Redacted.value(other!.token!.accessToken), OTHER_ACCESS);
    assert.equal(entry(out.state, "other")?.status, "valid");
    assert.isNull(entry(out.state, "corp")?.activeProfile);
    assert.isTrue(Exit.isFailure(yield* Effect.exit(credentials.environment(profileOf("corp")))));
    assert.isTrue(Exit.isSuccess(yield* Effect.exit(credentials.environment(profileOf("other")))));
    assert.equal(entry(yield* cloud.getState, "corp")?.status, "signed-out");
    noSecrets(out.seen);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("#442/AC-3 keeps a credential per session and profile for the SSM caller", () => {
  const fixture = setup({
    document: documentOf(
      session("corp"),
      session("other", { selection: { accountId: "333333333333", roleName: "Ops" } }),
    ),
  });
  fixture.setRoleAccount("111111111111");
  return Effect.gen(function* () {
    const credentials = yield* DesktopAwsCredentials.DesktopAwsCredentials;
    yield* act({ action: "sign-in", sessionId: "corp" }, corpReady);
    assert.isTrue(Exit.isSuccess(yield* Effect.exit(credentials.environment(profileOf("corp")))));
    assert.isTrue(
      Exit.isFailure(
        yield* Effect.exit(credentials.environment(profileOf("corp", "222222222222", "ReadOnly"))),
      ),
    );
    assert.isTrue(
      Exit.isFailure(
        yield* Effect.exit(credentials.environment(profileOf("other", "333333333333", "Ops"))),
      ),
    );
  }).pipe(Effect.provide(fixture.layer));
});

it.live("deletes the stored token even when the logout request fails", () => {
  const fixture = setup({ document: documentOf(session("corp")), failLogout: true });
  return Effect.gen(function* () {
    const out = yield* act(
      { action: "sign-out", sessionId: "corp" },
      (s) => entry(s, "corp")?.status === "signed-out" && s.status === "idle",
    );
    assert.isNull(Option.getOrThrow(fixture.document()).sessions[0]?.token);
    assert.isTrue(isCalled(fixture, "logout"));
    assert.equal(out.state.status, "idle");
    noSecretLogs(fixture);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("runs one sign-in at a time and cancels a pending one without calling logout", () => {
  const fixture = setup({
    document: documentOf(loggedOut("corp"), loggedOut("other")),
    blockedPolling: true,
  });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const waiting = yield* watch((s) => s.flow?.deviceCode != null);
    yield* cloud.control({ action: "sign-in", sessionId: "corp" });
    const shown = yield* waiting;
    assert.equal(shown.state.flow?.sessionId, "corp");
    assert.equal(shown.state.flow?.deviceCode?.userCode, "ABCD-EFGH");
    assert.equal(entry(shown.state, "corp")?.status, "signing-in");
    const busy = yield* cloud.control({ action: "sign-in", sessionId: "other" });
    assert.equal(busy.problem, "busy");
    assert.equal(busy.flow?.sessionId, "corp");
    assert.equal(entry(busy, "other")?.status, "signed-out");
    const wrongSession = yield* cloud.control({ action: "cancel", sessionId: "other" });
    assert.equal(wrongSession.flow?.sessionId, "corp");
    const cancelled = yield* act(
      { action: "cancel", sessionId: "corp" },
      (s) => entry(s, "corp")?.problem === "cancelled",
    );
    assert.equal(entry(cancelled.state, "corp")?.status, "signed-out");
    assert.isNull(cancelled.state.flow);
    assert.isFalse(isCalled(fixture, "logout"));
  }).pipe(Effect.provide(fixture.layer));
});

it.live("cancels a pending sign-in when Labs is turned off", () => {
  const fixture = setup({ document: documentOf(loggedOut("corp")), blockedPolling: true });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    const waiting = yield* watch((s) => s.flow?.deviceCode != null);
    yield* cloud.control({ action: "sign-in", sessionId: "corp" });
    yield* waiting;
    fixture.setEnabled(false);
    yield* cloud.configure;
    fixture.setEnabled(true);
    const settled = yield* until((s) => entry(s, "corp")?.problem === "cancelled");
    assert.equal(entry(settled.state, "corp")?.status, "signed-out");
  }).pipe(Effect.provide(fixture.layer));
});

it.live("#442/AC-4 reports only a problem code and logs no secret when AWS fails", () => {
  const fixture = setup({ document: documentOf(session("corp")), failCredentials: true });
  return Effect.gen(function* () {
    const failed = yield* act(
      { action: "sign-in", sessionId: "corp" },
      (s) => entry(s, "corp")?.problem === "failed",
    );
    assert.equal(stepOf(failed.state), "choosing-account");
    noSecrets([failed.seen, failed.state]);
    noSecretLogs(fixture);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("rejects selections the listing did not offer", () => {
  const fixture = setup({
    document: documentOf(session("corp", { selection: null, profiles: [] })),
  });
  return Effect.gen(function* () {
    yield* act({ action: "sign-in", sessionId: "corp" }, (s) => stepOf(s) === "choosing-account");
    const unknownAccount = yield* act(
      { action: "select-account", sessionId: "corp", accountId: "999999999999" },
      (s) => entry(s, "corp")?.problem === "unknown-selection",
    );
    assert.equal(stepOf(unknownAccount.state), "choosing-account");
    const unknownRole = yield* act(
      { action: "select-role", sessionId: "corp", accountId: "111111111111", roleName: "Admin" },
      (s) => entry(s, "corp")?.problem === "unknown-selection",
    );
    assert.equal(stepOf(unknownRole.state), "choosing-account");
    assert.isFalse(isCalled(fixture, "getRoleCredentials"));
  }).pipe(Effect.provide(fixture.layer));
});

it.live("does not trust a role whose identity belongs to another account", () => {
  const fixture = setup({ document: documentOf(session("corp")) });
  fixture.setRoleAccount("999999999999");
  return Effect.gen(function* () {
    const credentials = yield* DesktopAwsCredentials.DesktopAwsCredentials;
    const failed = yield* act(
      { action: "verify", sessionId: "corp" },
      (s) => entry(s, "corp")?.problem === "failed",
    );
    assert.isNull(entry(failed.state, "corp")?.activeProfile);
    assert.isTrue(Exit.isFailure(yield* Effect.exit(credentials.environment(profileOf("corp")))));
  }).pipe(Effect.provide(fixture.layer));
});

it.live("keeps working in memory and says so when safeStorage cannot persist", () => {
  const fixture = setup({ failSave: true, pending: 0 });
  return Effect.gen(function* () {
    const cloud = yield* DesktopAwsCloud.DesktopAwsCloud;
    yield* cloud.control({ action: "add-session", sessionId: "corp", ...CORP });
    const reached = yield* act(
      { action: "sign-in", sessionId: "corp" },
      (s) => stepOf(s) === "choosing-account",
    );
    assert.equal(entry(reached.state, "corp")?.problem, "storage-unavailable");
    assert.lengthOf(fixture.writes, 0);
  }).pipe(Effect.provide(fixture.layer));
});

it.live("removes a session: logs it out, forgets it, and leaves the others untouched", () => {
  const fixture = setup({ document: documentOf(session("corp"), session("other")) });
  return Effect.gen(function* () {
    const removed = yield* act(
      { action: "remove-session", sessionId: "other" },
      (s) => s.sessions.length === 1 && s.status === "idle",
    );
    assert.deepEqual(
      fixture.inputs.filter((i) => i.name === "logout"),
      [{ name: "logout", input: { token: OTHER_ACCESS } }],
    );
    assert.deepEqual(
      removed.state.sessions.map((s) => s.id),
      ["corp"],
    );
    const stored = Option.getOrThrow(fixture.document());
    assert.deepEqual(
      stored.sessions.map((s) => s.id),
      ["corp"],
    );
    assert.equal(Redacted.value(stored.sessions[0]!.token!.accessToken), ACCESS);
  }).pipe(Effect.provide(fixture.layer));
});
