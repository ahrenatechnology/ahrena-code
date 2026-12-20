// oxlint-disable effecttsgo/node-builtin-import -- the fake plugin is a real executable and its processes are real
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsAction,
  type DesktopAwsState,
  type DesktopSsmAction,
  type DesktopSsmConnectionConfig,
  type DesktopSsmState,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { DesktopAwsCloud } from "../../cloud/DesktopAwsCloud.ts";
import { DesktopAwsCredentials } from "../../cloud/DesktopAwsCredentials.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import { make } from "./DesktopSsm.ts";
import { SsmConnectionStore, SsmConnectionStoreError } from "./SsmConnectionStore.ts";
import { SsmPortProbe } from "./SsmPortProbe.ts";
import { SsmStartSession, type SsmStartSessionInput } from "./SsmStartSession.ts";

const SECRET = "secret-access-key-of-the-role-9f8e7d";
const TOKEN = "session-token-of-the-ssm-session-1a2b3c";

const FAKE_PLUGIN = `#!${process.execPath}
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
fs.writeFileSync(path.join(__dirname, "record.json"), JSON.stringify({
  argv: process.argv.slice(2),
  path: process.env.PATH ?? null,
  accessKey: process.env.AWS_SECRET_ACCESS_KEY ?? null,
  session: process.env.AHRENA_SSM_SESSION ?? null,
  awsVariables: Object.keys(process.env).filter((name) => name.startsWith("AWS_")),
  response: process.env.AWS_SSM_START_SESSION_RESPONSE ?? null,
  pid: process.pid,
  grandchild: grandchild.pid,
}));
if ((process.env.AWS_SSM_START_SESSION_RESPONSE ?? "").includes("exit-3")) {
  console.error("Token has expired");
  grandchild.kill();
  process.exit(3);
}
console.log("READY");
setInterval(() => {}, 1000);
`;

const RecordSchema = Schema.Struct({
  argv: Schema.Array(Schema.String),
  path: Schema.NullOr(Schema.String),
  accessKey: Schema.NullOr(Schema.String),
  session: Schema.NullOr(Schema.String),
  awsVariables: Schema.Array(Schema.String),
  response: Schema.NullOr(Schema.String),
  pid: Schema.Number,
  grandchild: Schema.Number,
});
type Record = typeof RecordSchema.Type;
const decodeRecord = Schema.decodeUnknownSync(RecordSchema);

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const portForward: DesktopSsmConnectionConfig = {
  kind: "port-forward",
  id: "api",
  label: "API",
  sessionId: "acme",
  region: "sa-east-1",
  targetId: "i-0123456789abcdef0",
  remotePort: 8080,
};
const sshOverSsm: DesktopSsmConnectionConfig = {
  kind: "ssh-over-ssm",
  id: "workstation",
  label: "Workstation",
  sessionId: "acme",
  region: "sa-east-1",
  targetId: "i-0123456789abcdef0",
  sshUser: "dev",
  forwards: [{ localPort: 14720, remotePort: 4720 }],
};

type SessionStatus = "valid" | "expired" | "signing-in";

const awsSession = (id: string, status: SessionStatus): DesktopAwsState["sessions"][number] => ({
  id,
  setup: { startUrl: `https://${id}.awsapps.com/start`, region: "sa-east-1" },
  status,
  expiresAt: status === "valid" ? "2099-01-01T00:00:00.000Z" : null,
  profiles: [],
  activeProfile: { accountId: "111111111111", roleName: "Admin" },
  problem: null,
});

const awsState = (status: SessionStatus, signingIn = false): DesktopAwsState => ({
  status: signingIn ? "signing-in" : "idle",
  sessions: [
    awsSession("beta", "valid"),
    {
      id: "acme",
      setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
      status,
      expiresAt: status === "valid" ? "2099-01-01T00:00:00.000Z" : null,
      profiles: [],
      activeProfile: { accountId: "111111111111", roleName: "Admin" },
      problem: null,
    },
  ],
  importable: [],
  flow: signingIn
    ? {
        sessionId: "acme",
        step: "device-code",
        deviceCode: null,
        accounts: [],
        selectedAccountId: null,
        roles: [],
      }
    : null,
  problem: null,
});

