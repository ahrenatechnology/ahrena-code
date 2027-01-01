// oxlint-disable effecttsgo/node-builtin-import -- the fake plugin is a real executable and its processes are real
import * as NodeFS from "node:fs";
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
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { TestClock } from "effect/testing";

import { makeExecutableTempDir } from "@t3tools/shared/testing/executableTempDir";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { DesktopAwsCloud } from "../../cloud/DesktopAwsCloud.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import { make, type DesktopSsm } from "./DesktopSsm.ts";
import { SsmConnectionStore, SsmConnectionStoreError } from "./SsmConnectionStore.ts";
import { SsmPortProbe } from "./SsmPortProbe.ts";
import {
  SsmStartSession,
  SsmStartSessionError,
  type SsmStartSessionInput,
} from "./SsmStartSession.ts";

const SECRET = "secret-access-key-of-the-role-9f8e7d";
const TOKEN = "session-token-of-the-ssm-session-1a2b3c";

const FAKE_PLUGIN = `#!${process.execPath}
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
// A one-shot command after \`--\` is the host's 3780 check: this host answers on 3780.
if (process.argv.includes("--")) process.exit(0);
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
const record = path.join(__dirname, "record.json");
const partial = record + "." + process.pid + ".tmp";
fs.writeFileSync(partial, JSON.stringify({
  argv: process.argv.slice(2),
  path: process.env.PATH ?? null,
  profile: process.env.AWS_PROFILE ?? null,
  region: process.env.AWS_REGION ?? null,
  session: process.env.AHRENA_SSM_SESSION ?? null,
  awsVariables: Object.keys(process.env).filter((name) => name.startsWith("AWS_")),
  response: process.env.AWS_SSM_START_SESSION_RESPONSE ?? null,
  pid: process.pid,
  grandchild: grandchild.pid,
}));
fs.renameSync(partial, record);
if ((process.env.AWS_SSM_START_SESSION_RESPONSE ?? "").includes("exit-3")) {
  console.error("Token has expired");
  grandchild.kill();
  process.exit(3);
}
if ((process.env.AWS_SSM_START_SESSION_RESPONSE ?? "").includes("exit-9")) {
  console.error("no credentials for static-keys");
  grandchild.kill();
  process.exit(9);
}
console.log("READY");
setInterval(() => {}, 1000);
`;

const RecordSchema = Schema.Struct({
  argv: Schema.Array(Schema.String),
  path: Schema.NullOr(Schema.String),
  profile: Schema.NullOr(Schema.String),
  region: Schema.NullOr(Schema.String),
  session: Schema.NullOr(Schema.String),
  awsVariables: Schema.Array(Schema.String),
  response: Schema.NullOr(Schema.String),
  pid: Schema.Number,
  grandchild: Schema.Number,
});
type Record = typeof RecordSchema.Type;
const decodeRecord = Schema.decodeUnknownSync(RecordSchema);

/**
 * One real millisecond between two moves of the test clock. A real process needs real time: a
 * pause paced by real time keeps the test clock from running ahead of a process that is slow to
 * start, and makes a driven wait's budget real time rather than the speed of the file system.
 */
const realPause = TestClock.withLive(Effect.sleep("1 millis"));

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

type SessionStatus = "valid" | "expired" | "signing-in" | "signed-out";

const awsSession = (id: string, status: SessionStatus): DesktopAwsState["sessions"][number] => ({
  id,
  setup: { startUrl: `https://${id}.awsapps.com/start`, region: "sa-east-1" },
  status,
  expiresAt: status === "valid" ? "2099-01-01T00:00:00.000Z" : null,
  profiles: [],
  activeProfile: { accountId: "111111111111", roleName: "Admin" },
  problem: null,
});

/** The state with the `acme` session in `status`, ending at `expiresAt` (a date's text or null). */
const acmeAws = (status: SessionStatus, expiresAt: string | null): DesktopAwsState => {
  const base = awsState(status);
  return {
    ...base,
    sessions: base.sessions.map((entry) => (entry.id === "acme" ? { ...entry, expiresAt } : entry)),
  };
};
const at = (milliseconds: number): string => DateTime.formatIso(DateTime.makeUnsafe(milliseconds));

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
  outOfScope: ["static-keys"],
  flow: signingIn ? { sessionId: "acme", step: "device-code", deviceCode: null } : null,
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
  /** A start of the SSM session that never answers. */
  readonly startHangs?: boolean;
  /** What each call of the SSM start does, in order; a call past the list succeeds. */
  readonly startOutcomes?: ReadonlyArray<"ok" | "hang" | "offline">;
  /** The first N tunnel processes end only when `release` is called, after their signal. */
  readonly hangFirstSpawns?: number;
  /** A real process needs real time: while a wait runs, the test clock is advanced in small steps. */
  readonly warm?: boolean;
}

