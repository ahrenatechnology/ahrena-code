import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ssoCacheFileName } from "../src/cloud/AwsSsoCache.ts";
import * as MachineAwsSessions from "../src/cloud/MachineAwsSessions.ts";

export const PORTAL_HOST = "example-portal.awsapps.com";
export const CODE_URI = `https://${PORTAL_HOST}/start/#/device?user_code=ABCD-EFGH`;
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

export interface Call {
  readonly args: ReadonlyArray<string>;
  readonly command: string;
  readonly options: Record<string, unknown>;
  /** The test clock's time when the command was spawned. */
  readonly atMs: number;
  closed: boolean;
}

export interface FakeOptions {
  /** `null`: the `aws` binary cannot be spawned. */
  readonly version: string | null;
  readonly loginOutput?: string;
}

export interface Fake {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly calls: ReadonlyArray<Call>;
  /** `hang`: the call never exits, so only the service's own timeout ends it. */
  readonly probeCodes: Map<string, { code: number; stderr: string; hang?: boolean }>;
  readonly probesOf: () => ReadonlyArray<Call>;
  readonly loginsOf: () => ReadonlyArray<Call>;
  readonly loginExit: Deferred.Deferred<number>;
  readonly outputConsumed: Deferred.Deferred<void>;
}

const encode = (text: string) => new TextEncoder().encode(text);
export const SPAWN_FAILURE_TEXT = "SPAWN-FAILURE-TEXT /secret/path";

const makeFake = (options: FakeOptions): Effect.Effect<Fake> =>
  Effect.gen(function* () {
    const calls: Call[] = [];
    const probeCodes = new Map<string, { code: number; stderr: string; hang?: boolean }>([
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
    const hangingHandle = () =>
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(3),
        exitCode: Effect.never,
        exitStatus: Effect.never,
        isRunning: Effect.succeed(true),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.empty,
        stderr: Stream.empty,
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
    const spawn = (command: ChildProcess.Command, atMs: number) => {
      if (!ChildProcess.isStandardCommand(command)) {
        return Effect.die("expected a standard command");
      }
      const { command: exe, options: spawnOptions } = command;
      const args = command.args.map(String);
      const call: Call = {
        command: String(exe),
        args,
        options: { ...spawnOptions },
        atMs,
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
          if (probe.hang === true) return hangingHandle();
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
    };
    const spawner = ChildProcessSpawner.make((command) =>
      Clock.currentTimeMillis.pipe(Effect.flatMap((atMs) => spawn(command, atMs))),
    );
    const probesOf = () => calls.filter((call) => call.args[0] === "sts");
    const loginsOf = () => calls.filter((call) => call.args[0] === "sso");
    return { spawner, calls, probeCodes, probesOf, loginsOf, loginExit, outputConsumed };
  });

export const LOGIN_OUTPUT = `Browser will not be automatically opened.\nOpen the following URL:\n\n${CODE_URI}\n\nThen enter the code:\n\nABCD-EFGH\n`;

export const withMachine = <A, E>(
  options: FakeOptions,
  use: (
    fake: Fake,
    service: MachineAwsSessions.MachineAwsSessions["Service"],
    logs: string[],
    rewriteConfig: (text: string) => Effect.Effect<void>,
    /** Rewrites the ops token's `expiresAt` the way the CLI does after a refresh. */
    setOpsExpiry: (expiresAt: string) => Effect.Effect<void>,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  config = CONFIG,
): Effect.Effect<A, E | PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fileSystem.makeTempDirectoryScoped();
    const cacheDir = path.join(home, ".aws", "sso", "cache");
    yield* fileSystem.makeDirectory(cacheDir, { recursive: true });
    yield* fileSystem.writeFileString(path.join(home, ".aws", "config"), config);
    const opsCache = path.join(
      cacheDir,
      ssoCacheFileName({ kind: "sso-session", name: "ops", startUrl: null }),
    );
    const setOpsExpiry = (expiresAt: string) =>
      fileSystem
        .writeFileString(
          opsCache,
          `{"accessToken":"SECRET-ACCESS-TOKEN","refreshToken":"SECRET-REFRESH-TOKEN","clientId":"SECRET-CLIENT-ID","clientSecret":"SECRET-CLIENT-SECRET","registrationExpiresAt":"2027-01-01T00:00:00Z","expiresAt":"${expiresAt}"}`,
        )
        .pipe(Effect.orDie);
    yield* setOpsExpiry("2026-01-01T00:00:00Z");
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
      return yield* use(
        fake,
        yield* MachineAwsSessions.MachineAwsSessions,
        logs,
        rewriteConfig,
        setOpsExpiry,
      );
    }).pipe(Effect.provide(Layer.provideMerge(machine, environment)));
  }).pipe(Effect.scoped);
