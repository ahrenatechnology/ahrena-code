import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  SAFE_CLI_NAME,
  classifyProbe,
  connectorStateOf,
  deviceCodeOnSessionPortal,
  extractDeviceCode,
  loginArgv,
  parseAwsVersion,
  sessionStateOf,
  type AwsConnectorView,
  type AwsDeviceCode,
  type AwsLoginState,
  type AwsLoginView,
  type AwsProbeResult,
  type AwsSessionView,
} from "@t3tools/shared/machineAws";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as PlatformError from "effect/PlatformError";

import {
  awsConfigPath,
  parseAwsConfig,
  type AwsConfig,
  type AwsConfigSession,
} from "./AwsConfigFile.ts";
import { readSsoCache } from "./AwsSsoCache.ts";

const PROBE_EVERY_MS = 5 * 60_000;
const PROBE_TIMEOUT = Duration.seconds(15);
const VERSION_TIMEOUT = Duration.seconds(15);
const LOGIN_TIMEOUT = Duration.seconds(300);
const LOGIN_TIMEOUT_MS = Duration.toMillis(LOGIN_TIMEOUT);
const KILL_GRACE = Duration.seconds(5);
/** How long AWS accepts a device code; the CLI does not report it. */
const DEVICE_CODE_TTL_MS = 10 * 60_000;
/** How long a sign-in's answer waits for the CLI to print its link and code. */
const PROMPT_WAIT = Duration.seconds(20);
const MAX_SCAN_CHARS = 16 * 1024;
const MAX_KEPT_CHARS = 16 * 1024;
const MAX_CONFIG_BYTES = 1_000_000;
const DEVICE_CODE_MINOR = 22;

export type LoginRefusal =
  | "unknown"
  | "invalid-file"
  | "cli-missing"
  | "cli-unsupported"
  | "device-code-unsupported"
  | "name-not-supported";

export type StartLoginResult =
  | { readonly kind: "started" | "already-running"; readonly login: AwsLoginView }
  | { readonly kind: "refused"; readonly reason: LoginRefusal };

export type CancelLoginResult =
  | { readonly kind: "canceled"; readonly login: AwsLoginView }
  | { readonly kind: "not-running" }
  | { readonly kind: "unknown" };

export class MachineAwsSessions extends Context.Service<
  MachineAwsSessions,
  {
    /** The machine's AWS SSO sessions and their state. Probes only the sessions not probed in 5 min. */
    readonly view: Effect.Effect<AwsConnectorView>;
    /** Starts `aws sso login` by device code for one session of the machine's config, by name. */
    readonly startLogin: (name: string) => Effect.Effect<StartLoginResult>;
    readonly cancelLogin: (name: string) => Effect.Effect<CancelLoginResult>;
    /**
     * Starts the sign-in like `startLogin`, then answers once the CLI has printed its link and code
     * (or the sign-in ended, or {@link PROMPT_WAIT} passed): the login it returns carries them.
     */
    readonly signIn: (name: string) => Effect.Effect<StartLoginResult>;
    /** Returns once the session's latest sign-in has ended; at once when there is none. */
    readonly awaitLogin: (name: string) => Effect.Effect<void>;
  }
>()("ahrena-code/cloud/MachineAwsSessions") {}

interface CliRun {
  readonly spawned: boolean;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

interface CliInput {
  readonly args: ReadonlyArray<string>;
  readonly timeout: Duration.Input;
  /** `ignore` never opens the pipe; `text` keeps a capped copy; `tap` also hands each piece on. */
  readonly stdout: "ignore" | "text" | "tap";
  readonly stderr: "ignore" | "text";
  readonly onStdout?: (text: string) => Effect.Effect<void>;
}

const NOT_RUN: CliRun = { spawned: false, exitCode: null, timedOut: false, stdout: "", stderr: "" };
const TIMED_OUT: CliRun = { ...NOT_RUN, spawned: true, timedOut: true };

const collect = (
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  keep: boolean,
  tap: ((text: string) => Effect.Effect<void>) | undefined,
) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFoldEffect(
      () => "",
      (kept, text) =>
        Effect.gen(function* () {
          if (tap !== undefined) yield* tap(text);
          return keep ? `${kept}${text}`.slice(0, MAX_KEPT_CHARS) : kept;
        }),
    ),
  );

/**
 * Runs `aws` without a shell, in its own process group, stdin closed, from the home folder. The
 * output is read only for what `input` asks and never logged; a failure to run logs the error's
 * tag and code, never its text.
 */