function setup(options: Options = {}) {
  const directory = makeExecutableTempDir("ssm-service-");
  NodeFS.mkdirSync(NodePath.join(directory, "ssm"));
  const plugin = NodePath.join(directory, "ssm", "session-manager-plugin");
  NodeFS.writeFileSync(plugin, FAKE_PLUGIN, { mode: 0o755 });
  const sshPath = NodePath.join(directory, "ssm", "fake-ssh");
  NodeFS.writeFileSync(sshPath, FAKE_PLUGIN, { mode: 0o755 });
  const recordPath = NodePath.join(directory, "ssm", "record.json");

  let aws = awsState(options.session ?? "valid");
  const released = Deferred.makeUnsafe<void>();
  let spawns = 0;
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
      preferProbeProfiles: () => Effect.void,
      profileOf: () => Effect.succeed({ name: "acme-admin", region: "us-east-1" }),
      control: (action) =>
        Effect.sync(() => {
          awsCalls.push(action);
          aws = action.action === "sign-in" ? awsState("signing-in", true) : awsState("expired");
          return aws;
        }),
    }),
  );
  const startSession = Layer.succeed(
    SsmStartSession,
    SsmStartSession.of({
      start: (input) => {
        const outcome = options.startOutcomes?.[startCalls.length] ?? "ok";
        startCalls.push(input);
        if (options.startHangs === true || outcome === "hang") return Effect.never;
        if (outcome === "offline")
          return Effect.fail(new SsmStartSessionError({ reason: "target-offline" }));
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
    homeDirectory: directory,
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]); // The service has dozens of members and the SSM service reads only these.
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the real settings service is backed by the desktop store; the test supplies a fixed flag
  const settings = Layer.mock(DesktopClientSettings.DesktopClientSettings, {
    get: Effect.sync(() =>
      Option.some({ ...DEFAULT_CLIENT_SETTINGS, cloudConnectionsEnabled: enabled }),
    ),
  });
  const spawner = Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner.ChildProcessSpawner;
      return ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          spawns += 1;
          if (spawns <= (options.hangFirstSpawns ?? 0)) {
            // Registered before the real spawn's own finalizer, so it runs after the kill.
            yield* Scope.addFinalizer(yield* Scope.Scope, Deferred.await(released));
          }
          return yield* real.spawn(command);
        }),
      );
    }),
  ).pipe(Layer.provide(NodeServices.layer));
  const dependencies = Layer.mergeAll(
    cloud,
    startSession,
    probe,
    store,
    environment,
    settings,
    NodeServices.layer,
    ...(options.hangFirstSpawns === undefined ? [] : [spawner]),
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
    const wait = (test: (state: DesktopSsmState) => boolean) =>
      Effect.gen(function* () {
        if (test(yield* ssm.getState)) return;
        const done = yield* Deferred.make<void>();
        waiters.push({ test, done });
        yield* Deferred.await(done);
      });
    // A condition that never comes is an assertion, not the test's 15 s timeout: the clock is
    // driven for a bounded number of ticks, and the wait fails when they are spent.
    const DRIVE_TICKS = 4000;
    const drive = Effect.forEach(
      Array.from({ length: DRIVE_TICKS }),
      () => TestClock.adjust("5 millis").pipe(Effect.andThen(realPause)),
      { discard: true },
    ).pipe(
      Effect.andThen(
        Effect.die(new Error(`the awaited state did not come within ${DRIVE_TICKS} clock ticks`)),
      ),
    );
    const until =
      options.warm === true
        ? (test: (state: DesktopSsmState) => boolean) => Effect.raceFirst(wait(test), drive)
        : wait;
    // The plugin writes its record once it runs: wait for the file event, not for a time.
    const recorded = Effect.promise(
      () =>
        new Promise<void>((done) => {
          const watcher = NodeFS.watch(NodePath.dirname(recordPath), () => {
            if (!NodeFS.existsSync(recordPath)) return;
            watcher.close();
            done();
          });
          if (NodeFS.existsSync(recordPath)) {
            watcher.close();
            done();
          }
        }),
    );
    return { ssm, scope, until, recorded };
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
    release: Deferred.succeed(released, undefined),
    setEnabled: (value: boolean) => void (enabled = value),
    /** Changes what the cloud reads without telling its listeners, as a state not yet published. */
    setAws: (next: DesktopAwsState) => void (aws = next),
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

type DesktopSsmService = DesktopSsm["Service"];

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
    "#444/AC-1 #444/AC-2 #518/AC-5 a port-forward runs with an empty PATH and the CLI profile and the connection's own region only in its environment",
    () =>
      run({ initial: [portForward] }, (h) =>
        withEmptyPath(
          Effect.gen(function* () {
            const { ssm, scope, until } = yield* h.open;
            yield* ssm.control(act({ action: "start", id: "api" }));
            yield* until(is("api", "up"));
            const seen = h.record();
            assert.equal(seen.path, "");
            assert.equal(seen.profile, "acme-admin");
            assert.equal(seen.region, "sa-east-1");
            assert.deepEqual(h.startCalls[0]?.profile, "acme-admin");
            assert.notInclude(JSON.stringify(seen.argv), "acme-admin");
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

describe("#771/AC-4 #771/AC-5 a tunnel's expired login and a sign-in made outside the card", () => {
  it.live("#771/AC-5 stands until a later probe finds the sign-in working", () =>
    run({ initial: [portForward], startSessionId: "exit-3", probeAs: "outside" }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(jobIs("api", "failed"));
        const probedAt = (verifiedAt: string) => {
          const next = awsState("valid");
          return h
            .emit({ ...next, sessions: next.sessions.map((e) => ({ ...e, verifiedAt })) })
            .pipe(
              Effect.andThen(ssm.getState),
              Effect.map((state) => view(state, "api")),
            );
        };
        const stale = yield* probedAt(at(0));
        assert.equal(stale?.lastError?.reason, "sso-expired");
        const fresh = yield* probedAt("2099-01-01T00:00:00.000Z");
        assert.equal(fresh?.state, "down");
        assert.isNull(fresh?.lastError);
        assert.isFalse(fresh?.actions.loginAndStart);
      }),
    ),
  );
});

describe("#771/AC-2 a tunnel's unmatched output", () => {
  it.live("#771/AC-2 carries no name of a profile outside SSO", () =>
    run({ initial: [portForward], startSessionId: "exit-9", probeAs: "outside" }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(jobIs("api", "failed"));
        assert.deepEqual(view(yield* ssm.getState, "api")?.lastError?.outputTail, [
          "no credentials for <profile>",
        ]);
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

describe("#1309 a remote that moved from 3773 to 3780, reached ssh-over-ssm", () => {
  const legacy: DesktopSsmConnectionConfig = {
    ...sshOverSsm,
    forwards: [{ localPort: 13773, remotePort: 3773 }],
  };

  it.live(
    "#1306/AC-1 #1306/AC-2 an unanswered 3773 on a host serving 3780 moves the saved profile on the next connect",
    () =>
      run({ initial: [legacy] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "workstation" }));
          yield* until(is("workstation", "up"));
          assert.include(h.record().argv, "127.0.0.1:13773:localhost:3773");
          h.setProbe("unanswered");
          yield* ssm.refresh;
          assert.deepEqual(h.saved(), [legacy]);
          h.setProbe("responding");
          h.clearRecord();
          yield* ssm.control(act({ action: "reconnect", id: "workstation" }));
          yield* until(
            (state) => h.recordExists() && is("workstation", "up")(state) && h.saved() !== null,
          );
          yield* until(() => h.saveCalls() > 0);
          assert.include(h.record().argv, "127.0.0.1:13773:localhost:3780");
          assert.deepEqual(h.saved(), [
            { ...legacy, forwards: [{ localPort: 13773, remotePort: 3780 }] },
          ]);
        }),
      ),
  );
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

describe("#445/AC-2 an unreadable saved file, told apart from a refused save", () => {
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

const gone = (id: string) => (state: DesktopSsmState) => view(state, id)?.tunnel === null;
const stepIs = (id: string, wanted: string) => (state: DesktopSsmState) =>
  view(state, id)?.job?.step === wanted && view(state, id)?.job?.state === "running";
const hungOn = { hangFirstSpawns: 1 } as const;
const acmeSession = { sessionId: "acme", expiredAt: at(0) };

describe("#445/AC-2 a session's tunnels stop when the session expires", () => {
  it.effect("#931/AC-4 a tunnel dropped on credential expiry restarts after the renewal", () =>
    run({ warm: true, initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        const first = h.record().pid;
        yield* h.emit(acmeAws("expired", at(0)));
        yield* until(gone("api"));
        h.clearRecord();
        yield* h.emit(acmeAws("valid", at(36_000_000)));
        yield* until(is("api", "up"));
        assert.notEqual(h.record().pid, first);
        assert.isFalse(alive(first));
        assert.isNull(view(yield* ssm.getState, "api")?.lastError);
        assert.strictEqual(h.startCalls.length, 2);
      }),
    ),
  );

  it.effect(
    "#931/AC-4 the restart after a renewal gives up after a bounded number of attempts",
    () =>
      run(
        {
          warm: true,
          initial: [portForward],
          startOutcomes: ["ok", "offline", "offline", "offline", "offline", "offline"],
        },
        (h) =>
          Effect.gen(function* () {
            const { ssm, until } = yield* h.open;
            yield* ssm.control(act({ action: "start", id: "api" }));
            yield* until(is("api", "up"));
            yield* h.emit(acmeAws("expired", at(0)));
            yield* until(gone("api"));
            for (let renewal = 0; renewal < 5; renewal += 1) {
              yield* h.emit(acmeAws("valid", at(36_000_000 + renewal)));
              yield* until((state) => view(state, "api")?.job?.state !== "running");
            }
            assert.strictEqual(h.startCalls.length, 1 + 3, "the first start and three restarts");
          }),
      ),
  );

  it.effect("#931/AC-4 a tunnel the person stopped stays stopped across a renewal", () =>
    run({ warm: true, initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        yield* ssm.control(act({ action: "stop", id: "api" }));
        yield* until(is("api", "stopped"));
        yield* h.emit(acmeAws("expired", at(0)));
        yield* h.emit(acmeAws("valid", at(36_000_000)));
        const shown = view(yield* ssm.getState, "api");
        assert.equal(shown?.state, "stopped");
        assert.isNull(shown?.job?.kind === "start" ? shown.job : null);
        assert.strictEqual(h.startCalls.length, 1);
      }),
    ),
  );

  it.effect(
    "#931/AC-4 a tunnel dropped on expiry stays down after cloud connections are turned off and on",
    () =>
      run({ warm: true, initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          yield* h.emit(acmeAws("expired", at(0)));
          yield* until(gone("api"));
          h.setEnabled(false);
          yield* ssm.configure;
          h.setEnabled(true);
          yield* ssm.configure;
          yield* h.emit(acmeAws("valid", at(36_000_000)));
          assert.notEqual(view(yield* ssm.getState, "api")?.job?.state, "running");
          assert.strictEqual(h.startCalls.length, 1);
        }),
      ),
  );

  it.effect("#931/AC-4 a tunnel dropped on expiry stays down after its connection is edited", () =>
    run({ warm: true, initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        yield* h.emit(acmeAws("expired", at(0)));
        yield* until(gone("api"));
        const next = { ...portForward, label: "API v2" };
        const edited = yield* ssm.control(act({ action: "update-connection", config: next }));
        assert.isNull(edited.problem);
        yield* h.emit(acmeAws("valid", at(36_000_000)));
        assert.notEqual(view(yield* ssm.getState, "api")?.job?.state, "running");
        assert.strictEqual(h.startCalls.length, 1);
      }),
    ),
  );

  it.effect(
    "#518/AC-2 stops the tunnel when the AWS CLI session expires; the card and the tray read State 24, never stopped",
    () =>
      run({ warm: true, initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          const { pid, grandchild } = h.record();
          yield* h.emit(acmeAws("valid", at(0)));
          assert.equal(view(yield* ssm.getState, "api")?.state, "up");
          assert.isTrue(alive(pid));
          yield* h.emit(acmeAws("expired", at(0)));
          yield* until(gone("api"));
          const shown = view(yield* ssm.getState, "api");
          assert.equal(shown?.state, "failing");
          assert.equal(shown?.cloud.state, "expired");
          assert.deepEqual(shown?.lastError, {
            reason: "sso-expired",
            at: shown?.lastError?.at ?? "",
            exitCode: null,
            holder: null,
            session: acmeSession,
          });
          assert.isFalse(alive(pid));
          assert.isFalse(alive(grandchild));
          assert.isTrue(shown?.actions.loginAndStart);
        }),
      ),
  );

  it.effect(
    "#539/AC-1 stops only the tunnels of a session the CLI probe reports signed out, and keeps another session's",
    () =>
      run(
        { warm: true, initial: [portForward, { ...portForward, id: "other", sessionId: "beta" }] },
        (h) =>
          Effect.gen(function* () {
            const { ssm, until } = yield* h.open;
            yield* ssm.control(act({ action: "start", id: "api" }));
            yield* until(is("api", "up"));
            yield* ssm.control(act({ action: "start", id: "other" }));
            yield* until(is("other", "up"));
            const state = awsState("valid");
            yield* h.emit({
              ...state,
              sessions: state.sessions.map((entry) =>
                entry.id === "acme" ? { ...entry, status: "signed-out" as const } : entry,
              ),
            });
            yield* until(gone("api"));
            const shown = view(yield* ssm.getState, "api");
            assert.equal(shown?.lastError?.reason, "sso-expired");
            assert.equal(shown?.lastError?.session?.sessionId, "acme");
            assert.equal(view(yield* ssm.getState, "other")?.state, "up");
          }),
      ),
  );

  it.effect(
    "#539/AC-1 keeps the tunnel when the CLI could not be asked: unreachable is not an end",
    () =>
      run({ warm: true, initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          const { pid } = h.record();
          const state = awsState("valid");
          yield* h.emit({
            ...state,
            sessions: state.sessions.map((entry) =>
              entry.id === "acme"
                ? { ...entry, status: "signed-out" as const, problem: "unreachable" as const }
                : entry,
            ),
          });
          yield* TestClock.adjust("10 minutes");
          assert.equal(view(yield* ssm.getState, "api")?.state, "up");
          assert.isTrue(alive(pid));
        }),
      ),
  );

  it.effect(
    "#518/AC-2 a valid session whose cached access token ended keeps its tunnel: the CLI renews it",
    () =>
      run({ warm: true, initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          const { pid } = h.record();
          yield* h.emit(acmeAws("valid", at(0)));
          yield* TestClock.adjust("10 minutes");
          const shown = view(yield* ssm.getState, "api");
          assert.equal(shown?.state, "up");
          assert.isTrue(alive(pid));
        }),
      ),
  );

  it.effect(
    "#445/AC-2 after a drop, signing in restarts the tunnel, claims no expiry and names no record",
    () =>
      run({ warm: true, initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          yield* h.emit(acmeAws("expired", at(0)));
          yield* until(gone("api"));
          yield* h.emit(acmeAws("valid", at(36_000_000)));
          const shown = view(yield* ssm.getState, "api");
          assert.isNull(shown?.lastError);
          assert.equal(shown?.cloud.state, "valid");
          assert.equal(shown?.job?.kind, "start");
          assert.isFalse(shown?.actions.loginAndStart);
        }),
      ),
  );

  it.effect(
    "#445/AC-2 stops every tunnel of the session at once and leaves another session's tunnel alone",
    () => {
      const other: DesktopSsmConnectionConfig = { ...portForward, id: "other", sessionId: "beta" };
      return run({ warm: true, initial: [portForward, sshOverSsm, other] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          for (const id of ["api", "workstation", "other"]) {
            yield* ssm.control(act({ action: "start", id }));
            yield* until(is(id, "up"));
          }
          yield* h.emit(acmeAws("expired", at(0)));
          yield* until((state) => gone("api")(state) && gone("workstation")(state));
          const state = yield* ssm.getState;
          for (const id of ["api", "workstation"]) {
            assert.equal(view(state, id)?.lastError?.reason, "sso-expired");
            assert.equal(view(state, id)?.lastError?.session?.sessionId, "acme");
          }
          assert.equal(view(state, "other")?.state, "up");
          assert.isNotNull(view(state, "other")?.tunnel);
        }),
      );
    },
  );

  it.effect("#445/AC-2 one tunnel slow to die does not hold back the others", () =>
    run({ warm: true, initial: [portForward, sshOverSsm], ...hungOn }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        for (const id of ["api", "workstation"]) {
          yield* ssm.control(act({ action: "start", id }));
          yield* until(is(id, "up"));
        }
        yield* h.emit(acmeAws("expired", at(0)));
        yield* until(gone("workstation"));
        const state = yield* ssm.getState;
        assert.equal(view(state, "workstation")?.lastError?.reason, "sso-expired");
        assert.isNotNull(view(state, "api")?.tunnel, "the slow one still lives");
        assert.isTrue(view(state, "api")?.tunnel?.ended);
        yield* h.release;
        yield* until(gone("api"));
        assert.equal(view(yield* ssm.getState, "api")?.lastError?.reason, "sso-expired");
      }),
    ),
  );

  it.effect(
    "#445/AC-2 a connection edited to another session keeps the session it started with: the drop follows the first, with a reason",
    () =>
      run({ warm: true, initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          yield* ssm.control(
            act({ action: "update-connection", config: { ...portForward, sessionId: "beta" } }),
          );
          yield* h.emit(acmeAws("expired", at(0)));
          yield* until(gone("api"));
          const shown = view(yield* ssm.getState, "api");
          assert.equal(shown?.config.sessionId, "beta");
          assert.equal(shown?.cloud.state, "valid");
          assert.equal(shown?.lastError?.reason, "sso-expired");
          assert.equal(shown?.lastError?.session?.sessionId, "acme");
        }),
      ),
  );

  it.effect(
    "#445/AC-2 an edited session that expired does not take down a tunnel on a valid one, and does not name it",
    () =>
      run({ warm: true, initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          yield* ssm.control(
            act({ action: "update-connection", config: { ...portForward, sessionId: "beta" } }),
          );
          const state = awsState("valid");
          yield* h.emit({
            ...state,
            sessions: state.sessions.map((entry) =>
              entry.id === "beta" ? { ...entry, status: "expired" as const } : entry,
            ),
          });
          h.setProbe("unanswered");
          yield* TestClock.adjust("1 minute");
          const shown = view(yield* ssm.refresh, "api");
          assert.isNotNull(shown?.tunnel);
          assert.isFalse(shown?.tunnel?.ended);
          assert.equal(shown?.lastError?.reason, "core-not-answering");
        }),
      ),
  );

  it.effect.each(["start", "reconnect"] as const)(
    "#445/AC-2 a %s in flight, in its read step, ends with the expiry as its reason, not a generic one",
    (kind) =>
      run({ warm: true, initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          if (kind === "reconnect") {
            yield* ssm.control(act({ action: "start", id: "api" }));
            yield* until(is("api", "up"));
          }
          h.setProbe("outside");
          yield* ssm.control(act({ action: kind, id: "api" }));
          yield* until(stepIs("api", "read"));
          yield* h.emit(acmeAws("expired", at(0)));
          yield* until(gone("api"));
          yield* TestClock.adjust("1 second");
          yield* until(jobIs("api", "failed"));
          const shown = view(yield* ssm.getState, "api");
          assert.equal(shown?.lastError?.reason, "sso-expired");
          assert.equal(shown?.lastError?.session?.sessionId, "acme");
        }),
      ),
  );
});