interface Options {
  readonly session?: SessionStatus;
  readonly initial?: ReadonlyArray<DesktopSsmConnectionConfig>;
  readonly startSessionId?: string;
  readonly probeAs?: "responding" | "unanswered" | "outside";
  readonly saveFails?: boolean;
  readonly packaged?: boolean;
  readonly loadFailsWith?: "io" | "corrupt";
}

function setup(options: Options = {}) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ssm-service-"));
  NodeFS.mkdirSync(NodePath.join(directory, "ssm"));
  const plugin = NodePath.join(directory, "ssm", "session-manager-plugin");
  NodeFS.writeFileSync(plugin, FAKE_PLUGIN, { mode: 0o755 });
  const sshPath = NodePath.join(directory, "ssm", "fake-ssh");
  NodeFS.writeFileSync(sshPath, FAKE_PLUGIN, { mode: 0o755 });
  const recordPath = NodePath.join(directory, "ssm", "record.json");

  let aws = awsState(options.session ?? "valid");
  let enabled = true;
  let saved: ReadonlyArray<DesktopSsmConnectionConfig> = options.initial ?? [];
  let saveCalls = 0;
  let probeAs = options.probeAs ?? "responding";
  let saveFails = options.saveFails ?? false;
  const listeners: Array<(state: DesktopAwsState) => Effect.Effect<void>> = [];
  const awsCalls: DesktopAwsAction[] = [];
  const startCalls: SsmStartSessionInput[] = [];

  const emit = (next: DesktopAwsState) =>
    Effect.gen(function* () {
      aws = next;
      for (const listener of listeners) yield* listener(next);
    });
  const cloud = Layer.succeed(
    DesktopAwsCloud,
    DesktopAwsCloud.of({
      getState: Effect.sync(() => aws),
      refresh: Effect.sync(() => aws),
      configure: Effect.void,
      subscribe: (listener) => Effect.sync(() => void listeners.push(listener)),
      control: (action) =>
        Effect.sync(() => {
          awsCalls.push(action);
          aws = action.action === "sign-in" ? awsState("signing-in", true) : awsState("expired");
          return aws;
        }),
    }),
  );
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the real credentials service reads the AWS config files; the test supplies fixed profiles
  const credentials = Layer.mock(DesktopAwsCredentials, {
    environment: () =>
      Effect.succeed({
        AWS_ACCESS_KEY_ID: Redacted.make("AKIAEXAMPLE"),
        AWS_SECRET_ACCESS_KEY: Redacted.make(SECRET),
        AWS_SESSION_TOKEN: Redacted.make("role-session-token"),
        AWS_REGION: "sa-east-1",
      }),
  });
  const startSession = Layer.succeed(
    SsmStartSession,
    SsmStartSession.of({
      start: (input) => {
        startCalls.push(input);
        return Effect.succeed({
          sessionId: options.startSessionId ?? "dev-0abc",
          tokenValue: Redacted.make(TOKEN),
          streamUrl: "wss://stream",
        });
      },
    }),
  );
  const probe = Layer.succeed(
    SsmPortProbe,
    SsmPortProbe.of({
      probe: (_port, owned) =>
        Effect.succeed({
          probe: owned && NodeFS.existsSync(recordPath) ? probeAs : "outside",
          holder: null,
        }),
      freePort: Effect.succeed(51234),
    }),
  );
  const store = Layer.succeed(
    SsmConnectionStore,
    SsmConnectionStore.of({
      load:
        options.loadFailsWith === undefined
          ? Effect.sync(() => saved)
          : Effect.fail(new SsmConnectionStoreError({ reason: options.loadFailsWith })),
      save: (connections) =>
        saveFails
          ? Effect.fail(new SsmConnectionStoreError({ reason: "io" }))
          : Effect.sync(() => {
              saveCalls += 1;
              saved = connections;
            }),
    }),
  );
  const environment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
    isPackaged: options.packaged ?? true,
    dirname: "/App/dist-electron",
    platform: "darwin",
    appImagePath: Option.none(),
    resourcesPath: directory,
    rootDir: "/unused",
    processArch: "arm64",
    baseDir: directory,
    path: NodePath,
    stateDir: directory,
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]); // The service has dozens of members and the SSM service reads only these.
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the real settings service is backed by the desktop store; the test supplies a fixed flag
  const settings = Layer.mock(DesktopClientSettings.DesktopClientSettings, {
    get: Effect.sync(() =>
      Option.some({ ...DEFAULT_CLIENT_SETTINGS, cloudConnectionsEnabled: enabled }),
    ),
  });
  const dependencies = Layer.mergeAll(
    cloud,
    credentials,
    startSession,
    probe,
    store,
    environment,
    settings,
    NodeServices.layer,
  );
  const open = Effect.gen(function* () {
    const scope = yield* Scope.make();
    const ssm = yield* make({ sshPath }).pipe(
      Effect.provide(dependencies),
      Effect.provideService(Scope.Scope, scope),
    );
    const waiters: Array<{
      readonly test: (state: DesktopSsmState) => boolean;
      readonly done: Deferred.Deferred<void>;
    }> = [];
    yield* ssm.subscribe((state) =>
      Effect.sync(() => {
        for (const waiter of waiters)
          if (waiter.test(state)) Deferred.doneUnsafe(waiter.done, Effect.void);
      }),
    );
    const until = (test: (state: DesktopSsmState) => boolean) =>
      Effect.gen(function* () {
        if (test(yield* ssm.getState)) return;
        const done = yield* Deferred.make<void>();
        waiters.push({ test, done });
        yield* Deferred.await(done);
      });
    return { ssm, scope, until };
  });
  const record = (): Record => decodeRecord(JSON.parse(NodeFS.readFileSync(recordPath, "utf8")));
  const cleanup = Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true }));
  return {
    open,
    cleanup,
    emit,
    record,
    recordExists: () => NodeFS.existsSync(recordPath),
    clearRecord: () => NodeFS.rmSync(recordPath, { force: true }),
    awsCalls,
    startCalls,
    saved: () => saved,
    saveCalls: () => saveCalls,
    setEnabled: (value: boolean) => void (enabled = value),
    setProbe: (value: "responding" | "unanswered" | "outside") => void (probeAs = value),
    setSaveFails: (value: boolean) => void (saveFails = value),
  };
}

