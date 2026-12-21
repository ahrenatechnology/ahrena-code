import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import {
  MachineAwsConnector,
  MachineAwsSignInEnded,
  MachineAwsSignInStarted,
} from "@t3tools/contracts";

import { ssoCacheFileName } from "./AwsSsoCache.ts";
import * as MachineAwsRpc from "./MachineAwsRpc.ts";
import * as MachineAwsSessions from "./MachineAwsSessions.ts";

const PORTAL_HOST = "example-portal.awsapps.com";
const CODE_URI = `https://${PORTAL_HOST}/start/#/device?user_code=ABCD-EFGH`;
const CONFIG = `
[sso-session dev]
sso_start_url = https://${PORTAL_HOST}/start
sso_region = us-east-2

[sso-session ops]
sso_start_url = https://${PORTAL_HOST}/start
sso_region = us-east-2

[profile dev-admin]
sso_session = dev
sso_account_id = 111111111111
sso_role_name = Admin

[profile ops-admin]
sso_session = ops
sso_account_id = 111111111111
sso_role_name = Admin
region = us-east-2
`;

interface Call {
  readonly args: ReadonlyArray<string>;
  readonly command: string;
  readonly options: Record<string, unknown>;
  closed: boolean;
}

interface FakeOptions {
  /** `null`: the `aws` binary cannot be spawned. */
  readonly version: string | null;
  readonly loginOutput?: string;
}

const encode = (text: string) => new TextEncoder().encode(text);
const SPAWN_FAILURE_TEXT = "SPAWN-FAILURE-TEXT /secret/path";

const makeFake = (options: FakeOptions) =>
  Effect.gen(function* () {
    const calls: Call[] = [];
    const probeCodes = new Map<string, { code: number; stderr: string }>([
      ["dev-admin", { code: 0, stderr: "" }],
      ["ops-admin", { code: 255, stderr: "Error loading SSO Token: Token for ops does not exist" }],
    ]);
    const loginExit = yield* Deferred.make<number>();
    const outputConsumed = yield* Deferred.make<void>();
    const finished = (code: number, stdout: Stream.Stream<Uint8Array>, stderr = "") =>
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(code) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout,
        stderr: Stream.make(encode(stderr)),
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    const loginHandle = () =>
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(2),
        exitCode: Deferred.await(loginExit).pipe(Effect.map(ChildProcessSpawner.ExitCode)),
        exitStatus: Effect.never,
        isRunning: Effect.succeed(true),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        // The next pull happens only after the service has handled the chunk before it.
        stdout: Stream.make(encode(options.loginOutput ?? "")).pipe(
          Stream.concat(
            Stream.fromEffect(
              Deferred.succeed(outputConsumed, undefined).pipe(
                Effect.andThen(Deferred.await(loginExit)),
              ),
            ).pipe(Stream.drain),
          ),
        ),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    const spawner = ChildProcessSpawner.make((command) => {
      if (!ChildProcess.isStandardCommand(command)) {
        return Effect.die("expected a standard command");
      }
      const { command: exe, options: spawnOptions } = command;
      const args = command.args.map(String);
      const call: Call = {
        command: String(exe),
        args,
        options: { ...spawnOptions },
        closed: false,
      };
      calls.push(call);
      if (options.version === null) {
        return Effect.fail(
          PlatformError.systemError({
            _tag: "NotFound",
            module: "ChildProcess",
            method: "spawn",
            description: SPAWN_FAILURE_TEXT,
          }),
        );
      }
      const handle = (() => {
        if (args[0] === "--version") return finished(0, Stream.make(encode(options.version)));
        if (args[0] === "sts") {
          const probe = probeCodes.get(args[3] ?? "") ?? { code: 1, stderr: "" };
          return finished(
            probe.code,
            Stream.make(encode('{"Account":"111111111111"}')),
            probe.stderr,
          );
        }
        return loginHandle();
      })();
      return Effect.acquireRelease(Effect.succeed(handle), () =>
        Effect.sync(() => {
          call.closed = true;
        }),
      );
    });
    const probesOf = () => calls.filter((call) => call.args[0] === "sts");
    const loginsOf = () => calls.filter((call) => call.args[0] === "sso");
    return { spawner, calls, probeCodes, probesOf, loginsOf, loginExit, outputConsumed };
  });

const LOGIN_OUTPUT = `Browser will not be automatically opened.\nOpen the following URL:\n\n${CODE_URI}\n\nThen enter the code:\n\nABCD-EFGH\n`;