describe("#445/AC-2 a start or a stop that does not finish", () => {
  it.effect(
    "a start that hangs times out at 3:00 with no process, State 25's sentence and a timed-out job",
    () =>
      run({ warm: true, initial: [portForward], startHangs: true }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(stepIs("api", "start"));
          assert.equal(view(yield* ssm.getState, "api")?.job?.stepTimeoutSeconds, 180);
          yield* TestClock.adjust("179 seconds");
          assert.equal(view(yield* ssm.getState, "api")?.state, "starting");
          yield* TestClock.adjust("1 second");
          yield* until(jobIs("api", "timed-out"));
          const shown = view(yield* ssm.getState, "api");
          assert.equal(shown?.state, "failing");
          assert.deepEqual(
            { reason: shown?.lastError?.reason, exitCode: shown?.lastError?.exitCode },
            { reason: "exit-code", exitCode: null },
          );
          assert.isNull(shown?.tunnel);
          assert.isFalse(h.recordExists());
          assert.isTrue(shown?.actions.start);
        }),
      ),
  );

  it.effect("cancel works in a start whose tunnel is not up yet", () =>
    run({ warm: true, initial: [portForward], startHangs: true }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(stepIs("api", "start"));
        yield* ssm.control(act({ action: "cancel", id: "api" }));
        yield* until(jobIs("api", "canceled"));
        assert.isFalse(h.recordExists());
        assert.isTrue(view(yield* ssm.getState, "api")?.actions.start);
      }),
    ),
  );

  it.effect("cancel works in the read step and leaves no process", () =>
    run({ warm: true, initial: [portForward], probeAs: "outside" }, (h) =>
      Effect.gen(function* () {
        const opened = yield* h.open;
        const { ssm } = opened;
        yield* ssm.control(act({ action: "start", id: "api" }));
        const { until, recorded } = opened;
        yield* until(stepIs("api", "read"));
        yield* recorded;
        const { pid } = h.record();
        yield* ssm.control(act({ action: "cancel", id: "api" }));
        yield* until(jobIs("api", "canceled"));
        assert.isFalse(alive(pid));
        assert.isNull(view(yield* ssm.getState, "api")?.tunnel);
      }),
    ),
  );

  it.effect(
    "a stop that does not finish in 30 s says so, never stopped, while the process lives; it lands in State 28 when the process ends",
    () =>
      run({ warm: true, initial: [portForward], ...hungOn }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          yield* ssm.control(act({ action: "stop", id: "api" }));
          yield* until(stepIs("api", "stop"));
          assert.equal(view(yield* ssm.getState, "api")?.job?.stepTimeoutSeconds, 30);
          yield* TestClock.adjust("29 seconds");
          assert.equal(view(yield* ssm.getState, "api")?.state, "stopping");
          yield* TestClock.adjust("1 second");
          yield* until(jobIs("api", "timed-out"));
          const shown = view(yield* ssm.getState, "api");
          assert.equal(shown?.state, "up");
          assert.isTrue(shown?.tunnel?.stopFailed);
          assert.isTrue(shown?.actions.stop);
          yield* h.release;
          yield* until(is("api", "stopped"));
          const after = view(yield* ssm.getState, "api");
          assert.isNull(after?.tunnel);
          assert.isNull(after?.lastError);
        }),
      ),
  );

  it.effect(
    "a reconnect whose stop times out ends then, starts no second tunnel and keeps the one that lives",
    () =>
      run({ warm: true, initial: [portForward], ...hungOn }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          yield* ssm.control(act({ action: "reconnect", id: "api" }));
          yield* until(stepIs("api", "stop"));
          yield* TestClock.adjust("30 seconds");
          yield* until(jobIs("api", "timed-out"));
          const shown = view(yield* ssm.getState, "api");
          assert.equal(h.startCalls.length, 1);
          assert.equal(shown?.job?.kind, "reconnect");
          assert.isTrue(shown?.tunnel?.stopFailed);
          assert.notEqual(shown?.state, "stopped");
          assert.isTrue(shown?.actions.stop);
        }),
      ),
  );

  it.effect("#445 a job always ends: a cleanup stop that hangs is given up after 30 s", () =>
    run({ warm: true, initial: [portForward], probeAs: "outside", ...hungOn }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(stepIs("api", "read"));
        yield* TestClock.adjust("60 seconds");
        yield* TestClock.adjust("31 seconds");
        yield* until(jobIs("api", "failed"));
        const shown = view(yield* ssm.getState, "api");
        assert.isTrue(shown?.actions.start, "no job holds the connection any more");
        assert.isNotNull(shown?.tunnel, "and the card shows the process as it is");
      }),
    ),
  );
});