const readPath = (): string | undefined => process.env.PATH;
const writePath = (value: string | undefined): void => {
  if (value === undefined) delete process.env.PATH;
  else process.env.PATH = value;
};

const setAwsVariable = (): void => {
  process.env.AWS_ACCESS_KEY_ID = "AKIAFROMTHESHELL";
};
const clearAwsVariable = (): void => {
  delete process.env.AWS_ACCESS_KEY_ID;
};
const withAwsVariable = <A, E, R>(use: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(setAwsVariable),
    () => use,
    () => Effect.sync(clearAwsVariable),
  );

const withEmptyPath = <A, E, R>(use: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const before = readPath();
      writePath("");
      return before;
    }),
    () => use,
    (before) => Effect.sync(() => writePath(before)),
  );

const view = (state: DesktopSsmState, id: string) =>
  state.connections.find((c) => c.config.id === id);
const is = (id: string, wanted: string) => (state: DesktopSsmState) =>
  view(state, id)?.state === wanted;
const jobIs = (id: string, wanted: string) => (state: DesktopSsmState) =>
  view(state, id)?.job?.state === wanted;
const act = (action: DesktopSsmAction) => action;

const run = <A, E>(
  options: Options,
  body: (h: ReturnType<typeof setup>) => Effect.Effect<A, E, Scope.Scope | never>,
) => {
  const h = setup(options);
  return body(h).pipe(Effect.ensuring(h.cleanup), Effect.provide(NodeServices.layer));
};