const withMachine = <A, E>(
  options: FakeOptions,
  use: (
    fake: Effect.Success<ReturnType<typeof makeFake>>,
    service: MachineAwsSessions.MachineAwsSessions["Service"],
    logs: string[],
    rewriteConfig: (text: string) => Effect.Effect<void>,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  config = CONFIG,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fileSystem.makeTempDirectoryScoped();
    const cacheDir = path.join(home, ".aws", "sso", "cache");
    yield* fileSystem.makeDirectory(cacheDir, { recursive: true });
    yield* fileSystem.writeFileString(path.join(home, ".aws", "config"), config);
    yield* fileSystem.writeFileString(
      path.join(cacheDir, ssoCacheFileName({ kind: "sso-session", name: "ops", startUrl: null })),
      JSON.stringify({
        accessToken: "SECRET-ACCESS-TOKEN",
        refreshToken: "SECRET-REFRESH-TOKEN",
        clientSecret: "SECRET-CLIENT-SECRET",
        expiresAt: "2026-01-01T00:00:00Z",
      }),
    );
    const fake = yield* makeFake(options);
    const logs: string[] = [];
    const environment = Layer.mergeAll(
      Layer.succeed(HostProcess.HomeDirectory, home),
      Layer.succeed(HostProcess.Environment, {}),
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, fake.spawner),
      Logger.layer([Logger.make((entry) => void logs.push(JSON.stringify(entry.message)))]),
    );
    const machine = MachineAwsSessions.layer.pipe(
      Layer.provide(environment),
      Layer.provide(NodeServices.layer),
    );
    return yield* Effect.gen(function* () {
      const rewriteConfig = (text: string) =>
        fileSystem.writeFileString(path.join(home, ".aws", "config"), text).pipe(Effect.orDie);
      return yield* use(fake, yield* MachineAwsSessions.MachineAwsSessions, logs, rewriteConfig);
    }).pipe(Effect.provide(Layer.provideMerge(machine, environment)));
  }).pipe(Effect.scoped);

const encodeStarted = Schema.encodeUnknownEffect(MachineAwsSignInStarted);
const encodeEnded = Schema.encodeUnknownEffect(MachineAwsSignInEnded);
const encodeConnector = Schema.encodeUnknownEffect(MachineAwsConnector);
const decodeConnector = Schema.decodeUnknownEffect(MachineAwsConnector);