/**
 * Closing the service scope is the app quitting. It must finish by itself, with the clock moved at
 * most `seconds`: a close that needs more is reported as an assertion, not as the test's timeout.
 */
const closeWithin = (scope: Scope.Closeable, seconds: number, tickMillis: number) =>
  Effect.gen(function* () {
    const closed = yield* Deferred.make<void>();
    yield* Scope.close(scope, Exit.void).pipe(
      Effect.ensuring(Deferred.succeed(closed, undefined)),
      Effect.forkDetach,
    );
    const drive = Effect.forEach(
      Array.from({ length: Math.ceil((seconds * 1000) / tickMillis) }),
      () => TestClock.adjust(tickMillis).pipe(Effect.andThen(realPause)),
      { discard: true },
    ).pipe(Effect.andThen(Effect.die(new Error("the scope did not close within its limit"))));
    yield* Effect.raceFirst(Deferred.await(closed), drive);
  });

describe("#445 quitting the app while a step runs closes the scope", () => {
  it.effect("a login step", () =>
    run({ warm: true, initial: [portForward], session: "expired" }, (h) =>
      Effect.gen(function* () {
        const { ssm, scope, until } = yield* h.open;
        yield* ssm.control(act({ action: "login-and-start", id: "api" }));
        yield* until(stepIs("api", "login"));
        yield* closeWithin(scope, 20, 5);
        assert.isFalse(h.recordExists());
      }),
    ),
  );

  it.effect("a start step", () =>
    run({ warm: true, initial: [portForward], startHangs: true }, (h) =>
      Effect.gen(function* () {
        const { ssm, scope, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(stepIs("api", "start"));
        yield* closeWithin(scope, 20, 5);
        assert.isFalse(h.recordExists());
      }),
    ),
  );

  it.effect("a read step, which leaves no plugin process behind", () =>
    run({ warm: true, initial: [portForward], probeAs: "outside" }, (h) =>
      Effect.gen(function* () {
        const opened = yield* h.open;
        const { ssm, scope, until, recorded } = opened;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(stepIs("api", "read"));
        yield* recorded;
        const { pid, grandchild } = h.record();
        yield* closeWithin(scope, 20, 5);
        assert.isFalse(alive(pid));
        assert.isFalse(alive(grandchild));
      }),
    ),
  );

  it.effect("a stop step that does not finish, once its process ends", () =>
    run({ warm: true, initial: [portForward], ...hungOn }, (h) =>
      Effect.gen(function* () {
        const { ssm, scope, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        const { pid } = h.record();
        yield* ssm.control(act({ action: "stop", id: "api" }));
        yield* until(stepIs("api", "stop"));
        yield* h.release;
        yield* closeWithin(scope, 20, 5);
        assert.isFalse(alive(pid));
      }),
    ),
  );
});

/** A connection the person stopped (State 28), whose next start then ends in `outcome`. */
const stoppedThenStart = (h: ReturnType<typeof setup>) =>
  Effect.gen(function* () {
    const opened = yield* h.open;
    const { ssm, until } = opened;
    yield* ssm.control(act({ action: "start", id: "api" }));
    yield* until(is("api", "up"));
    yield* ssm.control(act({ action: "stop", id: "api" }));
    yield* until(is("api", "stopped"));
    return opened;
  });

describe("#445/AC-2 a start that ends in failure replaces the stop the person made", () => {
  it.effect("from State 28, a start that times out is State 25, not State 28", () =>
    run({ warm: true, initial: [portForward], startOutcomes: ["ok", "hang"] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* stoppedThenStart(h);
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(stepIs("api", "start"));
        yield* TestClock.adjust("180 seconds");
        yield* until(jobIs("api", "timed-out"));
        const shown = view(yield* ssm.getState, "api");
        assert.equal(shown?.state, "failing");
        assert.equal(shown?.lastError?.reason, "exit-code");
        assert.isNull(shown?.lastError?.exitCode);
      }),
    ),
  );

  it.effect("from State 28, a start that fails shows its reason", () =>
    run({ warm: true, initial: [portForward], startOutcomes: ["ok", "offline"] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* stoppedThenStart(h);
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(jobIs("api", "failed"));
        const shown = view(yield* ssm.getState, "api");
        assert.equal(shown?.state, "failing");
        assert.equal(shown?.lastError?.reason, "ssm-agent-offline");
      }),
    ),
  );

  it.effect("from State 28, a tunnel that never answers is State 25", () =>
    run({ warm: true, initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* stoppedThenStart(h);
        h.setProbe("outside");
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(stepIs("api", "read"));
        yield* TestClock.adjust("60 seconds");
        yield* until(jobIs("api", "failed"));
        const shown = view(yield* ssm.getState, "api");
        assert.equal(shown?.state, "failing");
        assert.equal(shown?.lastError?.reason, "exit-code");
      }),
    ),
  );

  it.effect("a reconnect whose start times out is State 25", () =>
    run({ warm: true, initial: [portForward], startOutcomes: ["ok", "hang"] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        yield* ssm.control(act({ action: "reconnect", id: "api" }));
        yield* until(stepIs("api", "start"));
        yield* TestClock.adjust("180 seconds");
        yield* until(jobIs("api", "timed-out"));
        const shown = view(yield* ssm.getState, "api");
        assert.equal(shown?.state, "failing");
        assert.equal(shown?.lastError?.reason, "exit-code");
      }),
    ),
  );

  it.effect("a reconnect whose start fails shows its reason", () =>
    run({ warm: true, initial: [portForward], startOutcomes: ["ok", "offline"] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        yield* ssm.control(act({ action: "reconnect", id: "api" }));
        yield* until(jobIs("api", "failed"));
        const shown = view(yield* ssm.getState, "api");
        assert.equal(shown?.state, "failing");
        assert.equal(shown?.lastError?.reason, "ssm-agent-offline");
      }),
    ),
  );

  it.effect("from State 28, cancelling a start that has not spawned returns to State 28", () =>
    run({ warm: true, initial: [portForward], startOutcomes: ["ok", "hang"] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* stoppedThenStart(h);
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(stepIs("api", "start"));
        yield* ssm.control(act({ action: "cancel", id: "api" }));
        yield* until(jobIs("api", "canceled"));
        const shown = view(yield* ssm.getState, "api");
        assert.equal(shown?.state, "stopped");
        assert.isNull(shown?.lastError);
      }),
    ),
  );

  it.effect("from State 28, cancelling a start in its read step returns to State 28", () =>
    run({ warm: true, initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until, recorded } = yield* stoppedThenStart(h);
        h.clearRecord();
        h.setProbe("outside");
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(stepIs("api", "read"));
        yield* recorded;
        yield* ssm.control(act({ action: "cancel", id: "api" }));
        yield* until(jobIs("api", "canceled"));
        const shown = view(yield* ssm.getState, "api");
        assert.equal(shown?.state, "stopped");
        assert.isNull(shown?.tunnel);
      }),
    ),
  );

  it.effect("a start that fails again for another reason shows the newer reason", () =>
    run({ warm: true, initial: [portForward], startOutcomes: ["offline"] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(jobIs("api", "failed"));
        assert.equal(view(yield* ssm.getState, "api")?.lastError?.reason, "ssm-agent-offline");
        h.setProbe("outside");
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(stepIs("api", "read"));
        yield* TestClock.adjust("60 seconds");
        yield* until(jobIs("api", "failed"));
        assert.equal(view(yield* ssm.getState, "api")?.lastError?.reason, "exit-code");
      }),
    ),
  );

  it.effect("a start that works after a failed one clears the reason", () =>
    run({ warm: true, initial: [portForward], startOutcomes: ["offline"] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(jobIs("api", "failed"));
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        assert.isNull(view(yield* ssm.getState, "api")?.lastError);
      }),
    ),
  );
});

