import {
  DesktopSsmReason,
  type DesktopAwsState,
  type DesktopSsmConnectionConfig,
  type DesktopSsmJob,
  type DesktopSsmJobKind,
  type DesktopSsmMachineView,
  type DesktopSsmProblem,
  type DesktopSsmStep,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { cloudLookup, signedInSince } from "./SsmCloudLink.ts";
import type { Failure, Memo } from "./SsmConnectionState.ts";
import { deriveMachine } from "./SsmMachineConnection.ts";
import {
  buildMachines,
  type DroppedReason,
  type MachineSource,
  type MachineSpec,
} from "./SsmMachineList.ts";
import { machineEnvironment, runMachineCommand } from "./SsmMachineRun.ts";
import {
  readMachinesFile,
  type MachineEntry,
  type MachinesFileReading,
} from "./SsmMachinesFile.ts";
import { SsmPortProbe, type SsmPortOutcome } from "./SsmPortProbe.ts";
import { detectSsmHosts } from "./SsmSshDetect.ts";
import { readSshConfigTree } from "./SsmSshConfigTree.ts";

export interface MachinesDeps {
  readonly scope: Scope.Scope;
  readonly home: string;
  readonly sshPath: string;
  readonly aws: Effect.Effect<DesktopAwsState>;
  /** The profiles the machines name, so the session probe checks those. */
  readonly preferProbeProfiles: (profiles: ReadonlyArray<string>) => Effect.Effect<void>;
  /** The one way a machine's session is signed in: today the app's own sign-in. */
  readonly login: (sessionId: string) => Effect.Effect<"valid" | "failed" | "timed-out">;
  readonly cancelLogin: (sessionId: string) => Effect.Effect<void>;
  readonly saved: () => Iterable<DesktopSsmConnectionConfig>;
  readonly notify: Effect.Effect<void>;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly portProbe: SsmPortProbe["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}

interface MachineRuntime {
  job: DesktopSsmJob | null;
  jobFiber: Fiber.Fiber<unknown, unknown> | null;
  stoppedAt: string | null;
  failure: Failure | null;
  memo: Memo | null;
  assumedUp: boolean;
  /** The machine's own port: its state and reason come from this alone. */
  probe: SsmPortOutcome | null;
  /** The other ports its ssh host forwards. */
  forwardProbes: ReadonlyMap<number, SsmPortOutcome>;
}

type JobEnd = "succeeded" | "failed" | "timed-out";

/** A closed list, so what a trace records is never a run's own output. */
const MachineJobReason = Schema.Union([
  DesktopSsmReason,
  Schema.Literals(["timed-out", "spawn-failed", "unavailable", "not-ready", "sign-in-failed"]),
]);

class MachineJobFailure extends Schema.TaggedError<MachineJobFailure>()("MachineJobFailure", {
  state: Schema.Literals(["failed", "timed-out"]),
  exitCode: Schema.NullOr(Schema.Number),
  reason: MachineJobReason,
}) {
  override get message(): string {
    const code = this.exitCode === null ? "" : ` (exit code ${this.exitCode})`;
    return `Machine job ${this.state}: ${this.reason}${code}`;
  }
}

const LOGIN_STEP_SECONDS = 300;
const STOP_TIMEOUT_SECONDS = 30;
const READ_TIMEOUT_SECONDS = 60;
const PROBE_EVERY = "500 millis";
const PROBE_CONCURRENCY = 8;

const isoOf = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const freshRuntime = (): MachineRuntime => ({
  job: null,
  jobFiber: null,
  stoppedAt: null,
  failure: null,
  memo: null,
  assumedUp: false,
  probe: null,
  forwardProbes: new Map(),
});

const stepsOf = (
  kind: DesktopSsmJobKind,
  spec: MachineSpec,
): readonly [DesktopSsmStep, ...DesktopSsmStep[]] => {
  if (kind === "start") return ["start", "read"];
  if (kind === "stop") return ["stop"];
  if (kind === "login-and-start") return ["login", "start", "read"];
  return spec.stop === null ? ["start", "read"] : ["stop", "start", "read"];
};

const stepTimeout = (step: DesktopSsmStep, spec: MachineSpec): number => {
  if (step === "login") return LOGIN_STEP_SECONDS;
  if (step === "read") return READ_TIMEOUT_SECONDS;
  if (step === "stop") return spec.stop?.timeoutSeconds ?? STOP_TIMEOUT_SECONDS;
  return spec.start.timeoutSeconds;
};

/** The app session a machine's profile names: by session id, or by one of the session's profile names. */
export const sessionFor = (aws: DesktopAwsState, profile: string | null): string | null => {
  if (profile === null) return null;
  const entry =
    aws.sessions.find((candidate) => candidate.id === profile) ??
    aws.sessions.find((candidate) => candidate.profiles.some((known) => known.name === profile));
  return entry?.id ?? null;
};

interface ListingProblem {
  readonly reason: string;
  /** File indices of the entries skipped for a label; their text is never kept. */
  readonly skippedIndices: ReadonlyArray<number>;
  /** The first reason a machine was dropped, carried beside skipped labels so neither hides the other. */
  readonly droppedReason: DroppedReason | null;
}

/**
 * What to warn about, in precedence: an invalid file, then entries skipped for a label, then machines
 * dropped. A drop that happens alongside skipped labels rides in the same warning.
 */
const listingProblem = (
  reading: MachinesFileReading,
  dropped: ReadonlyArray<DroppedReason>,
): ListingProblem | null => {
  if (reading.status === "invalid") {
    return { reason: `machines-file:${reading.reason}`, skippedIndices: [], droppedReason: null };
  }
  if (reading.status === "ok" && reading.skipped.length > 0) {
    return {
      reason: "machines-skipped:label",
      skippedIndices: reading.skipped,
      droppedReason: dropped[0] ?? null,
    };
  }
  return dropped[0] === undefined
    ? null
    : { reason: `machines-dropped:${dropped[0]}`, skippedIndices: [], droppedReason: null };
};

export const knownNames = (aws: DesktopAwsState): ReadonlySet<string> =>
  new Set(
    aws.sessions.flatMap((entry) => [entry.id, ...entry.profiles.map((profile) => profile.name)]),
  );

/**
 * The machines of `~/.ahrena-console/machines.json` and the SSM hosts of `~/.ssh/config`, and the
 * jobs that start and stop them. Only a file's own argv or a detected host's fixed ssh argv runs,
 * read again before each run. A source that cannot be read stays listed from its last good reading
 * and refuses every run; a missing one drops its machines.
 */
export interface Machines {
  readonly discover: Effect.Effect<void>;
  readonly probeAll: Effect.Effect<void>;
  readonly probeLive: Effect.Effect<void>;
  readonly views: (aws: DesktopAwsState, now: number) => ReadonlyArray<DesktopSsmMachineView>;
  readonly owns: (id: string) => boolean;
  readonly run: (
    kind: DesktopSsmJobKind,
    id: string,
    aws: DesktopAwsState,
  ) => Effect.Effect<DesktopSsmProblem | null>;
  readonly cancel: (id: string) => Effect.Effect<DesktopSsmProblem | null>;
}

export const makeMachines = (deps: MachinesDeps): Machines => {
  let specs: ReadonlyArray<MachineSpec> = [];
  let lastEntries: ReadonlyArray<MachineEntry> = [];
  let lastSshText: string | null = null;
  let unreadable: ReadonlySet<MachineSource> = new Set();
  const runtimes = new Map<string, MachineRuntime>();
  let lastIssue: string | null = null;

  const runtimeOf = (id: string): MachineRuntime => {
    const known = runtimes.get(id);
    if (known !== undefined) return known;
    const created = freshRuntime();
    runtimes.set(id, created);
    return created;
  };

  const readInputs = Effect.gen(function* () {
    const reading: MachinesFileReading = yield* readMachinesFile(deps.home).pipe(
      Effect.provideService(FileSystem.FileSystem, deps.fileSystem),
      Effect.provideService(Path.Path, deps.path),
    );
    const tree = yield* readSshConfigTree(deps.home).pipe(
      Effect.provideService(FileSystem.FileSystem, deps.fileSystem),
      Effect.provideService(Path.Path, deps.path),
    );
    return { reading, tree };
  });

  const discover = Effect.fn("SsmMachines.discover")(function* () {
    const { reading, tree } = yield* readInputs;
    const aws = yield* deps.aws;
    const saved = [...deps.saved()];
    if (reading.status === "ok") lastEntries = reading.machines;
    else if (reading.status === "missing") lastEntries = [];
    if (tree.status === "ok") lastSshText = tree.text;
    else if (tree.status === "missing") lastSshText = null;
    unreadable = new Set([
      ...(reading.status === "invalid" ? (["machines-json"] as const) : []),
      ...(tree.status === "unreadable" ? (["ssh-config"] as const) : []),
    ]);
    const built = buildMachines({
      entries: lastEntries,
      detected: lastSshText === null ? [] : detectSsmHosts(lastSshText, knownNames(aws)),
      sshPath: deps.sshPath,
      savedTargets: new Set(
        saved.flatMap((config) => ("targetId" in config ? [config.targetId] : [])),
      ),
      takenIds: new Set(saved.map((config) => config.id)),
      sshConfig: lastSshText,
    });
    yield* deps.preferProbeProfiles(
      built.machines.flatMap((machine) => (machine.profile === null ? [] : [machine.profile])),
    );
    const problem = listingProblem(reading, built.dropped);
    const issue =
      problem === null
        ? null
        : [problem.reason, ...problem.skippedIndices, problem.droppedReason ?? ""].join(":");
    if (issue !== lastIssue) {
      lastIssue = issue;
      if (problem !== null) {
        yield* Effect.logWarning("ssm machines listed with a problem", {
          operation: "ssm.machines.discover",
          reason: problem.reason,
          skippedCount: problem.skippedIndices.length,
          skippedIndices: problem.skippedIndices,
          droppedReason: problem.droppedReason,
        });
      }
    }
    specs = built.machines;
    return specs;
  });

  /** The machine as listed now, and whether its source reads: an unreadable source runs nothing. */
  const lookup = Effect.fn("SsmMachines.lookup")(function* (id: string) {
    const spec = (yield* discover()).find((candidate) => candidate.id === id);
    return { spec, runnable: spec !== undefined && !unreadable.has(spec.source) };
  });

  const freshSpec = Effect.fn("SsmMachines.freshSpec")(function* (id: string) {
    const { spec, runnable } = yield* lookup(id);
    return runnable ? spec : undefined;
  });

  const views = (aws: DesktopAwsState, now: number): ReadonlyArray<DesktopSsmMachineView> =>
    specs.map((spec) => {
      const runtime = runtimeOf(spec.id);
      const sessionId = sessionFor(aws, spec.profile);
      const cloud = sessionId === null ? null : cloudLookup(aws, sessionId, now);
      // Dropped, not only hidden: a later check that cannot run must not bring the evidence back.
      if (signedInSince(runtime.failure, cloud)) runtime.failure = null;
      const { view, memo } = deriveMachine({
        machine: {
          id: spec.id,
          label: spec.label,
          source: spec.source,
          port: spec.port,
          remotePort: spec.remotePort,
          forwards: spec.forwards,
          hasStop: spec.stop !== null,
          sourceUnreadable: unreadable.has(spec.source),
        },
        job: runtime.job,
        jobAlive: runtime.jobFiber !== null,
        stoppedAt: runtime.stoppedAt,
        failure: runtime.failure,
        probe: runtime.probe,
        forwardProbes: runtime.forwardProbes,
        assumedUp: runtime.assumedUp,
        cloud,
        now,
        memo: runtime.memo,
      });
      runtime.memo = memo;
      return view;
    });

  /** An ssh that holds the port is the tunnel: ask whether its far side answers. */
  const probeOne = Effect.fn("SsmMachines.probeOne")(function* (port: number) {
    const outside = yield* deps.portProbe.probe(port, false);
    if (outside.probe === "busy" && outside.holder === "ssh") {
      return yield* deps.portProbe.probe(port, true);
    }
    return outside;
  });

  const same = (before: SsmPortOutcome | null | undefined, after: SsmPortOutcome) =>
    before?.probe === after.probe && before.holder === after.holder;

  /** Probes the other forwarded ports; true when any reading changed. */
  const probeForwards = Effect.fn("SsmMachines.probeForwards")(function* (
    spec: MachineSpec,
    runtime: MachineRuntime,
  ) {
    const ports = spec.forwards
      .map((forward) => forward.localPort)
      .filter((port) => port !== spec.port);
    const found = yield* Effect.forEach(
      ports,
      (port) => Effect.map(probeOne(port), (outcome) => [port, outcome] as const),
      { concurrency: PROBE_CONCURRENCY },
    );
    const changed = found.some(
      ([port, outcome]) => !same(runtime.forwardProbes.get(port), outcome),
    );
    runtime.forwardProbes = new Map(found);
    return changed;
  });

  /** Something listens on one of the machine's ports, so the next tick reads them again. */
  const isLive = (runtime: MachineRuntime): boolean =>
    [runtime.probe, ...runtime.forwardProbes.values()].some(
      (outcome) => outcome !== null && outcome.probe !== "outside",
    );

  const probe = Effect.fn("SsmMachines.probe")(function* (only: "all" | "live") {
    let changed = false;
    for (const spec of specs) {
      const runtime = runtimeOf(spec.id);
      if (runtime.jobFiber !== null || (only === "live" && !isLive(runtime))) continue;
      if (spec.port !== null) {
        const outcome = yield* probeOne(spec.port);
        if (!same(runtime.probe, outcome)) changed = true;
        runtime.probe = outcome;
      }
      if (yield* probeForwards(spec, runtime)) changed = true;
    }
    if (changed) yield* deps.notify;
  });

  const record = (runtime: MachineRuntime, failure: Failure) => {
    runtime.failure = failure;
    runtime.stoppedAt = null;
    runtime.assumedUp = false;
  };

  const at = Effect.map(Clock.currentTimeMillis, isoOf);

  const runCommand = Effect.fn("SsmMachines.runCommand")(function* (
    command: NonNullable<MachineSpec["stop"]>,
    spec: MachineSpec,
  ) {
    const aws = yield* deps.aws;
    return yield* runMachineCommand({
      known: {
        hosts: spec.hostNames,
        profiles: [
          ...knownNames(aws),
          ...aws.outOfScope,
          ...(spec.profile === null ? [] : [spec.profile]),
        ],
      },
      argv: command.argv,
      cwd: deps.home,
      env: machineEnvironment(process.env),
      timeout: `${stepTimeout(command === spec.stop ? "stop" : "start", spec)} seconds`,
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, deps.spawner));
  });

  const commandStep = Effect.fn("SsmMachines.commandStep")(function* (
    step: "start" | "stop",
    id: string,
    runtime: MachineRuntime,
  ) {
    const spec = yield* freshSpec(id);
    const command = step === "start" ? spec?.start : spec?.stop;
    if (spec === undefined || command === undefined || command === null) {
      record(runtime, { reason: "exit-code", at: yield* at, exitCode: null, session: null });
      return yield* new MachineJobFailure({
        state: "failed",
        exitCode: null,
        reason: "unavailable",
      });
    }
    const outcome = yield* runCommand(command, spec);
    if (outcome.status === "exited" && outcome.exitCode === 0) return spec;
    const when = yield* at;
    if (outcome.status === "exited") {
      record(runtime, {
        reason: outcome.reason ?? "exit-code",
        at: when,
        exitCode: outcome.exitCode,
        session: null,
        ...(outcome.outputTail === undefined ? {} : { outputTail: outcome.outputTail }),
      });
    } else if (step === "start" || outcome.status === "spawn-failed") {
      record(runtime, { reason: "exit-code", at: when, exitCode: null, session: null });
    }
    return yield* new MachineJobFailure({
      state: outcome.status === "timed-out" ? "timed-out" : "failed",
      exitCode: outcome.status === "exited" ? outcome.exitCode : null,
      reason: outcome.status === "exited" ? (outcome.reason ?? "exit-code") : outcome.status,
    });
  });

  const readStep = Effect.fn("SsmMachines.readStep")(function* (
    spec: MachineSpec,
    runtime: MachineRuntime,
  ) {
    const settle = Effect.gen(function* () {
      if (spec.port === null) return true;
      while (true) {
        runtime.probe = yield* probeOne(spec.port);
        if (runtime.probe.probe === "responding") return true;
        yield* Effect.sleep(PROBE_EVERY);
      }
    });
    const ready = yield* settle.pipe(
      Effect.timeoutOrElse({
        duration: `${READ_TIMEOUT_SECONDS} seconds`,
        orElse: () => Effect.succeed(false),
      }),
    );
    if (!ready) {
      record(runtime, { reason: "exit-code", at: yield* at, exitCode: null, session: null });
      return yield* new MachineJobFailure({ state: "failed", exitCode: null, reason: "not-ready" });
    }
    yield* probeForwards(spec, runtime);
    runtime.stoppedAt = null;
    runtime.failure = null;
    runtime.assumedUp = spec.port === null;
  });

  const loginStep = Effect.fn("SsmMachines.loginStep")(function* (id: string) {
    const spec = yield* freshSpec(id);
    const sessionId = sessionFor(yield* deps.aws, spec?.profile ?? null);
    if (sessionId === null) return;
    const outcome = yield* deps.login(sessionId);
    if (outcome !== "valid")
      return yield* new MachineJobFailure({
        state: outcome === "timed-out" ? "timed-out" : "failed",
        exitCode: null,
        reason: outcome === "timed-out" ? "timed-out" : "sign-in-failed",
      });
  });

  const enterStep = Effect.fn("SsmMachines.enterStep")(function* (
    runtime: MachineRuntime,
    step: DesktopSsmStep,
    spec: MachineSpec,
  ) {
    if (runtime.job !== null) {
      runtime.job = {
        ...runtime.job,
        step,
        stepStartedAt: yield* at,
        stepTimeoutSeconds: stepTimeout(step, spec),
      };
    }
    yield* deps.notify;
  });

  const finishJob = (runtime: MachineRuntime) =>
    Effect.fnUntraced(function* (exit: Exit.Exit<JobEnd>) {
      const state = Exit.isSuccess(exit) ? exit.value : "canceled";
      if (runtime.job !== null) runtime.job = { ...runtime.job, state, endedAt: yield* at };
      runtime.jobFiber = null;
      yield* deps.notify;
    });

  const jobBody = Effect.fn("SsmMachines.jobBody")(function* (
    kind: DesktopSsmJobKind,
    spec: MachineSpec,
    runtime: MachineRuntime,
  ) {
    return yield* Effect.gen(function* () {
      let current = spec;
      for (const step of stepsOf(kind, spec)) {
        yield* enterStep(runtime, step, current);
        if (step === "login") yield* loginStep(spec.id);
        else if (step === "read") yield* readStep(current, runtime);
        else if (step === "stop") {
          current = yield* commandStep("stop", spec.id, runtime);
          runtime.stoppedAt = yield* at;
          runtime.failure = null;
          runtime.assumedUp = false;
          runtime.probe = null;
          runtime.forwardProbes = new Map();
        } else current = yield* commandStep("start", spec.id, runtime);
      }
      return "succeeded" as const;
    }).pipe(
      Effect.catchTags({ MachineJobFailure: (failure) => Effect.succeed(failure.state) }),
      Effect.onExit(finishJob(runtime)),
    );
  });

  const run = Effect.fn("SsmMachines.run")(function* (
    kind: DesktopSsmJobKind,
    id: string,
    aws: DesktopAwsState,
  ): Effect.fn.Return<DesktopSsmProblem | null> {
    const { spec, runnable } = yield* lookup(id);
    if (spec === undefined) return "unknown-connection";
    if (!runnable) return "not-allowed";
    const runtime = runtimeOf(id);
    if (runtime.jobFiber !== null) return "busy";
    const now = yield* Clock.currentTimeMillis;
    const view = views(aws, now).find((candidate) => candidate.id === id);
    const allowed =
      view !== undefined &&
      (kind === "start"
        ? view.actions.start
        : kind === "stop"
          ? view.actions.stop
          : kind === "reconnect"
            ? view.actions.reconnect
            : view.actions.loginAndStart);
    if (!allowed) return "not-allowed";
    const steps = stepsOf(kind, spec);
    const startedAt = isoOf(now);
    runtime.job = {
      kind,
      steps,
      step: steps[0],
      state: "running",
      startedAt,
      endedAt: null,
      stepStartedAt: startedAt,
      stepTimeoutSeconds: stepTimeout(steps[0], spec),
    };
    runtime.jobFiber = yield* jobBody(kind, spec, runtime).pipe(Effect.forkIn(deps.scope));
    yield* Effect.yieldNow;
    return null;
  });

  const cancel = Effect.fn("SsmMachines.cancel")(function* (
    id: string,
  ): Effect.fn.Return<DesktopSsmProblem | null> {
    const runtime = runtimeOf(id);
    const fiber = runtime.jobFiber;
    if (fiber === null) return "not-allowed";
    if (runtime.job?.step === "login") {
      const sessionId = sessionFor(
        yield* deps.aws,
        specs.find((spec) => spec.id === id)?.profile ?? null,
      );
      if (sessionId !== null) yield* deps.cancelLogin(sessionId);
    }
    yield* Fiber.interrupt(fiber);
    return null;
  });

  return {
    discover: discover().pipe(Effect.asVoid),
    probeAll: probe("all"),
    probeLive: probe("live"),
    views,
    owns: (id: string) => specs.some((spec) => spec.id === id),
    run,
    cancel,
  };
};