it.layer(NodeServices.layer)("MachineAwsSessions", (it) => {
  it.effect("#549/AC-1 reports dev valid and ops expired with their facts and no token", () =>
    withMachine({ version: "aws-cli/2.22.1 Python/3.12" }, (_fake, service) =>
      Effect.gen(function* () {
        const view = yield* service.view;
        const [dev, ops] = view.sessions;
        assert.strictEqual(view.state, "expired");
        assert.deepStrictEqual(view.cli, { found: true, version: 2, deviceCodeSupported: true });
        assert.deepStrictEqual([dev?.name, dev?.state, dev?.expiresAt], ["dev", "valid", null]);
        assert.deepStrictEqual(
          [ops?.name, ops?.kind, ops?.state, ops?.startUrlHost, ops?.region, ops?.expiresAt],
          ["ops", "sso-session", "expired", PORTAL_HOST, "us-east-2", "2026-01-01T00:00:00.000Z"],
        );
        assert.deepStrictEqual(ops?.profiles, [
          { name: "ops-admin", accountId: "111111111111", roleName: "Admin", region: "us-east-2" },
        ]);
        assert.notMatch(JSON.stringify(view), /SECRET|start"/);
      }),
    ),
  );

  it.effect("does not probe before the first read and then at most every five minutes", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (fake, service) =>
      Effect.gen(function* () {
        assert.strictEqual(fake.calls.length, 0);
        yield* service.view;
        assert.strictEqual(fake.probesOf().length, 2);
        yield* TestClock.adjust("4 minutes");
        yield* service.view;
        assert.strictEqual(fake.probesOf().length, 2);
        yield* TestClock.adjust("2 minutes");
        yield* service.view;
        assert.strictEqual(fake.probesOf().length, 4);
      }),
    ),
  );

  it.effect(
    "#549/AC-2 signs in by device code: exact argv, only link, code and expiry out, nothing logged",
    () =>
      withMachine({ version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT }, (fake, service, logs) =>
        Effect.gen(function* () {
          const startedMs = yield* Clock.currentTimeMillis;
          const started = yield* service.startLogin("ops");
          assert.strictEqual(started.kind, "started");
          yield* Deferred.await(fake.outputConsumed);
          const again = yield* service.startLogin("ops");
          assert.strictEqual(again.kind, "already-running");
          assert.strictEqual(fake.loginsOf().length, 1);

          const [login] = fake.loginsOf();
          assert.strictEqual(login?.command, "aws");
          assert.deepStrictEqual(login?.args, [
            "sso",
            "login",
            "--sso-session",
            "ops",
            "--use-device-code",
            "--no-browser",
          ]);
          assert.notStrictEqual(login?.options["shell"], true);
          assert.strictEqual(login?.options["stdin"], "ignore");
          assert.strictEqual(login?.options["detached"], true);
          assert.strictEqual(login?.options["killSignal"], "SIGTERM");

          const running = (yield* service.view).sessions[1]?.login;
          assert.deepStrictEqual(running?.deviceCode, {
            verificationUri: CODE_URI,
            userCode: "ABCD-EFGH",
            expiresAt: DateTime.formatIso(DateTime.makeUnsafe(startedMs + 300_000)),
          });
          assert.strictEqual(running?.state, "running");

          fake.probeCodes.set("ops-admin", { code: 0, stderr: "" });
          yield* Deferred.succeed(fake.loginExit, 0);
          yield* service.awaitLogin("ops");
          const done = yield* service.view;
          assert.strictEqual(done.sessions[1]?.login.state, "succeeded");
          assert.strictEqual(done.sessions[1]?.login.deviceCode, null);
          assert.strictEqual(done.sessions[1]?.state, "valid");
          assert.notMatch(logs.join("\n"), /ABCD-EFGH|111111111111|SECRET|device\?user_code/);
        }),
      ),
  );

  it.effect("#549/AC-2 drops a code whose link is not on the session's portal", () =>
    withMachine(
      {
        version: "aws-cli/2.22.1",
        loginOutput: `https://other-portal.awsapps.com/start/#/device\nABCD-EFGH\n`,
      },
      (fake, service) =>
        Effect.gen(function* () {
          yield* service.startLogin("ops");
          yield* Deferred.await(fake.outputConsumed);
          const running = (yield* service.view).sessions[1]?.login;
          assert.strictEqual(running?.state, "running");
          assert.strictEqual(running?.deviceCode, null);
        }),
    ),
  );

  it.effect("cancel and the 300 s timeout end the process through its scope", () =>
    withMachine({ version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT }, (fake, service) =>
      Effect.gen(function* () {
        yield* service.startLogin("ops");
        yield* Deferred.await(fake.outputConsumed);
        const canceled = yield* service.cancelLogin("ops");
        assert.strictEqual(canceled.kind === "canceled" && canceled.login.state, "canceled");
        assert.strictEqual(fake.loginsOf()[0]?.closed, true);
        assert.deepStrictEqual(yield* service.cancelLogin("ops"), { kind: "not-running" });
        assert.deepStrictEqual(yield* service.cancelLogin("nope"), { kind: "unknown" });

        yield* service.startLogin("ops");
        yield* TestClock.adjust("300 seconds");
        yield* service.awaitLogin("ops");
        assert.strictEqual(fake.loginsOf()[1]?.closed, true);
        assert.strictEqual((yield* service.view).sessions[1]?.login.state, "timed-out");
      }),
    ),
  );

  it.effect("refuses a sign-in it cannot run and leaks nothing of why", () =>
    Effect.gen(function* () {
      const refusal = (
        version: string | null,
        name: string,
        config?: string,
        breakAfter?: string,
      ) =>
        withMachine(
          { version },
          (_fake, service, logs, rewriteConfig) =>
            Effect.gen(function* () {
              if (breakAfter !== undefined) {
                yield* service.view;
                yield* rewriteConfig(breakAfter);
              }
              const result = yield* service.startLogin(name);
              const seen =
                JSON.stringify(result) + JSON.stringify(yield* service.view) + logs.join("");
              assert.notInclude(seen, "SPAWN-FAILURE-TEXT");
              assert.notInclude(seen, "/secret/path");
              return result;
            }),
          config,
        );
      assert.deepStrictEqual(await_(yield* refusal("aws-cli/2.22.1", "nope")), "unknown");
      assert.deepStrictEqual(await_(yield* refusal(null, "ops")), "cli-missing");
      assert.deepStrictEqual(await_(yield* refusal("aws-cli/1.32.0", "ops")), "cli-unsupported");
      assert.deepStrictEqual(
        await_(yield* refusal("aws-cli/2.21.9", "ops")),
        "device-code-unsupported",
      );
      assert.deepStrictEqual(
        await_(
          yield* refusal(
            "aws-cli/2.22.1",
            "--debug",
            "[sso-session --debug]\nsso_start_url = https://a.awsapps.com/start\nsso_region = us-east-2\n",
          ),
        ),
        "name-not-supported",
      );
      assert.deepStrictEqual(
        await_(yield* refusal("aws-cli/2.22.1", "ops", undefined, "[profile a\nregion = x\n")),
        "invalid-file",
      );
    }),
  );

  it.effect(
    "#549/AC-2 the sign-in RPC answers with only the link, code and expiry, then the wait ends it",
    () =>
      withMachine({ version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT }, (fake, service, logs) =>
        Effect.gen(function* () {
          const rpc = MachineAwsRpc.make(service);
          const startedMs = yield* Clock.currentTimeMillis;
          const started = yield* rpc.signInStart({ session: "ops" });
          const onWire = yield* encodeStarted(started);
          assert.strictEqual(onWire.status, "started");
          assert.deepStrictEqual(onWire.login.deviceCode, {
            verificationUri: CODE_URI,
            userCode: "ABCD-EFGH",
            expiresAt: DateTime.formatIso(DateTime.makeUnsafe(startedMs + 300_000)),
          });
          assert.strictEqual(onWire.login.state, "running");

          const again = yield* rpc.signInStart({ session: "ops" });
          assert.strictEqual(again.status, "already-running");
          assert.strictEqual(fake.loginsOf().length, 1);

          const waiting = yield* Effect.forkChild(rpc.signInWait({ session: "ops" }));
          fake.probeCodes.set("ops-admin", { code: 0, stderr: "" });
          yield* Deferred.succeed(fake.loginExit, 0);
          const ended = yield* encodeEnded(yield* Fiber.join(waiting));
          assert.strictEqual(ended.login.state, "succeeded");
          assert.strictEqual(ended.login.exitCode, 0);
          assert.strictEqual(ended.login.deviceCode, null);
          assert.notMatch(logs.join("\n"), /ABCD-EFGH|111111111111|SECRET|device\?user_code/);
        }),
      ),
  );

  it.effect("#549/AC-2 the cancel RPC ends a running sign-in and says when none runs", () =>
    withMachine({ version: "aws-cli/2.22.1", loginOutput: LOGIN_OUTPUT }, (_fake, service) =>
      Effect.gen(function* () {
        const rpc = MachineAwsRpc.make(service);
        yield* rpc.signInStart({ session: "ops" });
        const canceled = yield* rpc.signInCancel({ session: "ops" });
        assert.strictEqual(canceled.login.state, "canceled");
        assert.strictEqual(canceled.login.deviceCode, null);
        assert.strictEqual(
          (yield* Effect.flip(rpc.signInCancel({ session: "ops" }))).reason,
          "not-running",
        );
        assert.strictEqual(
          (yield* Effect.flip(rpc.signInCancel({ session: "nope" }))).reason,
          "unknown",
        );
      }),
    ),
  );

  it.effect("#549/AC-2 a refused sign-in is a reason code, with none of why", () =>
    withMachine({ version: null }, (_fake, service, logs) =>
      Effect.gen(function* () {
        const rpc = MachineAwsRpc.make(service);
        const refused = yield* Effect.flip(rpc.signInStart({ session: "ops" }));
        assert.strictEqual(refused._tag, "MachineAwsSignInError");
        assert.strictEqual(refused.reason, "cli-missing");
        assert.notMatch(JSON.stringify(refused) + logs.join(""), /SPAWN-FAILURE-TEXT|secret\/path/);
      }),
    ),
  );

  it.effect("#549/AC-4 the sessions answer carries no cache content and fits the contract", () =>
    withMachine({ version: "aws-cli/2.22.1" }, (_fake, service, logs) =>
      Effect.gen(function* () {
        const connector = yield* MachineAwsRpc.make(service).sessions;
        const onWire = JSON.stringify(yield* encodeConnector(connector));
        assert.notMatch(onWire, /SECRET|accessToken|refreshToken|clientSecret|"startUrl"/);
        assert.deepStrictEqual(yield* decodeConnector(JSON.parse(onWire)), connector);
        assert.deepStrictEqual(
          connector.sessions.map((session) => [session.name, session.state]),
          [
            ["dev", "valid"],
            ["ops", "expired"],
          ],
        );
        assert.notMatch(logs.join("\n"), /SECRET|111111111111/);
      }),
    ),
  );
});

const await_ = (result: MachineAwsSessions.StartLoginResult): string =>
  result.kind === "refused" ? result.reason : result.kind;