const pendingRestart = (id: string) => (state: DesktopSsmState) =>
  view(state, id)?.state === "starting" && view(state, id)?.job?.state !== "running";

/** Ends the running plugin and what it started, as a tunnel that drops on its own. */
const dropTunnel = (h: ReturnType<typeof setup>) =>
  Effect.suspend(() => {
    const { pid, grandchild } = h.record();
    h.clearRecord();
    return killQuietly(pid, grandchild);
  });

const restartLogs = () => {
  const entries: unknown[] = [];
  const layer = Logger.layer(
    [
      Logger.make(({ message }) => {
        const [text] = Array.isArray(message) ? message : [message];
        if (typeof text === "string" && text.includes("restart")) entries.push(message);
      }),
    ],
    { mergeWithExisting: false },
  );
  return { entries, layer };
};

/** Moves the test clock in steps until `holds` does, giving the restarts' real work its time. */
const advanceUntil = (ssm: DesktopSsmService, holds: (state: DesktopSsmState) => boolean) =>
  Effect.gen(function* () {
    for (let step = 0; step < 60; step += 1) {
      if (holds(yield* ssm.getState)) return;
      yield* TestClock.adjust("5 seconds");
      for (let pause = 0; pause < 5; pause += 1) yield* realPause;
    }
    assert.fail("the awaited state did not come within five minutes of the test clock");
  });

