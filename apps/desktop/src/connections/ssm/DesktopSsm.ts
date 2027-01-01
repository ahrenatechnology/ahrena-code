import type {
  DesktopAwsState,
  DesktopSsmAction,
  DesktopSsmConnectionConfig,
  DesktopSsmConnectionView,
  DesktopSsmJob,
  DesktopSsmJobKind,
  DesktopSsmPortView,
  DesktopSsmProblem,
  DesktopSsmState,
  DesktopSsmStep,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { DesktopAwsCloud } from "../../cloud/DesktopAwsCloud.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import { profileEnvironment } from "./SsmSdk.ts";
import {
  cloudLookup,
  credentialsLive,
  endOf,
  signedInSince,
  signInAndWait,
} from "./SsmCloudLink.ts";
import { SsmConnectionStore } from "./SsmConnectionStore.ts";
import {
  deriveConnection,
  keepsTail,
  outputTail,
  reasonFromBytes,
  type Failure,
  type Memo,
} from "./SsmConnectionState.ts";
import { type SsmProxyRequest, type SsmProxyResponse } from "./proxy/SsmProxyProtocol.ts";
import { ssmPluginPath } from "./SsmPluginPath.ts";
import { installProxyLauncher } from "./proxy/SsmProxyLauncher.ts";
import { SsmPortProbe, type SsmPortOutcome } from "./SsmPortProbe.ts";
import {
  type ServerPortCheck,
  checkServerPortMove,
  movedPortProbeSpec,
  runMovedPortProbe,
  savedWithMovedPort,
  serverPortMoveOf,
} from "./SsmServerPortCheck.ts";
import { retargetMovedServerPort } from "./SsmServerPortMove.ts";
import { knownNames, makeMachines } from "./SsmMachines.ts";
import { SsmStartSession, type SsmStartSessionError } from "./SsmStartSession.ts";
import { runTunnelProcess } from "./SsmTunnelProcess.ts";
import { type TunnelSpec, buildTunnel, sessionRequest } from "./SsmTunnelSpec.ts";

export class DesktopSsm extends Context.Service<
  DesktopSsm,
  {
    readonly getState: Effect.Effect<DesktopSsmState>;
    /** Probes the forwarded ports, then answers like `getState`. */
    readonly refresh: Effect.Effect<DesktopSsmState>;
    readonly control: (action: DesktopSsmAction) => Effect.Effect<DesktopSsmState>;
    /** Bytes of tunnel output held in memory: zero unless a tunnel is running. */
    readonly heldOutputBytes: Effect.Effect<number>;
    /** Opens one SSH session for the `ssm-proxy` command, signing in first when the session ended. */
    readonly grant: (request: SsmProxyRequest) => Effect.Effect<SsmProxyResponse>;
    /** Reads the Labs flag again: switched off, every owned tunnel is stopped. */
    readonly configure: Effect.Effect<void>;
    readonly subscribe: (
      listener: (state: DesktopSsmState) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/connections/ssm/DesktopSsm") {}

export interface DesktopSsmOptions {
  /** The absolute path of the `ssh` that carries an `ssh-over-ssm` connection. */
  readonly sshPath: string;
}

export type DesktopSsmRequirements =
  | DesktopAwsCloud
  | SsmStartSession
  | SsmPortProbe
  | SsmConnectionStore
  | ChildProcessSpawner.ChildProcessSpawner
  | DesktopEnvironment.DesktopEnvironment
  | DesktopClientSettings.DesktopClientSettings
  | Scope.Scope;

class SsmJobFailure extends Schema.TaggedError<SsmJobFailure>()("SsmJobFailure", {
  state: Schema.Literals(["failed", "timed-out"]),
}) {}

const MAX_CONNECTIONS = 64;
/** The one port an `ssh-over-ssm` connection reaches on its node. */
const SSH_PORT = 22;
const READY_TIMEOUT = "60 seconds";
const NO_PORTS_SETTLE = "3 seconds";
const PROBE_EVERY = "10 seconds";
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

const JOBS: Readonly<Record<DesktopSsmJobKind, readonly [DesktopSsmStep, ...DesktopSsmStep[]]>> = {
  start: ["start", "read"],
  stop: ["stop"],
  reconnect: ["stop", "start", "read"],
  "login-and-start": ["login", "start", "read"],
};
/**
 * A stop ends its process with SIGTERM and, after 3 s, SIGKILL: half a minute is far past that,
 * and short enough that a stop that did not finish is something the person still waits on.
 */
const STOP_TIMEOUT_SECONDS = 30;
const START_TIMEOUT_SECONDS = 180;
const STEP_TIMEOUT_SECONDS: Readonly<Record<DesktopSsmStep, number>> = {
  login: 300,
  stop: STOP_TIMEOUT_SECONDS,
  start: START_TIMEOUT_SECONDS,
  read: 60,
};

/** Starts tried after a renewal for a tunnel that dropped on expiry, before it is left down. */
const MAX_RENEWAL_RESTARTS = 3;

/** The wait before each start of a tunnel that dropped on its own; one start per entry. */
const AUTO_RESTART_DELAYS = ["5 seconds", "15 seconds", "45 seconds"] as const;
/** A tunnel up this long before it drops gets its automatic starts back. */
const STAYED_UP_MILLIS = 2 * 60 * 1000;

/** Who asked for the process to end: the first cause wins, except that the person's always does. */
type StopCause = "person" | "expiry" | "internal";

const DISABLED: DesktopSsmState = {
  status: "disabled",
  connections: [],
  problem: null,
  storeUnreadable: false,
};

const isoOf = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

/** What one connection keeps between two reads of its state. */
interface Runtime {
  job: DesktopSsmJob | null;
  jobFiber: Fiber.Fiber<unknown, unknown> | null;
  tunnel: Fiber.Fiber<unknown, unknown> | null;
  tunnelSince: string | null;
  stopCause: StopCause | null;
  localPorts: ReadonlyArray<number>;
  /** The config the running tunnel was started with; an edit saved meanwhile applies on the next start. */
  started: DesktopSsmConnectionConfig | null;
  probes: ReadonlyMap<number, SsmPortOutcome>;
  /** The running `ssh-over-ssm` tunnel's command, which the one-shot 3780 check rides. */
  spec: TunnelSpec | null;
  /**
   * What the last look at the host found about the 3773 to 3780 move. It outlives the tunnel, so
   * the next connect can start on 3780 and save the profile once that connect succeeds.
   */
  portCheck: ServerPortCheck | null;
  /** The profile a start moved to 3780, saved when that start's tunnel answers. */
  movedProfile: DesktopSsmConnectionConfig | null;
  stoppedAt: string | null;
  failure: Failure | null;
  memo: Memo | null;
  /** The tail of what the current or last run wrote. It is read for a reason code and dropped. */
  output: Uint8Array[];
  outputBytes: number;
  /** Set when the tunnel dropped on credential expiry: the restarts the next renewals have tried. */
  renewalRestarts: number | null;
  /** The starts the app made since the tunnel last stayed up or the person acted on it. */
  autoRestarts: number;
  /** The scheduled starts of a tunnel that dropped on its own, while they run. */
  autoRestart: Fiber.Fiber<unknown, unknown> | null;
}

const freshRuntime = (): Runtime => ({
  job: null,
  jobFiber: null,
  tunnel: null,
  tunnelSince: null,
  stopCause: null,
  localPorts: [],
  started: null,
  probes: new Map(),
  spec: null,
  portCheck: null,
  movedProfile: null,
  stoppedAt: null,
  failure: null,
  memo: null,
  output: [],
  outputBytes: 0,
  renewalRestarts: null,
  autoRestarts: 0,
  autoRestart: null,
});

const appendOutput = (runtime: Runtime, chunk: Uint8Array) => {
  runtime.output.push(chunk);
  runtime.outputBytes += chunk.length;
  while (runtime.outputBytes > MAX_OUTPUT_BYTES && runtime.output.length > 1) {
    runtime.outputBytes -= runtime.output.shift()?.length ?? 0;
  }
};

const outputBytes = (runtime: Runtime): Uint8Array => {
  const joined = new Uint8Array(runtime.outputBytes);
  let offset = 0;
  for (const chunk of runtime.output) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
};

const portViews = (
  config: DesktopSsmConnectionConfig,
  runtime: Runtime,
): ReadonlyArray<DesktopSsmPortView> => {
  const view = (localPort: number | null, remotePort: number, label: string | null) => {
    const outcome = localPort === null ? undefined : runtime.probes.get(localPort);
    return {
      localPort,
      remotePort,
      label,
      probe: outcome?.probe ?? "outside",
      holder: outcome?.holder ?? null,
    } as const;
  };
  if (config.kind === "ssh-over-ssm") {
    return config.forwards.map((f) => view(f.localPort, f.remotePort, f.label ?? null));
  }
  return [view(runtime.localPorts[0] ?? null, config.remotePort, null)];
};

const startFailureReason = (error: SsmStartSessionError): Failure["reason"] =>
  error.reason === "target-offline"
    ? "ssm-agent-offline"
    : error.reason === "failed"
      ? "exit-code"
      : "sso-expired";

const localPortsOf = (config: DesktopSsmConnectionConfig): ReadonlyArray<number> =>
  config.kind === "ssh-over-ssm" ? config.forwards.map((forward) => forward.localPort) : [];

const hasPortConflict = (
  config: DesktopSsmConnectionConfig,
  others: Iterable<DesktopSsmConnectionConfig>,
): boolean => {
  const taken = new Set<number>();
  for (const other of others) for (const port of localPortsOf(other)) taken.add(port);
  const own = localPortsOf(config);
  return new Set(own).size !== own.length || own.some((port) => taken.has(port));
};

export const make = Effect.fn("DesktopSsm.make")(function* (options: DesktopSsmOptions) {
  const scope = yield* Scope.Scope;
  const cloud = yield* DesktopAwsCloud;
  const startSession = yield* SsmStartSession;
  const portProbe = yield* SsmPortProbe;
  const store = yield* SsmConnectionStore;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const settings = yield* DesktopClientSettings.DesktopClientSettings;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const changes = yield* PubSub.sliding<void>(1);
  const awsStates = yield* PubSub.unbounded<DesktopAwsState>();
  const connections = new Map<string, DesktopSsmConnectionConfig>();
  const runtimes = new Map<string, Runtime>();
  let problem: DesktopSsmProblem | null = null;
  /** Set when the saved connections could not be read; nothing is written over that file. */
  let storeUnreadable = false;

  const notify = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const machines = makeMachines({
    scope,
    home: environment.homeDirectory,
    sshPath: options.sshPath,
    aws: cloud.getState,
    preferProbeProfiles: cloud.preferProbeProfiles,
    login: (sessionId) => loginForCloudProfile(sessionId),
    cancelLogin: (sessionId) => cloud.control({ action: "cancel", sessionId }).pipe(Effect.asVoid),
    saved: () => connections.values(),
    notify,
    spawner,
    portProbe,
    fileSystem,
    path,
  });
  const runtimeOf = (id: string): Runtime => {
    const known = runtimes.get(id);
    if (known !== undefined) return known;
    const created = freshRuntime();
    runtimes.set(id, created);
    return created;
  };
  const enabled = settings.get.pipe(
    Effect.map((value) => Option.isSome(value) && value.value.cloudConnectionsEnabled),
    Effect.orElseSucceed(() => false),
  );

  const viewOf = (config: DesktopSsmConnectionConfig, aws: DesktopAwsState, now: number) => {
    const runtime = runtimeOf(config.id);
    const lookup = cloudLookup(aws, config.sessionId, now);
    // Dropped, not only hidden: a later check that cannot run must not bring the evidence back.
    if (signedInSince(runtime.failure, lookup)) runtime.failure = null;
    const { view, memo } = deriveConnection({
      config,
      job: runtime.job,
      jobAlive: runtime.jobFiber !== null,
      stoppedAt: runtime.stoppedAt,
      failure: runtime.failure,
      failureRenewed:
        runtime.failure?.session != null && credentialsLive(aws, runtime.failure.session.sessionId),
      autoRestartPending: runtime.autoRestart !== null,
      tunnel: {
        alive: runtime.tunnel !== null,
        since: runtime.tunnelSince,
        sessionId: runtime.started?.sessionId ?? null,
        end:
          runtime.tunnel !== null && runtime.started !== null
            ? endOf(aws, runtime.started.sessionId)
            : null,
      },
      ports: portViews(runtime.started ?? config, runtime),
      cloud: lookup,
      now,
      memo: runtime.memo,
      serverPortMove: serverPortMoveOf(runtime.portCheck),
    });
    runtime.memo = memo;
    return view;
  };

  const getState: Effect.Effect<DesktopSsmState> = Effect.gen(function* () {
    if (!(yield* enabled)) return DISABLED;
    const aws = yield* cloud.getState;
    const now = yield* Clock.currentTimeMillis;
    const views = [...connections.values()].map((config) => viewOf(config, aws, now));
    return {
      status: "idle",
      connections: views,
      machines: machines.views(aws, now),
      problem: storeUnreadable ? "storage-unavailable" : problem,
      storeUnreadable,
    };
  });
  const viewNow = (id: string) =>
    getState.pipe(
      Effect.map((state) => state.connections.find((candidate) => candidate.config.id === id)),
    );

  /** A failure is newer than the stop the person made before it: the connection is no longer stopped. */
  const recordFailure = (runtime: Runtime, failure: Failure) => {
    runtime.failure = failure;
    runtime.stoppedAt = null;
  };

  /** Ends the owned process tree and waits until it is gone. */
  const stopTunnel = (runtime: Runtime, cause: StopCause) =>
    Effect.suspend(() => {
      const fiber = runtime.tunnel;
      if (fiber === null) return Effect.void;
      if (cause === "person" || runtime.stopCause === null) runtime.stopCause = cause;
      return Fiber.interrupt(fiber);
    });

  /**
   * The wait for a stop, which gives up after its limit and leaves the stop running. It waits
   * uninterruptibly (a cancel has already interrupted the job) on fibers detached from the service
   * scope: a fiber forked into a closing scope never starts, so the wait would have no limit.
   */
  const stopTunnelWithin = Effect.fn("DesktopSsm.stopTunnelWithin")(function* (
    runtime: Runtime,
    cause: StopCause,
  ) {
    const done = yield* Deferred.make<void>();
    yield* Effect.interruptible(
      stopTunnel(runtime, cause).pipe(Effect.ensuring(Deferred.succeed(done, undefined))),
    ).pipe(Effect.forkDetach);
    const timer = yield* Effect.interruptible(
      Effect.sleep(Duration.seconds(STOP_TIMEOUT_SECONDS)).pipe(
        Effect.andThen(Deferred.succeed(done, undefined)),
      ),
    ).pipe(Effect.forkDetach);
    yield* Deferred.await(done);
    yield* Fiber.interrupt(timer);
  });

  const giveUp = (id: string, runtime: Runtime, reason: Failure["reason"]) =>
    Effect.logInfo("SSM tunnel automatic restart gave up", {
      connectionId: id,
      attempt: runtime.autoRestarts,
      reason,
    });

  /** Starts the tunnel again after each delay until one start holds or the delays run out. */
  const restartDropped = Effect.fn("DesktopSsm.restartDropped")(function* (
    id: string,
    runtime: Runtime,
    dropReason: Failure["reason"],
  ): Effect.fn.Return<void> {
    let reason = dropReason;
    for (const delay of AUTO_RESTART_DELAYS.slice(runtime.autoRestarts)) {
      yield* Effect.sleep(delay);
      runtime.autoRestarts += 1;
      yield* Effect.logInfo("SSM tunnel restarted automatically", {
        connectionId: id,
        attempt: runtime.autoRestarts,
        reason,
      });
      yield* runJob("start", id, "app");
      const job = runtime.jobFiber;
      if (job === null) break;
      yield* Fiber.await(job);
      if (runtime.job?.state === "succeeded") break;
      reason = runtime.failure?.reason ?? reason;
      if (reason === "sso-expired") {
        runtime.renewalRestarts = 0;
        break;
      }
      if (runtime.autoRestarts >= AUTO_RESTART_DELAYS.length) yield* giveUp(id, runtime, reason);
    }
    runtime.autoRestart = null;
    yield* notify;
  });

  /**
   * What follows a tunnel that ended on its own: an expired login waits for the renewal, any other
   * drop starts again after a delay, a bounded number of times.
   */
  const afterDrop = Effect.fn("DesktopSsm.afterDrop")(function* (
    id: string,
    runtime: Runtime,
    drop: {
      readonly reason: Failure["reason"];
      readonly sessionLive: boolean;
      readonly stayedUp: boolean;
    },
  ) {
    if (drop.reason === "sso-expired" || !drop.sessionLive) {
      runtime.renewalRestarts = 0;
      return;
    }
    if (drop.stayedUp) runtime.autoRestarts = 0;
    if (runtime.autoRestarts >= AUTO_RESTART_DELAYS.length) {
      return yield* giveUp(id, runtime, drop.reason);
    }
    runtime.autoRestart = yield* restartDropped(id, runtime, drop.reason).pipe(
      Effect.forkIn(scope),
    );
  });

  /** A pending automatic start is dropped, and the attempts with it, when anyone else acts. */
  const cancelAutoRestart = (runtime: Runtime) =>
    Effect.suspend(() => {
      const fiber = runtime.autoRestart;
      runtime.autoRestart = null;
      runtime.autoRestarts = 0;
      return fiber === null ? Effect.void : Fiber.interrupt(fiber);
    });

  const onTunnelExit = (id: string, runtime: Runtime) => (exit: Exit.Exit<number, unknown>) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const at = isoOf(now);
      const cause = runtime.stopCause;
      const { started, tunnelSince } = runtime;
      runtime.tunnel = null;
      runtime.tunnelSince = null;
      runtime.started = null;
      runtime.stopCause = null;
      runtime.probes = new Map();
      runtime.spec = null;
      // A look that found no move is taken again on the next tunnel; a move found waits for its save.
      if (runtime.portCheck?.evidence?.servesMovedPort !== true) runtime.portCheck = null;
      if (cause === null) {
        const output = outputBytes(runtime);
        const exitCode = Exit.isSuccess(exit) ? exit.value : null;
        const reason = reasonFromBytes(output, 0, exitCode);
        const aws = yield* cloud.getState;
        recordFailure(runtime, {
          reason,
          at,
          exitCode,
          session: null,
          ...(keepsTail(reason)
            ? {
                outputTail: outputTail(output, 0, {
                  hosts: [],
                  profiles: [...knownNames(aws), ...aws.outOfScope],
                }),
              }
            : {}),
        });
        // A drop inside a job is that job's failure; an interrupted one was ended by the app.
        if (runtime.jobFiber === null && started !== null && !Exit.hasInterrupts(exit)) {
          const upFor =
            tunnelSince === null
              ? 0
              : now - DateTime.toEpochMillis(DateTime.makeUnsafe(tunnelSince));
          yield* afterDrop(id, runtime, {
            reason,
            sessionLive: credentialsLive(aws, started.sessionId),
            stayedUp: upFor >= STAYED_UP_MILLIS,
          });
        }
      } else if (cause === "person") {
        // A stop that ran out of time is the person's still: it lands here when the process ends.
        runtime.stoppedAt = at;
        runtime.failure = null;
        runtime.renewalRestarts = null;
      }
      runtime.output = [];
      runtime.outputBytes = 0;
      yield* notify;
    });

  const failStart = Effect.fn("DesktopSsm.failStart")(function* (
    runtime: Runtime,
    reason: Failure["reason"],
  ) {
    const at = isoOf(yield* Clock.currentTimeMillis);
    recordFailure(runtime, { reason, at, exitCode: null, session: null });
    return yield* new SsmJobFailure({ state: "failed" });
  });

  const startStep = Effect.fn("DesktopSsm.startStep")(function* (
    saved: DesktopSsmConnectionConfig,
    runtime: Runtime,
  ) {
    // A host found serving 3780 is reached there from this start on; the profile is saved once it answers.
    const evidence = runtime.portCheck?.evidence ?? null;
    const config = evidence === null ? saved : retargetMovedServerPort(saved, evidence);
    runtime.movedProfile = config === saved ? null : config;
    // A start over a tunnel whose process lives (its ports stopped answering) replaces it.
    yield* stopTunnel(runtime, "internal");
    const aws = yield* cloud.getState;
    const entry = aws.sessions.find((candidate) => candidate.id === config.sessionId);
    const profile = entry?.status === "valid" ? yield* cloud.profileOf(config.sessionId) : null;
    if (profile === null) return yield* failStart(runtime, "sso-expired");
    const env = profileEnvironment(profile.name, config.region);
    const localPort =
      config.kind === "port-forward"
        ? yield* portProbe.freePort.pipe(Effect.catch(() => failStart(runtime, "exit-code")))
        : null;
    // An ssh session opens its own session through the ssm-proxy command, so ssh holds none.
    const session =
      config.kind === "ssh-over-ssm"
        ? null
        : yield* startSession
            .start({
              region: config.region,
              targetId: config.targetId,
              request: sessionRequest(config, localPort),
              profile: profile.name,
            })
            .pipe(Effect.catch((error) => failStart(runtime, startFailureReason(error))));
    // Only ssh uses the launcher, and only a launcher this app wrote; a port-forward never reads proxyPath.
    const launcher =
      config.kind === "ssh-over-ssm"
        ? yield* installProxyLauncher(environment).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
          )
        : Option.some(ssmPluginPath(environment));
    if (Option.isNone(launcher)) return yield* failStart(runtime, "exit-code");
    const spec = buildTunnel({
      config,
      localPort,
      session,
      proxyPath: launcher.value,
      pluginPath: ssmPluginPath(environment),
      sshPath: options.sshPath,
      knownHostsPath: path.join(environment.stateDir, "ssm_known_hosts"),
    });
    const since = isoOf(yield* Clock.currentTimeMillis);
    // The process and its record in `runtime` come together: a time limit or a cancel that lands
    // between them would leave a process nothing could stop.
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        runtime.output = [];
        runtime.outputBytes = 0;
        runtime.localPorts = spec.localPorts;
        runtime.started = config;
        runtime.spec = config.kind === "ssh-over-ssm" ? spec : null;
        runtime.tunnelSince = since;
        runtime.tunnel = yield* restore(
          runTunnelProcess({
            spec,
            environment: config.kind === "ssh-over-ssm" ? {} : env,
            onOutput: (chunk) => appendOutput(runtime, chunk),
          }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
        ).pipe(Effect.onExit(onTunnelExit(config.id, runtime)), Effect.forkIn(scope));
      }),
    );
  });

  /** Once per live tunnel, a 3773 forward with no answer asks the host, over the same SSH route, about 3780. */
  const checkPortMove = Effect.fn("DesktopSsm.checkPortMove")(function* (runtime: Runtime) {
    const { spec, started } = runtime;
    if (spec === null || started === null || runtime.portCheck?.evidence != null) return;
    runtime.portCheck = yield* checkServerPortMove(
      portViews(started, runtime),
      runMovedPortProbe(movedPortProbeSpec(spec)).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
    );
  });

  /** After the connect a move started on 3780 answers, its profile is saved through the store. */
  const saveMovedProfile = Effect.fn("DesktopSsm.saveMovedProfile")(function* (runtime: Runtime) {
    const moved = runtime.movedProfile;
    const evidence = runtime.portCheck?.evidence ?? null;
    runtime.movedProfile = null;
    if (moved === null || evidence === null) return;
    const next = savedWithMovedPort([...connections.values()], moved.id, evidence);
    if (next === null) return;
    if (yield* persist(next)) {
      connections.set(moved.id, moved);
      runtime.portCheck = null;
    }
  });

  const probePorts = Effect.fn("DesktopSsm.probePorts")(function* (runtime: Runtime) {
    const owned = runtime.tunnel !== null;
    const entries = yield* Effect.forEach(
      runtime.localPorts,
      (port) =>
        portProbe.probe(port, owned).pipe(Effect.map((outcome) => [port, outcome] as const)),
      { concurrency: "unbounded" },
    );
    runtime.probes = new Map(entries);
    yield* checkPortMove(runtime);
    return entries.some(([, outcome]) => outcome.probe === "responding");
  });

  const readStep = (runtime: Runtime) => {
    const settle = Effect.gen(function* () {
      if (runtime.localPorts.length === 0) {
        yield* Effect.sleep(NO_PORTS_SETTLE);
        return runtime.tunnel !== null;
      }
      while (runtime.tunnel !== null) {
        if (yield* probePorts(runtime)) return true;
        yield* Effect.sleep("500 millis");
      }
      return false;
    });
    return settle.pipe(
      Effect.timeoutOrElse({
        duration: READY_TIMEOUT,
        orElse: () =>
          Clock.currentTimeMillis.pipe(
            Effect.map((now) => {
              if (runtime.tunnel !== null) {
                recordFailure(runtime, {
                  reason: "exit-code",
                  at: isoOf(now),
                  exitCode: null,
                  session: null,
                });
              }
              return false;
            }),
          ),
      }),
      Effect.flatMap((ready) =>
        ready
          ? Effect.sync(() => {
              // A tunnel that answers ends what the last stop or failure said of this connection.
              runtime.stoppedAt = null;
              runtime.renewalRestarts = null;
              runtime.failure = null;
            }).pipe(Effect.andThen(saveMovedProfile(runtime)))
          : Effect.fail(new SsmJobFailure({ state: "failed" })),
      ),
    );
  };

  const stopStep = Effect.fn("DesktopSsm.stopStep")(function* (runtime: Runtime) {
    yield* stopTunnel(runtime, "person");
    runtime.renewalRestarts = null;
    runtime.stoppedAt = isoOf(yield* Clock.currentTimeMillis);
    runtime.failure = null;
  });

  const signIn = (sessionId: string) => signInAndWait(cloud, awsStates, sessionId);

  // The one way a cloud profile is signed in: a login change swaps this body and nothing else.
  const loginForCloudProfile = (sessionId: string) => signIn(sessionId);

  const loginStep = Effect.fn("DesktopSsm.loginStep")(function* (
    config: DesktopSsmConnectionConfig,
  ) {
    const outcome = yield* loginForCloudProfile(config.sessionId);
    if (outcome !== "valid")
      return yield* new SsmJobFailure({ state: outcome === "timed-out" ? "timed-out" : "failed" });
  });

  const refuse = (
    reason: Extract<SsmProxyResponse, { ok: false }>["reason"],
  ): SsmProxyResponse => ({
    ok: false,
    reason,
  });

  const grant = Effect.fn("DesktopSsm.grant")(function* (
    request: SsmProxyRequest,
  ): Effect.fn.Return<SsmProxyResponse> {
    if (!(yield* enabled)) return refuse("disabled");
    const known = (yield* cloud.getState).sessions.some(
      (candidate) => candidate.id === request.sessionId,
    );
    if (!known) return refuse("unknown-session");
    const saved = [...connections.values()].some(
      (config) =>
        config.kind === "ssh-over-ssm" &&
        config.sessionId === request.sessionId &&
        config.region === request.region &&
        config.targetId === request.targetId &&
        request.port === SSH_PORT,
    );
    if (!saved) return refuse("unknown-session");
    const valid = (state: DesktopAwsState) =>
      credentialsLive(state, request.sessionId)
        ? cloud.profileOf(request.sessionId)
        : Effect.succeed(null);
    let profile = yield* valid(yield* cloud.getState);
    if (profile === null) {
      const outcome = yield* loginForCloudProfile(request.sessionId);
      if (outcome === "timed-out") return refuse("sign-in-timed-out");
      if (outcome !== "valid") return refuse("sign-in-failed");
      profile = yield* valid(yield* cloud.getState);
      if (profile === null) return refuse("sign-in-failed");
    }
    const outcome = yield* startSession
      .start({
        region: request.region,
        targetId: request.targetId,
        request: {
          documentName: "AWS-StartSSHSession",
          parameters: { portNumber: [String(request.port)] },
        },
        profile: profile.name,
      })
      .pipe(Effect.result);
    if (Result.isFailure(outcome)) {
      const reason = outcome.failure.reason;
      return refuse(reason === "expired" ? "sign-in-failed" : reason);
    }
    return {
      ok: true,
      session: {
        SessionId: outcome.success.sessionId,
        TokenValue: Redacted.value(outcome.success.tokenValue),
        StreamUrl: outcome.success.streamUrl,
      },
    };
  });

  /** A start that ran out of time is State 25's "did not finish"; a stop that did leaves its process as it is. */
  const timedOut = Effect.fn("DesktopSsm.timedOut")(function* (
    step: DesktopSsmStep,
    runtime: Runtime,
  ) {
    if (step === "start") {
      const at = isoOf(yield* Clock.currentTimeMillis);
      recordFailure(runtime, { reason: "exit-code", at, exitCode: null, session: null });
    }
    return yield* new SsmJobFailure({ state: "timed-out" });
  });

  const runStep = (step: DesktopSsmStep, config: DesktopSsmConnectionConfig, runtime: Runtime) => {
    if (step === "login") return loginStep(config);
    if (step === "read") return readStep(runtime);
    return (step === "stop" ? stopStep(runtime) : startStep(config, runtime)).pipe(
      Effect.timeoutOrElse({
        duration: Duration.seconds(STEP_TIMEOUT_SECONDS[step]),
        orElse: () => timedOut(step, runtime),
      }),
    );
  };

  const enterStep = Effect.fn("DesktopSsm.enterStep")(function* (
    runtime: Runtime,
    step: DesktopSsmStep,
  ) {
    const at = isoOf(yield* Clock.currentTimeMillis);
    if (runtime.job !== null) {
      runtime.job = {
        ...runtime.job,
        step,
        stepStartedAt: at,
        stepTimeoutSeconds: STEP_TIMEOUT_SECONDS[step],
      };
    }
    yield* notify;
  });

  const finishJob = (runtime: Runtime) => (exit: Exit.Exit<"succeeded" | "failed" | "timed-out">) =>
    Effect.gen(function* () {
      const state = Exit.isSuccess(exit) ? exit.value : "canceled";
      // A stop step already ends the process; waiting on it again would only hold the job open.
      if (state !== "succeeded" && runtime.job?.step !== "stop") {
        yield* stopTunnelWithin(runtime, "internal");
      }
      const at = isoOf(yield* Clock.currentTimeMillis);
      if (runtime.job !== null) runtime.job = { ...runtime.job, state, endedAt: at };
      runtime.jobFiber = null;
      yield* notify;
    });

  const jobBody = Effect.fn("DesktopSsm.jobBody")(function* (
    kind: DesktopSsmJobKind,
    config: DesktopSsmConnectionConfig,
    runtime: Runtime,
  ) {
    return yield* Effect.gen(function* () {
      for (const step of JOBS[kind]) {
        yield* enterStep(runtime, step);
        yield* runStep(step, config, runtime);
      }
      return "succeeded" as const;
    }).pipe(
      Effect.catchTags({ SsmJobFailure: (failure) => Effect.succeed(failure.state) }),
      Effect.onExit(finishJob(runtime)),
    );
  });

  const setProblem = (next: DesktopSsmProblem) => Effect.sync(() => void (problem = next));

  const allowed = (kind: DesktopSsmJobKind, view: DesktopSsmConnectionView): boolean => {
    if (kind === "start") return view.actions.start;
    if (kind === "stop") return view.actions.stop;
    return kind === "reconnect" ? view.actions.reconnect : view.actions.loginAndStart;
  };

  const runJob = Effect.fn("DesktopSsm.runJob")(function* (
    kind: DesktopSsmJobKind,
    id: string,
    origin: "person" | "app" = "person",
  ) {
    const config = connections.get(id);
    const view = yield* viewNow(id);
    if (config === undefined || view === undefined) return yield* setProblem("unknown-connection");
    const runtime = runtimeOf(id);
    if (runtime.jobFiber !== null) return yield* setProblem("busy");
    if (!allowed(kind, view)) return yield* setProblem("not-allowed");
    if (origin === "person") yield* cancelAutoRestart(runtime);
    const startedAt = isoOf(yield* Clock.currentTimeMillis);
    const [first] = JOBS[kind];
    runtime.job = {
      kind,
      steps: JOBS[kind],
      step: first,
      state: "running",
      startedAt,
      endedAt: null,
      stepStartedAt: startedAt,
      stepTimeoutSeconds: STEP_TIMEOUT_SECONDS[first],
    };
    runtime.jobFiber = yield* jobBody(kind, config, runtime).pipe(Effect.forkIn(scope));
    yield* Effect.yieldNow;
  });

  const cancelJob = Effect.fn("DesktopSsm.cancelJob")(function* (id: string) {
    const config = connections.get(id);
    const runtime = runtimeOf(id);
    const fiber = runtime.jobFiber;
    const pending = runtime.autoRestart !== null;
    yield* cancelAutoRestart(runtime);
    if (config === undefined || fiber === null) {
      return pending ? undefined : yield* setProblem("not-allowed");
    }
    runtime.renewalRestarts = null;
    if (runtime.job?.step === "login") {
      yield* cloud.control({ action: "cancel", sessionId: config.sessionId });
    }
    yield* Fiber.interrupt(fiber);
  });

  const stopOne = Effect.fn("DesktopSsm.stopOne")(function* (id: string) {
    const runtime = runtimeOf(id);
    yield* cancelAutoRestart(runtime);
    if (runtime.jobFiber !== null) yield* Fiber.interrupt(runtime.jobFiber);
    runtime.renewalRestarts = null;
    yield* stopTunnel(runtime, "internal");
  });

  const stopAll = Effect.suspend(() =>
    Effect.forEach([...connections.keys()], stopOne, { discard: true }).pipe(
      Effect.andThen(notify),
    ),
  );

  const persist = (next: ReadonlyArray<DesktopSsmConnectionConfig>) =>
    storeUnreadable
      ? Effect.succeed(false)
      : store.save(next).pipe(
          Effect.as(true),
          Effect.catch(() => setProblem("storage-unavailable").pipe(Effect.as(false))),
        );

  const saveConnection = Effect.fn("DesktopSsm.saveConnection")(function* (
    config: DesktopSsmConnectionConfig,
  ) {
    const aws = yield* cloud.getState;
    if (connections.has(config.id)) return yield* setProblem("connection-exists");
    if (connections.size >= MAX_CONNECTIONS) return yield* setProblem("too-many-connections");
    if (!aws.sessions.some((entry) => entry.id === config.sessionId))
      return yield* setProblem("unknown-session");
    if (hasPortConflict(config, connections.values())) return yield* setProblem("port-conflict");
    if (yield* persist([...connections.values(), config])) connections.set(config.id, config);
  });

  const updateConnection = Effect.fn("DesktopSsm.updateConnection")(function* (
    config: DesktopSsmConnectionConfig,
  ) {
    const aws = yield* cloud.getState;
    if (!connections.has(config.id)) return yield* setProblem("unknown-connection");
    if (runtimeOf(config.id).jobFiber !== null) return yield* setProblem("busy");
    if (!aws.sessions.some((entry) => entry.id === config.sessionId))
      return yield* setProblem("unknown-session");
    const others = [...connections.values()].filter((other) => other.id !== config.id);
    if (hasPortConflict(config, others)) return yield* setProblem("port-conflict");
    const next = [...connections.values()].map((known) =>
      known.id === config.id ? config : known,
    );
    if (!(yield* persist(next))) return;
    connections.set(config.id, config);
    // A renewal or a drop restarts only what the person started; the edited config was never started.
    runtimeOf(config.id).renewalRestarts = null;
    yield* cancelAutoRestart(runtimeOf(config.id));
  });

  const removeConnection = Effect.fn("DesktopSsm.removeConnection")(function* (id: string) {
    if (!connections.has(id)) return yield* setProblem("unknown-connection");
    yield* stopOne(id);
    const rest = [...connections.values()].filter((config) => config.id !== id);
    if (!(yield* persist(rest))) return;
    connections.delete(id);
    runtimes.delete(id);
  });

  const machineStep = Effect.fn("DesktopSsm.machineStep")(function* (
    action: Exclude<DesktopSsmAction, { action: "save-connection" | "update-connection" }>,
  ) {
    if (action.action === "cancel") return yield* machines.cancel(action.id);
    if (
      action.action === "start" ||
      action.action === "stop" ||
      action.action === "reconnect" ||
      action.action === "login-and-start"
    ) {
      return yield* machines.run(action.action, action.id, yield* cloud.getState);
    }
    return "not-allowed" as const;
  });

  const dispatchMachine = Effect.fn("DesktopSsm.dispatchMachine")(function* (
    action: Exclude<DesktopSsmAction, { action: "save-connection" | "update-connection" }>,
  ) {
    const next = yield* machineStep(action);
    if (next !== null) yield* setProblem(next);
  });

  const dispatch = (action: DesktopSsmAction) => {
    if (action.action === "save-connection" || action.action === "update-connection") {
      const { id } = action.config;
      if (!connections.has(id) && machines.owns(id)) return setProblem("not-allowed");
      return action.action === "save-connection"
        ? saveConnection(action.config)
        : updateConnection(action.config);
    }
    if (!connections.has(action.id) && machines.owns(action.id)) return dispatchMachine(action);
    switch (action.action) {
      case "remove-connection":
        return removeConnection(action.id);
      case "cancel":
        return cancelJob(action.id);
      default:
        return runJob(action.action, action.id);
    }
  };

  const control = Effect.fn("DesktopSsm.control")(function* (action: DesktopSsmAction) {
    if (!(yield* enabled)) return DISABLED;
    problem = null;
    yield* dispatch(action);
    yield* notify;
    return yield* getState;
  });

  const refresh = Effect.gen(function* () {
    if (!(yield* enabled)) return DISABLED;
    yield* Effect.forEach([...runtimes.values()], probePorts, { discard: true });
    yield* machines.discover;
    yield* machines.probeAll;
    yield* notify;
    return yield* getState;
  });

  /**
   * Stops the tunnels whose session's AWS CLI sign-in has expired. Each is read when it is acted
   * on, so a session renewed in time keeps its tunnel, and each stop runs on its own, so a process
   * slow to die holds back no other.
   */
  const dropExpired = Effect.gen(function* () {
    const aws = yield* cloud.getState;
    const now = yield* Clock.currentTimeMillis;
    for (const runtime of runtimes.values()) {
      const { tunnel, started } = runtime;
      if (tunnel === null || started === null || runtime.stopCause !== null) continue;
      const end = endOf(aws, started.sessionId);
      if (end === null) continue;
      runtime.stopCause = "expiry";
      runtime.renewalRestarts = 0;
      recordFailure(runtime, {
        reason: "sso-expired",
        at: isoOf(now),
        exitCode: null,
        session: end,
      });
      yield* stopTunnelWithin(runtime, "expiry").pipe(Effect.forkIn(scope));
    }
  });

  /**
   * Starts again each tunnel that dropped on expiry once its session reads valid, a bounded number
   * of times; a stop or a cancel by the person, turning connections off or an edit clears the
   * mark, so that tunnel stays down.
   */
  const restartRenewed = Effect.gen(function* () {
    const aws = yield* cloud.getState;
    for (const [id, runtime] of runtimes) {
      const tried = runtime.renewalRestarts;
      if (tried === null || runtime.tunnel !== null || runtime.jobFiber !== null) continue;
      const config = connections.get(id);
      const session = aws.sessions.find((entry) => entry.id === config?.sessionId);
      if (config === undefined || session?.status !== "valid") continue;
      if (tried >= MAX_RENEWAL_RESTARTS) {
        runtime.renewalRestarts = null;
        continue;
      }
      runtime.renewalRestarts = tried + 1;
      yield* runJob("start", id, "app");
    }
  });

  const configure = Effect.gen(function* () {
    if (!(yield* enabled)) yield* stopAll;
  });

  const subscribe = Effect.fn("DesktopSsm.subscribe")(function* (
    listener: (state: DesktopSsmState) => Effect.Effect<void>,
  ) {
    const subscription = yield* PubSub.subscribe(changes).pipe(
      Effect.provideService(Scope.Scope, scope),
    );
    yield* Stream.fromSubscription(subscription).pipe(
      Stream.runForEach(() => getState.pipe(Effect.flatMap(listener))),
      Effect.forkIn(scope),
    );
  });

  const saved = yield* store.load.pipe(
    Effect.catch(() =>
      Effect.sync((): ReadonlyArray<DesktopSsmConnectionConfig> => {
        storeUnreadable = true;
        return [];
      }),
    ),
  );
  for (const config of saved) connections.set(config.id, config);
  yield* machines.discover;
  yield* cloud.subscribe((state) =>
    PubSub.publish(awsStates, state).pipe(
      Effect.andThen(dropExpired),
      Effect.andThen(restartRenewed),
      Effect.andThen(notify),
    ),
  );
  yield* Scope.addFinalizer(scope, stopAll);
  yield* Effect.forever(
    Effect.sleep(PROBE_EVERY).pipe(
      Effect.andThen(
        Effect.suspend(() =>
          hasLiveTunnel() ? dropExpired.pipe(Effect.andThen(refresh)) : machines.probeLive,
        ),
      ),
    ),
  ).pipe(Effect.forkIn(scope));

  function hasLiveTunnel(): boolean {
    return [...runtimes.values()].some((runtime) => runtime.tunnel !== null);
  }

  const heldOutputBytes = Effect.sync(() =>
    [...runtimes.values()].reduce((total, runtime) => total + runtime.outputBytes, 0),
  );
  return DesktopSsm.of({
    getState,
    refresh,
    control,
    grant,
    configure,
    subscribe,
    heldOutputBytes,
  });
});

export const layer = Layer.effect(DesktopSsm, make({ sshPath: "/usr/bin/ssh" }));