const runAws = (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"], home: string) =>
  Effect.fn("MachineAwsSessions.runAws")(
    function* (input: CliInput) {
      const child = yield* spawner.spawn(
        ChildProcess.make("aws", input.args, {
          cwd: home,
          stdin: "ignore",
          stdout: input.stdout === "ignore" ? "ignore" : "pipe",
          stderr: input.stderr === "ignore" ? "ignore" : "pipe",
          env: { AWS_PAGER: "", AWS_EC2_METADATA_DISABLED: "true" },
          extendEnv: true,
          detached: true,
          windowsHide: true,
          killSignal: "SIGTERM",
          forceKillAfter: KILL_GRACE,
        }),
      );
      const [stdout, stderr, exit] = yield* Effect.all(
        [
          collect(child.stdout, input.stdout === "text", input.onStdout),
          collect(child.stderr, input.stderr === "text", undefined),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return {
        spawned: true,
        exitCode: Number(exit),
        timedOut: false,
        stdout,
        stderr,
      } satisfies CliRun;
    },
    Effect.scoped,
    (self, input) =>
      self.pipe(
        Effect.timeoutOption(input.timeout),
        Effect.map(Option.getOrElse((): CliRun => TIMED_OUT)),
        Effect.catchTags({
          PlatformError: (error) =>
            Effect.logWarning("The aws process could not run.", {
              operation: input.args[0] ?? "unknown",
              failure: error._tag,
              code: error.reason._tag,
            }).pipe(Effect.as(NOT_RUN)),
        }),
      ),
  );

interface CliInfo {
  readonly found: boolean;
  readonly version: number | null;
  readonly deviceCodeSupported: boolean;
}

interface Run {
  state: AwsLoginState;
  readonly startedMs: number;
  endedMs: number | null;
  exitCode: number | null;
  deviceCode: AwsDeviceCode | null;
  alive: boolean;
  scanning: boolean;
  scanned: string;
  readonly done: Deferred.Deferred<void>;
  /** Done once the scan found the code, gave up looking, or the run ended. */
  readonly prompted: Deferred.Deferred<void>;
  fiber: Fiber.Fiber<void> | null;
}

const isoOf = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const loginView = (run: Run | undefined): AwsLoginView => ({
  state: run?.state ?? "idle",
  mode: run === undefined ? null : "device-code",
  startedAt: run === undefined ? null : isoOf(run.startedMs),
  endedAt: run?.endedMs == null ? null : isoOf(run.endedMs),
  timeoutSeconds: LOGIN_TIMEOUT_MS / 1000,
  exitCode: run?.exitCode ?? null,
  deviceCode: run?.state === "running" ? run.deviceCode : null,
});

const refusalOf = (
  session: AwsConfigSession | undefined,
  fileFailed: boolean,
  cli: CliInfo,
): LoginRefusal | null => {
  if (session === undefined) return "unknown";
  if (fileFailed) return "invalid-file";
  if (!cli.found) return "cli-missing";
  if (cli.version !== 2) return "cli-unsupported";
  if (!session.loginSupported) return "name-not-supported";
  return cli.deviceCodeSupported ? null : "device-code-unsupported";
};

const EMPTY_CONFIG: AwsConfig = { sessions: [], outOfScope: [] };

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const environment = yield* HostProcess.Environment;
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const configFile = awsConfigPath(environment, home);
  const run = runAws(spawner, home);

  const state = {
    config: EMPTY_CONFIG,
    file: { status: "missing" } as AwsConnectorView["configFile"],
    stamp: null as string | null,
    cli: null as CliInfo | null,
    probes: new Map<string, { result: AwsProbeResult; atMs: number }>(),
    runs: new Map<string, Run>(),
  };

  const detectCli = Effect.fn("MachineAwsSessions.detectCli")(function* (again: boolean) {
    const known = state.cli;
    if (known !== null && !(again && (!known.found || known.version !== 2))) return known;
    const ran = yield* run({
      args: ["--version"],
      timeout: VERSION_TIMEOUT,
      stdout: "text",
      stderr: "text",
    });
    // v1 prints its banner on stderr.
    const version = ran.spawned ? parseAwsVersion(`${ran.stdout}\n${ran.stderr}`) : null;
    const supported =
      version !== null &&
      (version.major > 2 || (version.major === 2 && version.minor >= DEVICE_CODE_MINOR));
    const info: CliInfo = {
      found: ran.spawned,
      version: version?.major ?? null,
      deviceCodeSupported: supported,
    };
    state.cli = info;
    return info;
  });

  /** Re-reads the file when its modification time or size changed; a parse error keeps the last good reading. */
  const refreshConfig = Effect.fn("MachineAwsSessions.refreshConfig")(function* () {
    const info = yield* fileSystem.stat(configFile).pipe(Effect.option);
    if (Option.isNone(info)) {
      state.config = EMPTY_CONFIG;
      state.file = { status: "missing" };
      state.stamp = "missing";
      return;
    }
    const size = Number(info.value.size);
    const stamp = `${Option.match(info.value.mtime, { onNone: () => 0, onSome: (d) => d.getTime() })}:${size}`;
    if (stamp === state.stamp) return;
    state.stamp = stamp;
    const body =
      size > MAX_CONFIG_BYTES
        ? Option.none<string>()
        : yield* fileSystem.readFileString(configFile).pipe(Effect.option);
    if (Option.isNone(body)) {
      state.file = { status: "error", error: { line: 0, message: "could not read the file" } };
      return;
    }
    const parsed = parseAwsConfig(body.value);
    if (!parsed.ok) {
      state.file = { status: "error", error: { line: parsed.line, message: parsed.message } };
      return;
    }
    state.config = parsed.config;
    state.file = { status: "ok" };
    for (const name of state.probes.keys()) {
      if (!parsed.config.sessions.some((session) => session.name === name))
        state.probes.delete(name);
    }
  });

  const probeSession = Effect.fn("MachineAwsSessions.probe")(function* (session: AwsConfigSession) {
    const profile = session.profiles.find((candidate) => SAFE_CLI_NAME.test(candidate.name));
    if (profile === undefined) return;
    // Only the outcome is kept: the probe's stdout is never read and its stderr is only matched.
    const ran = yield* run({
      args: ["sts", "get-caller-identity", "--profile", profile.name, "--output", "json"],
      timeout: PROBE_TIMEOUT,
      stdout: "ignore",
      stderr: "text",
    });
    const result: AwsProbeResult =
      ran.spawned && !ran.timedOut ? classifyProbe(ran.exitCode, ran.stderr) : "unknown";
    state.probes.set(session.name, { result, atMs: yield* Clock.currentTimeMillis });
  });

  const refreshAndProbe = Effect.gen(function* () {
    yield* refreshConfig();
    const cli = yield* detectCli(false);
    if (!cli.found || cli.version !== 2) return;
    const now = yield* Clock.currentTimeMillis;
    for (const session of state.config.sessions) {
      const probe = state.probes.get(session.name);
      if (probe === undefined || now - probe.atMs >= PROBE_EVERY_MS) yield* probeSession(session);
    }
  });

  const sessionView = Effect.fn("MachineAwsSessions.sessionView")(function* (
    session: AwsConfigSession,
  ) {
    const cache = yield* readSsoCache(home, {
      kind: session.kind,
      name: session.name,
      startUrl: session.startUrl,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    const probe = state.probes.get(session.name);
    return {
      name: session.name,
      kind: session.kind,
      startUrlHost: session.startUrlHost,
      region: session.region,
      loginSupported: session.loginSupported,
      state: sessionStateOf(probe?.result ?? null, cache.exists),
      expiresAt: cache.expiresAt,
      checkedAt: probe === undefined ? null : isoOf(probe.atMs),
      profiles: session.profiles,
      login: loginView(state.runs.get(session.name)),
    } satisfies AwsSessionView;
  });

  const view = Effect.gen(function* () {
    yield* lock.withPermits(1)(refreshAndProbe);
    const sessions = yield* Effect.forEach(state.config.sessions, sessionView);
    const cli = state.cli ?? { found: false, version: null, deviceCodeSupported: false };
    return {
      state: connectorStateOf(
        cli,
        sessions.map((session) => session.state),
      ),
      cli: { found: cli.found, version: cli.version, deviceCodeSupported: cli.deviceCodeSupported },
      configFile: state.file,
      sessions,
      outOfScope: state.config.outOfScope,
    } satisfies AwsConnectorView;
  }).pipe(Effect.withSpan("MachineAwsSessions.view"));

  /** Picks the code out of the CLI's stdout; a link off the session's portal is never kept. */
  const scanStdout = (session: AwsConfigSession, running: Run) =>
    Effect.fnUntraced(function* (text: string) {
      if (!running.scanning || running.state !== "running") return;
      running.scanned = `${running.scanned}${text}`.slice(0, MAX_SCAN_CHARS);
      const found = extractDeviceCode(running.scanned);
      if (found.verificationUri === null || found.userCode === null) {
        running.scanning = running.scanned.length < MAX_SCAN_CHARS;
        if (!running.scanning) yield* Deferred.succeed(running.prompted, undefined);
        return;
      }
      running.scanning = false;
      running.scanned = "";
      if (deviceCodeOnSessionPortal(found.verificationUri, session.startUrlHost, session.region)) {
        const now = yield* Clock.currentTimeMillis;
        const expiresMs = Math.min(now + DEVICE_CODE_TTL_MS, running.startedMs + LOGIN_TIMEOUT_MS);
        running.deviceCode = {
          verificationUri: found.verificationUri,
          userCode: found.userCode,
          expiresAt: isoOf(expiresMs),
        };
      }
      yield* Deferred.succeed(running.prompted, undefined);
    });

  const finishRun = Effect.fn("MachineAwsSessions.finishRun")(function* (
    session: AwsConfigSession,
    running: Run,
    outcome: AwsLoginState,
    exitCode: number | null,
  ) {
    if (running.state === "running") running.state = outcome;
    running.alive = false;
    running.deviceCode = null;
    running.exitCode = exitCode;
    running.endedMs ??= yield* Clock.currentTimeMillis;
    yield* Effect.logInfo("machine aws login ended", {
      session: session.name,
      outcome: running.state,
    });
    yield* Deferred.succeed(running.prompted, undefined);
    yield* Deferred.succeed(running.done, undefined);
    if (running.state === "succeeded") yield* lock.withPermits(1)(probeSession(session));
  });

  const runLogin = Effect.fn("MachineAwsSessions.runLogin")(function* (
    session: AwsConfigSession,
    running: Run,
    args: ReadonlyArray<string>,
  ) {
    const ran = yield* run({
      args,
      timeout: LOGIN_TIMEOUT,
      stdout: "tap",
      stderr: "ignore",
      onStdout: scanStdout(session, running),
    });
    const outcome: AwsLoginState = ran.timedOut
      ? "timed-out"
      : ran.exitCode === 0
        ? "succeeded"
        : "failed";
    yield* finishRun(session, running, outcome, ran.exitCode);
  });

  const startLogin = Effect.fn("MachineAwsSessions.startLogin")(function* (
    name: string,
  ): Effect.fn.Return<StartLoginResult> {
    const current = state.runs.get(name);
    if (current?.alive === true) return { kind: "already-running", login: loginView(current) };
    yield* refreshConfig();
    const cli = yield* detectCli(true);
    const session = state.config.sessions.find((candidate) => candidate.name === name);
    const reason = refusalOf(session, state.file.status === "error", cli);
    const args = session === undefined ? null : loginArgv(session);
    if (reason !== null || session === undefined || args === null) {
      return { kind: "refused", reason: reason ?? "name-not-supported" };
    }
    if (state.runs.get(name)?.alive === true) {
      return { kind: "already-running", login: loginView(state.runs.get(name)) };
    }
    const running: Run = {
      state: "running",
      startedMs: yield* Clock.currentTimeMillis,
      endedMs: null,
      exitCode: null,
      deviceCode: null,
      alive: true,
      scanning: true,
      scanned: "",
      done: yield* Deferred.make<void>(),
      prompted: yield* Deferred.make<void>(),
      fiber: null,
    };
    state.runs.set(name, running);
    yield* Effect.logInfo("machine aws login started", { session: name });
    running.fiber = yield* runLogin(session, running, args).pipe(
      Effect.onInterrupt(() => finishRun(session, running, "canceled", null)),
      Effect.forkIn(scope),
    );
    return { kind: "started", login: loginView(running) };
  });

  const signIn = Effect.fn("MachineAwsSessions.signIn")(function* (
    name: string,
  ): Effect.fn.Return<StartLoginResult> {
    const started = yield* startLogin(name);
    if (started.kind === "refused") return started;
    const running = state.runs.get(name);
    if (running !== undefined) {
      yield* Deferred.await(running.prompted).pipe(Effect.timeoutOption(PROMPT_WAIT));
    }
    return { kind: started.kind, login: loginView(running) };
  });

  const cancelLogin = Effect.fn("MachineAwsSessions.cancelLogin")(function* (
    name: string,
  ): Effect.fn.Return<CancelLoginResult> {
    const running = state.runs.get(name);
    if (running?.alive === true && running.fiber !== null) {
      running.state = "canceled";
      running.endedMs = yield* Clock.currentTimeMillis;
      yield* Fiber.interrupt(running.fiber);
      return { kind: "canceled", login: loginView(running) };
    }
    yield* refreshConfig();
    return state.config.sessions.some((session) => session.name === name)
      ? { kind: "not-running" }
      : { kind: "unknown" };
  });

  const awaitLogin = (name: string) => {
    const running = state.runs.get(name);
    return running === undefined ? Effect.void : Deferred.await(running.done);
  };

  return MachineAwsSessions.of({ view, startLogin, signIn, cancelLogin, awaitLogin });
});

export const layer = Layer.effect(MachineAwsSessions, make);