describe("#956 a tunnel that drops on its own starts again by itself", () => {
  it.effect(
    "#956/AC-1 #956/AC-5 with its session valid it reads starting, raises no reason, and is up again after the first delay",
    () => {
      const logs = restartLogs();
      return run({ warm: true, initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          const first = h.record().pid;
          yield* dropTunnel(h);
          yield* until(pendingRestart("api"));
          const pending = view(yield* ssm.getState, "api");
          assert.isNull(pending?.lastError, "no reconnect card while a restart is pending");
          yield* TestClock.adjust("4 seconds");
          assert.strictEqual(h.startCalls.length, 1, "nothing starts before the first delay");
          yield* until(is("api", "up"));
          assert.notEqual(h.record().pid, first);
          assert.strictEqual(h.startCalls.length, 2);
          assert.deepEqual(logs.entries, [
            [
              "SSM tunnel restarted automatically",
              { connectionId: "api", attempt: 1, reason: "exit-code" },
            ],
          ]);
          assert.notInclude(JSON.stringify(logs.entries), "acme");
        }),
      ).pipe(Effect.provide(logs.layer));
    },
  );

  it.effect(
    "#956/AC-2 #956/AC-5 three attempts with growing delays, then failing with the last failure and no fourth",
    () => {
      const logs = restartLogs();
      return run(
        {
          warm: true,
          initial: [portForward],
          startOutcomes: ["ok", "offline", "offline", "offline"],
        },
        (h) =>
          Effect.gen(function* () {
            const { ssm, until } = yield* h.open;
            yield* ssm.control(act({ action: "start", id: "api" }));
            yield* until(is("api", "up"));
            yield* dropTunnel(h);
            yield* until(pendingRestart("api"));
            yield* advanceUntil(ssm, is("api", "failing"));
            const shown = view(yield* ssm.getState, "api");
            assert.equal(shown?.lastError?.reason, "ssm-agent-offline");
            assert.strictEqual(h.startCalls.length, 1 + 3, "the first start and three restarts");
            yield* TestClock.adjust("10 minutes");
            assert.strictEqual(h.startCalls.length, 4, "no fourth attempt");
            assert.equal(view(yield* ssm.getState, "api")?.state, "failing");
            assert.deepEqual(logs.entries, [
              [
                "SSM tunnel restarted automatically",
                { connectionId: "api", attempt: 1, reason: "exit-code" },
              ],
              [
                "SSM tunnel restarted automatically",
                { connectionId: "api", attempt: 2, reason: "ssm-agent-offline" },
              ],
              [
                "SSM tunnel restarted automatically",
                { connectionId: "api", attempt: 3, reason: "ssm-agent-offline" },
              ],
              [
                "SSM tunnel automatic restart gave up",
                { connectionId: "api", attempt: 3, reason: "ssm-agent-offline" },
              ],
            ]);
            // The person acting gives the attempts back.
            yield* ssm.control(act({ action: "start", id: "api" }));
            yield* until(is("api", "up"));
            yield* dropTunnel(h);
            yield* until(pendingRestart("api"));
          }),
      ).pipe(Effect.provide(logs.layer));
    },
  );

  it.effect("#956/AC-2 a tunnel that stayed up again gets its attempts back", () => {
    const logs = restartLogs();
    return run({ warm: true, initial: [portForward] }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.control(act({ action: "start", id: "api" }));
        yield* until(is("api", "up"));
        for (let drop = 0; drop < 2; drop += 1) {
          yield* dropTunnel(h);
          yield* until(pendingRestart("api"));
          yield* TestClock.adjust("5 seconds");
          yield* until(is("api", "up"));
          yield* TestClock.adjust("3 minutes");
        }
        assert.deepEqual(
          logs.entries.map((entry) => (entry as [string, { attempt: number }])[1].attempt),
          [1, 1],
        );
      }),
    ).pipe(Effect.provide(logs.layer));
  });

  const cancels = {
    "a stop by the person": (ssm: DesktopSsmService) =>
      ssm.control(act({ action: "stop", id: "api" })),
    "turning cloud connections off": (ssm: DesktopSsmService, h: ReturnType<typeof setup>) =>
      Effect.sync(() => h.setEnabled(false)).pipe(
        Effect.andThen(ssm.configure),
        Effect.andThen(Effect.sync(() => h.setEnabled(true))),
      ),
    "deleting the connection": (ssm: DesktopSsmService) =>
      ssm.control(act({ action: "remove-connection", id: "api" })),
    "editing the connection": (ssm: DesktopSsmService) =>
      ssm.control(act({ action: "update-connection", config: { ...portForward, label: "v2" } })),
  } as const;

  it.effect.each(Object.keys(cancels) as Array<keyof typeof cancels>)(
    "#956/AC-3 %s cancels a pending automatic restart",
    (way) =>
      run({ warm: true, initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          yield* dropTunnel(h);
          yield* until(pendingRestart("api"));
          const answer = yield* cancels[way](ssm, h);
          if (answer !== undefined) assert.isNull(answer.problem);
          yield* TestClock.adjust("10 minutes");
          assert.strictEqual(h.startCalls.length, 1);
          const shown = view(yield* ssm.getState, "api");
          assert.notEqual(shown?.state, "starting");
          if (way === "a stop by the person") assert.equal(shown?.state, "stopped");
        }),
      ),
  );

  it.effect(
    "#956/AC-4 a tunnel that drops with its session expired is restarted by the renewal once the session reads valid",
    () =>
      run({ warm: true, initial: [portForward] }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.control(act({ action: "start", id: "api" }));
          yield* until(is("api", "up"));
          h.setAws(acmeAws("expired", at(0)));
          yield* dropTunnel(h);
          yield* until(gone("api"));
          yield* TestClock.adjust("10 minutes");
          assert.strictEqual(h.startCalls.length, 1, "no restart while the session is expired");
          yield* h.emit(acmeAws("valid", at(36_000_000)));
          yield* until(is("api", "up"));
          assert.strictEqual(h.startCalls.length, 2);
        }),
      ),
  );
});