describe("#444/AC-1 a tunnel opens from the bundled plugin alone", () => {
  it.live(
    "#444/AC-1 #444/AC-2 a port-forward runs with an empty PATH and the credentials only in its environment",
    () =>
      run({ initial: [portForward] }, (h) =>
        withEmptyPath(
          Effect.gen(function* () {
            const { ssm, scope, until } = yield* h.open;
            yield* ssm.control(act({ action: "start", id: "api" }));
            yield* until(is("api", "up"));
            const seen = h.record();
            assert.equal(seen.path, "");
            assert.equal(seen.accessKey, SECRET);
            assert.notInclude(JSON.stringify(seen.argv), SECRET);
            assert.equal(seen.argv[0], "AWS_SSM_START_SESSION_RESPONSE");
            assert.notInclude(JSON.stringify(seen.argv), TOKEN);
            assert.include(seen.response ?? "", TOKEN);
            assert.equal(h.startCalls[0]?.request.documentName, "AWS-StartPortForwardingSession");
            assert.equal(h.startCalls[0]?.request.parameters["localPortNumber"]?.[0], "51234");
            const shown = JSON.stringify(yield* ssm.getState);
            assert.notInclude(shown, SECRET);
            assert.notInclude(shown, TOKEN);
            yield* Scope.close(scope, { _tag: "Success", value: undefined } as never);
          }),
        ),
      ),
  );

  it.live(
    "#444/AC-6 an ssh-over-ssm runs ssh with the ssm-proxy command and no AWS variable in its environment",
    () =>
      withAwsVariable(
        run({ initial: [sshOverSsm] }, (h) =>
          Effect.gen(function* () {
            const { ssm, scope, until } = yield* h.open;
            yield* ssm.control(act({ action: "start", id: "workstation" }));
            yield* until(is("workstation", "up"));
            const seen = h.record();
            assert.include(seen.argv, "127.0.0.1:14720:localhost:4720");
            const proxy = seen.argv.find((arg) => arg.startsWith("ProxyCommand=")) ?? "";
            assert.match(proxy, /ahrena-ssm-proxy' '%h' '%p' acme sa-east-1$/);
            assert.deepEqual(seen.awsVariables, []);
            assert.isNull(seen.session);
            assert.notInclude(JSON.stringify(seen), TOKEN);
            assert.notInclude(JSON.stringify(seen), SECRET);
            assert.equal(h.startCalls.length, 0);
            yield* Scope.close(scope, { _tag: "Success", value: undefined } as never);
          }),
        ),
      ),
  );
});

describe("#444/AC-3 the owned process tree stops", () => {
  const started = (h: ReturnType<typeof setup>) =>
    Effect.gen(function* () {
      const opened = yield* h.open;
      yield* opened.ssm.control(act({ action: "start", id: "api" }));
      yield* opened.until(is("api", "up"));
      return { ...opened, ...h.record() };
    });

  it.live("#444/AC-3 disconnect stops the plugin and what it started", () =>
    run({ initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until, pid, grandchild } = yield* started(h);
        assert.isTrue(alive(pid) && alive(grandchild));
        yield* ssm.control(act({ action: "stop", id: "api" }));
        yield* until(is("api", "stopped"));
        assert.isFalse(alive(pid));
        assert.isFalse(alive(grandchild));
      }),
    ),
  );

  it.live("#444/AC-3 switching Labs off stops every owned tunnel", () =>
    run({ initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { ssm, pid, grandchild } = yield* started(h);
        h.setEnabled(false);
        yield* ssm.configure;
        assert.isFalse(alive(pid));
        assert.isFalse(alive(grandchild));
        assert.equal((yield* ssm.getState).status, "disabled");
      }),
    ),
  );

  it.live("#444/AC-3 quitting the app, which closes the layer scope, stops the tree", () =>
    run({ initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { scope, pid, grandchild } = yield* started(h);
        yield* Scope.close(scope, { _tag: "Success", value: undefined } as never);
        assert.isFalse(alive(pid));
        assert.isFalse(alive(grandchild));
      }),
    ),
  );

  it.live("#444/AC-6 reconnect replaces the tunnel: the old tree ends and a new one answers", () =>
    run({ initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const first = yield* started(h);
        h.clearRecord();
        yield* first.ssm.control(act({ action: "reconnect", id: "api" }));
        yield* first.until(is("api", "up"));
        const second = h.record();
        assert.notEqual(second.pid, first.pid);
        assert.isFalse(alive(first.pid));
        assert.isFalse(alive(first.grandchild));
        assert.isTrue(alive(second.pid));
        yield* first.ssm.control(act({ action: "stop", id: "api" }));
        yield* first.until(is("api", "stopped"));
      }),
    ),
  );
});

describe("#444/AC-4 a tunnel that ends on its own", () => {
  it.live(
    "#444/AC-4 a plugin that exits with an expired token is failing with that reason and its exit code",
    () =>
      run({ initial: [portForward], startSessionId: "exit-3", probeAs: "outside" }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(jobIs("api", "failed"));
          const shown = view(yield* ssm.getState, "api");
          assert.equal(shown?.state, "failing");
          assert.deepEqual(
            { reason: shown?.lastError?.reason, exitCode: shown?.lastError?.exitCode },
            { reason: "sso-expired", exitCode: 3 },
          );
          assert.notInclude(JSON.stringify(shown), "Token has expired");
          assert.equal(yield* ssm.heldOutputBytes, 0);
        }),
      ),
  );
});

describe("#444/AC-4 a tunnel that never answers", () => {
  it.effect("#444/AC-4 is failing with the time the wait ended, not the epoch", () =>
    run({ initial: [portForward], probeAs: "outside" }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until((state) => view(state, "api")?.job?.step === "read");
        yield* TestClock.adjust("61 seconds");
        yield* until(jobIs("api", "failed"));
        const shown = view(yield* ssm.getState, "api");
        assert.equal(shown?.lastError?.reason, "exit-code");
        assert.equal(shown?.lastError?.at, "1970-01-01T00:01:00.000Z");
      }),
    ),
  );
});

describe("#444/AC-5 sign in, then start", () => {
  it.live("#444/AC-5 starts nothing until the sign-in has finished, then starts the tunnel", () =>
    run({ initial: [portForward], session: "expired" }, (h) =>
      Effect.gen(function* () {
        const { ssm, scope, until } = yield* h.open;
        const before = view(yield* ssm.getState, "api");
        assert.isTrue(before?.actions.loginAndStart);
        yield* ssm.control(act({ action: "login-and-start", id: "api" }));
        assert.deepEqual(h.awsCalls, [{ action: "sign-in", sessionId: "acme" }]);
        assert.equal(h.startCalls.length, 0);
        assert.isFalse(h.recordExists());
        yield* h.emit(awsState("valid"));
        yield* until(is("api", "up"));
        assert.equal(h.startCalls.length, 1);
        yield* Scope.close(scope, { _tag: "Success", value: undefined } as never);
      }),
    ),
  );

  it.live("#444/AC-5 a sign-in that does not finish starts nothing", () =>
    run({ initial: [portForward], session: "expired" }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "login-and-start", id: "api" }));
        yield* h.emit(awsState("expired"));
        yield* until(jobIs("api", "failed"));
        assert.equal(h.startCalls.length, 0);
        assert.isFalse(h.recordExists());
        assert.notEqual(view(yield* ssm.getState, "api")?.state, "up");
      }),
    ),
  );

  it.effect(
    "#444/AC-5 a sign-in nobody completes times out, is cancelled, and starts nothing",
    () =>
      run({ initial: [portForward], session: "expired" }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "login-and-start", id: "api" }));
          yield* TestClock.adjust("301 seconds");
          yield* until(jobIs("api", "timed-out"));
          assert.deepEqual(
            h.awsCalls.map((call) => call.action),
            ["sign-in", "cancel"],
          );
          assert.equal(h.startCalls.length, 0);
        }),
      ),
  );

  it.effect(
    "#444/AC-5 cancelling while the person signs in cancels the sign-in and starts nothing",
    () =>
      run({ initial: [portForward], session: "expired" }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "login-and-start", id: "api" }));
          yield* ssm.control(act({ action: "cancel", id: "api" }));
          yield* until(jobIs("api", "canceled"));
          assert.deepEqual(
            h.awsCalls.map((call) => call.action),
            ["sign-in", "cancel"],
          );
          assert.equal(h.startCalls.length, 0);
        }),
      ),
  );
});

describe("#444/AC-6 an ssh-over-ssm needs the launcher it names", () => {
  it.live("#444/AC-6 fails with a reason, and starts nothing, when no launcher is installed", () =>
    run({ initial: [sshOverSsm], packaged: false }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "workstation" }));
        yield* until(jobIs("workstation", "failed"));
        assert.equal(view(yield* ssm.getState, "workstation")?.lastError?.reason, "exit-code");
        assert.isFalse(h.recordExists());
        assert.equal(h.startCalls.length, 0);
      }),
    ),
  );
});

const proxyRequest = {
  v: 1,
  sessionId: "acme",
  region: "sa-east-1",
  targetId: "i-0123456789abcdef0",
  port: 22,
} as const;

describe("#444/AC-7 the grant the ssm-proxy command asks for", () => {
  it.live("#444/AC-7 a saved connection gets an SSH session and nothing else: no environment", () =>
    run({ initial: [sshOverSsm] }, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        const reply = yield* ssm.grant(proxyRequest);
        assert.isTrue(reply.ok);
        if (!reply.ok) return;
        assert.deepEqual(Object.keys(reply).sort(), ["ok", "session"]);
        assert.deepEqual(Object.keys(reply.session).sort(), [
          "SessionId",
          "StreamUrl",
          "TokenValue",
        ]);
        assert.equal(reply.session.TokenValue, TOKEN);
        assert.notInclude(JSON.stringify(reply), SECRET);
        assert.notInclude(JSON.stringify(reply), "AWS_");
        assert.equal(h.startCalls[0]?.request.documentName, "AWS-StartSSHSession");
        assert.deepEqual(h.startCalls[0]?.request.parameters, { portNumber: ["22"] });
        assert.equal(h.startCalls[0]?.targetId, proxyRequest.targetId);
        assert.deepEqual(h.awsCalls, []);
      }),
    ),
  );

  it.live(
    "#444/AC-7 refuses a target, region, session or port that is not a saved ssh-over-ssm connection",
    () =>
      run(
        { initial: [sshOverSsm, { ...portForward, id: "other", targetId: "i-0fedcba9876543210" }] },
        (h) =>
          Effect.gen(function* () {
            const { ssm } = yield* h.open;
            const refused = { ok: false, reason: "unknown-session" } as const;
            for (const asked of [
              { ...proxyRequest, targetId: "i-0aaaaaaaaaaaaaaaa" },
              { ...proxyRequest, targetId: "i-0fedcba9876543210" },
              { ...proxyRequest, region: "us-east-1" },
              { ...proxyRequest, sessionId: "other" },
              { ...proxyRequest, port: 3389 },
            ]) {
              assert.deepEqual(yield* ssm.grant(asked), refused, JSON.stringify(asked));
            }
            assert.equal(h.startCalls.length, 0);
            assert.deepEqual(h.awsCalls, []);
          }),
      ),
  );

  it.live("#444/AC-7 an expired session triggers the sign-in and waits for it", () =>
    run({ initial: [sshOverSsm], session: "expired" }, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        const pending = yield* ssm.grant(proxyRequest).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.deepEqual(h.awsCalls, [{ action: "sign-in", sessionId: "acme" }]);
        assert.equal(h.startCalls.length, 0);
        yield* h.emit(awsState("valid"));
        const reply = yield* Fiber.join(pending);
        assert.isTrue(reply.ok);
        assert.equal(h.startCalls.length, 1);
      }),
    ),
  );

  it.live("#444/AC-7 a sign-in that ends without a session grants nothing", () =>
    run({ initial: [sshOverSsm], session: "expired" }, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        const pending = yield* ssm.grant(proxyRequest).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* h.emit(awsState("expired"));
        assert.deepEqual(yield* Fiber.join(pending), { ok: false, reason: "sign-in-failed" });
        assert.equal(h.startCalls.length, 0);
      }),
    ),
  );

  it.effect("#444/AC-7 a sign-in nobody completes times out, is cancelled and grants nothing", () =>
    run({ initial: [sshOverSsm], session: "expired" }, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        const pending = yield* ssm.grant(proxyRequest).pipe(Effect.forkChild);
        yield* TestClock.adjust("301 seconds");
        assert.deepEqual(yield* Fiber.join(pending), { ok: false, reason: "sign-in-timed-out" });
        assert.deepEqual(
          h.awsCalls.map((call) => call.action),
          ["sign-in", "cancel"],
        );
        assert.equal(h.startCalls.length, 0);
      }),
    ),
  );

  it.live("#444/AC-7 refuses while Labs is off", () =>
    run({ initial: [sshOverSsm] }, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        assert.deepEqual(yield* ssm.grant({ ...proxyRequest, sessionId: "other" }), {
          ok: false,
          reason: "unknown-session",
        });
        h.setEnabled(false);
        assert.deepEqual(yield* ssm.grant(proxyRequest), { ok: false, reason: "disabled" });
        assert.equal(h.startCalls.length, 0);
      }),
    ),
  );
});

describe("#444/AC-6 the saved connections", () => {
  it.effect(
    "#444/AC-6 saving checks the session, the id and the local ports, and keeps what it accepts",
    () =>
      run({}, (h) =>
        Effect.gen(function* () {
          const { ssm } = yield* h.open;
          const problem = (config: DesktopSsmConnectionConfig) =>
            ssm
              .control(act({ action: "save-connection", config }))
              .pipe(Effect.map((s) => s.problem));
          assert.equal(yield* problem({ ...portForward, sessionId: "nobody" }), "unknown-session");
          assert.isNull(yield* problem(sshOverSsm));
          assert.equal(yield* problem(sshOverSsm), "connection-exists");
          assert.equal(
            yield* problem({
              ...sshOverSsm,
              id: "second",
              forwards: [{ localPort: 14720, remotePort: 22 }],
            }),
            "port-conflict",
          );
          assert.deepEqual(h.saved(), [sshOverSsm]);
          const removed = yield* ssm.control(
            act({ action: "remove-connection", id: "workstation" }),
          );
          assert.deepEqual(removed.connections, []);
          assert.deepEqual(h.saved(), []);
        }),
      ),
  );
});

describe("#444/AC-6 an unreadable store is never written over", () => {
  it.live(
    "#444/AC-6 a store that fails to load reports storage-unavailable and a save or a remove never reaches it",
    () =>
      run({ loadFailsWith: "corrupt" }, (h) =>
        Effect.gen(function* () {
          const { ssm } = yield* h.open;
          assert.equal((yield* ssm.getState).problem, "storage-unavailable");
          const saved = yield* ssm.control(act({ action: "save-connection", config: sshOverSsm }));
          assert.equal(saved.problem, "storage-unavailable");
          assert.deepEqual(saved.connections, []);
          const removed = yield* ssm.control(act({ action: "remove-connection", id: "nobody" }));
          assert.equal(removed.problem, "storage-unavailable");
          assert.equal(h.saveCalls(), 0);
        }),
      ),
  );
});

describe("#445/AC-2 an edit replaces a saved connection", () => {
  it.effect(
    "#445/AC-2 update-connection refuses what save-connection refuses, ignoring the connection itself",
    () =>
      run({ initial: [sshOverSsm, { ...portForward, id: "other" }] }, (h) =>
        Effect.gen(function* () {
          const { ssm } = yield* h.open;
          const problem = (config: DesktopSsmConnectionConfig) =>
            ssm
              .control(act({ action: "update-connection", config }))
              .pipe(Effect.map((s) => s.problem));
          assert.equal(yield* problem({ ...portForward, id: "nobody" }), "unknown-connection");
          assert.equal(yield* problem({ ...sshOverSsm, sessionId: "nobody" }), "unknown-session");
          assert.equal(
            yield* problem({ ...sshOverSsm, forwards: [{ localPort: 14720, remotePort: 22 }] }),
            null,
          );
          assert.equal(
            yield* problem({
              ...sshOverSsm,
              forwards: [
                { localPort: 14721, remotePort: 22 },
                { localPort: 14721, remotePort: 23 },
              ],
            }),
            "port-conflict",
          );
          yield* ssm.control(
            act({
              action: "save-connection",
              config: {
                ...sshOverSsm,
                id: "second",
                forwards: [{ localPort: 15000, remotePort: 22 }],
              },
            }),
          );
          assert.equal(
            yield* problem({ ...sshOverSsm, forwards: [{ localPort: 15000, remotePort: 22 }] }),
            "port-conflict",
          );
          assert.equal(
            yield* ssm
              .control(act({ action: "save-connection", config: sshOverSsm }))
              .pipe(Effect.map((s) => s.problem)),
            "connection-exists",
          );
        }),
      ),
  );

  it.effect("#445/AC-2 update-connection persists the new config in place", () =>
    run({ initial: [sshOverSsm] }, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        const next = { ...sshOverSsm, label: "Renamed", sshUser: "ops" };
        const state = yield* ssm.control(act({ action: "update-connection", config: next }));
        assert.isNull(state.problem);
        assert.deepEqual(h.saved(), [next]);
        assert.equal(view(state, "workstation")?.config.label, "Renamed");
        assert.lengthOf(state.connections, 1);
      }),
    ),
  );

  it.live(
    "#445/AC-2 update-connection leaves a running tunnel alone and refuses while a job runs",
    () =>
      run({ initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          const { pid } = h.record();
          const next = { ...portForward, label: "API v2" };
          const state = yield* ssm.control(act({ action: "update-connection", config: next }));
          assert.isNull(state.problem);
          assert.equal(view(state, "api")?.state, "up");
          assert.isTrue(alive(pid));
          assert.deepEqual(h.saved(), [next]);
          yield* ssm.control(act({ action: "stop", id: "api" }));
          yield* until(is("api", "stopped"));
        }),
      ),
  );

  it.effect("#445/AC-2 update-connection is refused with busy while a job runs", () =>
    run({ initial: [portForward], session: "expired" }, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        yield* ssm.control(act({ action: "login-and-start", id: "api" }));
        const state = yield* ssm.control(
          act({ action: "update-connection", config: { ...portForward, label: "X" } }),
        );
        assert.equal(state.problem, "busy");
        assert.deepEqual(h.saved(), [portForward]);
      }),
    ),
  );

  it.effect("#445/AC-2 an unreadable store is never written over by an update", () =>
    run({ loadFailsWith: "corrupt" }, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        const state = yield* ssm.control(act({ action: "update-connection", config: sshOverSsm }));
        assert.equal(state.problem, "storage-unavailable");
        assert.equal(h.saveCalls(), 0);
      }),
    ),
  );
});

const killQuietly = (...pids: ReadonlyArray<number>) =>
  Effect.sync(() => {
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  });

describe("#445/AC-2 a tunnel whose process lives but whose far side stopped answering", () => {
  it.live("is down with a process that stop still ends", () =>
    run({ initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        const { pid, grandchild } = h.record();
        h.setProbe("unanswered");
        const silent = view(yield* ssm.refresh, "api");
        assert.equal(silent?.state, "down");
        assert.equal(silent?.lastError?.reason, "core-not-answering");
        assert.equal(silent?.tunnel?.sessionId, "acme");
        assert.isTrue(silent?.actions.stop);
        const stopped = yield* ssm.control(act({ action: "stop", id: "api" }));
        assert.isNull(stopped.problem);
        yield* until(is("api", "stopped"));
        assert.isFalse(alive(pid));
        assert.isFalse(alive(grandchild));
        assert.isNull(view(yield* ssm.getState, "api")?.tunnel);
      }),
    ),
  );

  it.live("starting over it ends the old process instead of leaving it behind", () =>
    run({ initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        const first = h.record();
        h.setProbe("unanswered");
        yield* ssm.refresh;
        h.setProbe("responding");
        h.clearRecord();
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        const second = h.record();
        yield* Effect.addFinalizer(() => killQuietly(first.pid, first.grandchild)).pipe(
          Effect.andThen(
            Effect.sync(() => {
              assert.notEqual(second.pid, first.pid);
              assert.isFalse(alive(first.pid), "the first process was replaced");
              assert.isFalse(alive(first.grandchild));
            }),
          ),
          Effect.scoped,
        );
        yield* ssm.control(act({ action: "stop", id: "api" }));
        yield* until(is("api", "stopped"));
      }),
    ),
  );
});

describe("#445/AC-2 the tunnel keeps the session it started with", () => {
  it.live("an edit to another session while up leaves the process on the first session", () =>
    run({ initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        const edited = yield* ssm.control(
          act({ action: "update-connection", config: { ...portForward, sessionId: "beta" } }),
        );
        assert.isNull(edited.problem);
        const now = view(edited, "api");
        assert.equal(now?.config.sessionId, "beta");
        assert.equal(now?.tunnel?.sessionId, "acme");
        yield* ssm.control(act({ action: "stop", id: "api" }));
        yield* until(is("api", "stopped"));
      }),
    ),
  );
});

describe("#445/AC-3 an unreadable saved file, told apart from a refused save", () => {
  it.effect("a store that cannot be read says so, and a readable one does not", () =>
    Effect.gen(function* () {
      const unreadable = yield* run({ loadFailsWith: "corrupt" }, (h) =>
        h.open.pipe(Effect.flatMap(({ ssm }) => ssm.getState)),
      );
      assert.isTrue(unreadable.storeUnreadable);
      const readable = yield* run({ initial: [sshOverSsm] }, (h) =>
        h.open.pipe(Effect.flatMap(({ ssm }) => ssm.getState)),
      );
      assert.isFalse(readable.storeUnreadable);
    }),
  );

  it.effect("a first save that fails reports the problem once and leaves the file readable", () =>
    run({}, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        h.setSaveFails(true);
        const refused = yield* ssm.control(act({ action: "save-connection", config: sshOverSsm }));
        assert.equal(refused.problem, "storage-unavailable");
        assert.isFalse(refused.storeUnreadable, "the file was never unreadable");
        assert.deepEqual(refused.connections, []);
        h.setSaveFails(false);
        const kept = yield* ssm.control(act({ action: "save-connection", config: sshOverSsm }));
        assert.isNull(kept.problem);
        assert.lengthOf(kept.connections, 1);
      }),
    ),
  );
});
