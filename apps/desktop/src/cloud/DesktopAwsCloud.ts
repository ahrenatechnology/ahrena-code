import type {
  DesktopAwsAction,
  DesktopAwsFlow,
  DesktopAwsProblem,
  DesktopAwsSessionEntry,
  DesktopAwsState,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import {
  AwsCli,
  DEVICE_CODE_LIFETIME,
  sessionStateOf,
  type AwsCliInfo,
  type AwsDeviceCode,
  type AwsProbeResult,
} from "./AwsCli.ts";
import {
  awsConfigPath,
  parseAwsConfig,
  type AwsConfig,
  type AwsConfigProfile,
  type AwsConfigSession,
} from "./AwsConfig.ts";
import { readSsoCache, type SsoCacheReading } from "./AwsSsoCache.ts";

/** A session is probed at most this often; a sign-in or the import action probes at once. */
const PROBE_EVERY_MS = 5 * 60_000;
const PROBE_CONCURRENCY = 4;
const WATCH_SETTLE = "300 millis";
const DEVICE_CODE_MS = Duration.toMillis(DEVICE_CODE_LIFETIME);
const MAX_CONFIG_CHARS = 1_000_000;
/** The encrypted store the SDK sign-in kept before sessions came from the CLI. */
const LEGACY_STORE = "aws-sso.bin";

export interface AwsUsableProfile {
  readonly name: string;
  /** The profile's own `region`, or `null` when it names none; never the session's `sso_region`. */
  readonly region: string | null;
}

export class DesktopAwsCloud extends Context.Service<
  DesktopAwsCloud,
  {
    readonly getState: Effect.Effect<DesktopAwsState>;
    readonly refresh: Effect.Effect<DesktopAwsState>;
    readonly control: (action: DesktopAwsAction) => Effect.Effect<DesktopAwsState>;
    readonly configure: Effect.Effect<void>;
    readonly subscribe: (
      listener: (state: DesktopAwsState) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
    /** The profile the app signs a session's AWS calls with: the first one the config lists for it. */
    readonly profileOf: (sessionId: string) => Effect.Effect<AwsUsableProfile | null>;
    /**
     * The profiles this Mac's machines name, most preferred first: a session is checked with the
     * first of them it holds, else with its first profile.
     */
    readonly preferProbeProfiles: (profiles: ReadonlyArray<string>) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/cloud/DesktopAwsCloud") {}

const DISABLED: DesktopAwsState = {
  status: "disabled",
  sessions: [],
  outOfScope: [],
  flow: null,
  problem: null,
};

interface Probed {
  readonly profile: string;
  readonly result: AwsProbeResult;
  readonly atMs: number;
}

interface ActiveFlow {
  readonly sessionId: string;
  readonly step: DesktopAwsFlow["step"];
  readonly deviceCode: {
    readonly userCode: string;
    readonly verificationUri: string;
    readonly expiresAt: string;
  } | null;
  readonly cancel: Deferred.Deferred<void>;
}

const EMPTY_CONFIG: AwsConfig = { sessions: [], outOfScope: [] };
const NO_CACHE: SsoCacheReading = { exists: false, expiresAt: null, refreshable: false };

const probeProfileOf = (
  session: AwsConfigSession,
  preferred: ReadonlyArray<string>,
): AwsConfigProfile | undefined => {
  for (const name of preferred) {
    const found = session.profiles.find((profile) => profile.name === name);
    if (found !== undefined) return found;
  }
  return session.profiles[0];
};

/** Whether a cached token's end is known and behind `nowMs`. */
const hasPassed = (expiresAt: string | null, nowMs: number): boolean =>
  expiresAt !== null && Date.parse(expiresAt) <= nowMs;

const entryOf = (
  session: AwsConfigSession,
  probe: Probed | undefined,
  cache: SsoCacheReading,
  flow: ActiveFlow | null,
  problem: DesktopAwsProblem | undefined,
  nowMs: number,
): DesktopAwsSessionEntry => {
  const ended = hasPassed(cache.expiresAt, nowMs);
  const state = sessionStateOf(probe?.result ?? null, cache.exists, ended);
  const status =
    flow?.sessionId === session.name
      ? "signing-in"
      : state === "valid"
        ? "valid"
        : state === "expired"
          ? "expired"
          : "signed-out";
  const checked = session.profiles.find((profile) => profile.name === probe?.profile);
  const unchecked =
    probe?.result === "unknown" && (status === "signed-out" || status === "expired");
  // Kept after a failed check; never a coming time beside `expired`, nor a passed one beside a
  // `valid` the CLI cannot refresh. A refreshable token's end passes while role credentials last.
  const contradicts =
    (status === "valid" && ended && !cache.refreshable) || (status === "expired" && !ended);
  return {
    id: session.name,
    setup: { startUrl: session.startUrl, region: session.region },
    status,
    expiresAt: state === "never" || contradicts ? null : cache.expiresAt,
    refreshable: cache.refreshable,
    profiles: session.profiles.map((p) => ({
      name: p.name,
      accountId: p.accountId,
      roleName: p.roleName,
    })),
    activeProfile:
      state === "valid" && checked !== undefined
        ? { accountId: checked.accountId, roleName: checked.roleName }
        : null,
    problem: problem ?? (unchecked ? "unreachable" : null),
    ...(status === "valid" && probe !== undefined
      ? { verifiedAt: DateTime.formatIso(DateTime.makeUnsafe(probe.atMs)) }
      : {}),
  };
};

/** Names each defect by its tag or class, never its message: that can echo what the code was reading. */
const defectKinds = (cause: Cause.Cause<unknown>): ReadonlyArray<string> =>
  cause.reasons.filter(Cause.isDieReason).map(({ defect }) => {
    if (typeof defect !== "object" || defect === null) return typeof defect;
    if ("_tag" in defect && typeof defect._tag === "string") return defect._tag;
    return defect instanceof Error ? defect.name : "object";
  });

const makeWith = Effect.fn("DesktopAwsCloud.make")(function* (
  readEnv: () => Readonly<Record<string, string | undefined>>,
) {
  const settings = yield* DesktopClientSettings.DesktopClientSettings;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const shell = yield* ElectronShell.ElectronShell;
  const cli = yield* AwsCli;
  const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scope = yield* Scope.Scope;
  const changes = yield* PubSub.sliding<void>(1);
  const notify = PubSub.publish(changes, undefined).pipe(Effect.asVoid);

  yield* fileSystem.remove(path.join(environment.stateDir, LEGACY_STORE), { force: true }).pipe(
    Effect.catchTags({
      PlatformError: (error) =>
        Effect.logWarning("The legacy AWS sign-in store could not be removed.", {
          code: error.reason._tag,
        }),
    }),
  );

  let config: AwsConfig = EMPTY_CONFIG;
  let cliInfo: AwsCliInfo | null = null;
  let loaded = false;
  let flow: ActiveFlow | null = null;
  let preferred: ReadonlyArray<string> = [];
  const probes = new Map<string, Probed>();
  const caches = new Map<string, SsoCacheReading>();
  const problems = new Map<string, DesktopAwsProblem>();

  const configPath = () => awsConfigPath(readEnv(), environment.homeDirectory);
  const enabled = settings.get.pipe(
    Effect.map((value) => Option.isSome(value) && value.value.cloudConnectionsEnabled),
    Effect.orElseSucceed(() => false),
  );

  const readConfig = Effect.suspend(() => fileSystem.readFileString(configPath())).pipe(
    Effect.map((text) => parseAwsConfig(text.slice(0, MAX_CONFIG_CHARS))),
    Effect.orElseSucceed(() => EMPTY_CONFIG),
  );
  const readCache = (session: AwsConfigSession) =>
    readSsoCache(environment.homeDirectory, {
      kind: session.kind,
      name: session.name,
      startUrl: session.startUrl,
    }).pipe(
      Effect.provideContext(files),
      Effect.orElseSucceed(() => NO_CACHE),
    );

  const hasEndedSince = (known: Probed | undefined, cache: SsoCacheReading, nowMs: number) => {
    if (known === undefined || cache.expiresAt === null) return false;
    const endMs = DateTime.toEpochMillis(DateTime.makeUnsafe(cache.expiresAt));
    return endMs <= nowMs && known.atMs < endMs;
  };

  const probeSession = Effect.fn("DesktopAwsCloud.probeSession")(function* (
    session: AwsConfigSession,
    force: boolean,
  ) {
    const cache = yield* readCache(session);
    caches.set(session.name, cache);
    const profile = probeProfileOf(session, preferred);
    const nowMs = yield* Clock.currentTimeMillis;
    const known = probes.get(session.name);
    // The probe stays the authority (the CLI may renew a token), but a token whose end has passed since
    // the last probe is looked at again at once, so a session that ended is not shown as valid.
    const endedSince = hasEndedSince(probes.get(session.name), cache, nowMs);
    const fresh =
      known !== undefined && known.profile === profile?.name && nowMs - known.atMs < PROBE_EVERY_MS;
    if (profile === undefined || (!force && !endedSince && fresh)) return;
    const probe = yield* cli.probe(profile.name);
    // The CLI may have renewed the token while answering.
    caches.set(session.name, yield* readCache(session));
    const stored = probes.get(session.name);
    const superseded = probeProfileOf(session, preferred)?.name !== profile.name;
    if (!superseded && (stored === undefined || stored.atMs <= nowMs))
      probes.set(session.name, { profile: profile.name, result: probe.result, atMs: nowMs });
  });

  /** Reads the config, detects the CLI, and probes what is due. */
  const reload = Effect.fn("DesktopAwsCloud.reload")(function* (force: boolean) {
    loaded = true;
    if (cliInfo === null || cliInfo.state !== "ready") cliInfo = yield* cli.detect;
    if (cliInfo.state !== "ready") {
      config = EMPTY_CONFIG;
      return yield* notify;
    }
    config = yield* readConfig;
    const names = new Set(config.sessions.map((s) => s.name));
    for (const known of probes.keys()) if (!names.has(known)) probes.delete(known);
    yield* Effect.forEach(config.sessions, (session) => probeSession(session, force), {
      concurrency: PROBE_CONCURRENCY,
      discard: true,
    });
    yield* notify;
  });

  const snapshot = Effect.gen(function* () {
    if (!(yield* enabled)) return DISABLED;
    if (cliInfo !== null && cliInfo.state !== "ready") {
      const problem = cliInfo.state === "missing" ? "cli-missing" : "cli-unsupported";
      return { ...DISABLED, problem } satisfies DesktopAwsState;
    }
    const nowMs = yield* Clock.currentTimeMillis;
    return {
      status: flow === null ? "idle" : "signing-in",
      sessions: config.sessions.map((session) =>
        entryOf(
          session,
          probes.get(session.name),
          caches.get(session.name) ?? NO_CACHE,
          flow,
          problems.get(session.name),
          nowMs,
        ),
      ),
      outOfScope: config.outOfScope,
      flow:
        flow === null
          ? null
          : { sessionId: flow.sessionId, step: flow.step, deviceCode: flow.deviceCode },
      problem: null,
    } satisfies DesktopAwsState;
  });
  const refuse = (problem: DesktopAwsProblem) =>
    snapshot.pipe(Effect.map((state) => ({ ...state, problem })));

  const ensureLoaded = Effect.suspend(() => (loaded ? Effect.void : reload(false)));
  const refresh = Effect.gen(function* () {
    if (!(yield* enabled)) return DISABLED;
    yield* reload(false);
    return yield* snapshot;
  });

  const publishCode = Effect.fn("DesktopAwsCloud.publishCode")(function* (
    sessionId: string,
    code: AwsDeviceCode,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    if (flow?.sessionId !== sessionId) return;
    flow = {
      ...flow,
      step: "device-code",
      deviceCode: {
        userCode: code.userCode,
        verificationUri: code.verificationUri,
        expiresAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs + DEVICE_CODE_MS)),
      },
    };
    yield* notify;
    yield* shell.openExternal(code.verificationUri).pipe(Effect.ignore);
  });

  const outcomeProblem = (
    outcome: "succeeded" | "failed" | "timed-out" | "cancelled",
  ): DesktopAwsProblem | null =>
    outcome === "succeeded"
      ? null
      : outcome === "failed"
        ? "failed"
        : outcome === "timed-out"
          ? "expired"
          : "cancelled";

  const runSignIn = Effect.fn("DesktopAwsCloud.runSignIn")(function* (
    session: AwsConfigSession,
    owner: Deferred.Deferred<void>,
  ) {
    const info = cliInfo;
    const outcome = yield* Effect.raceFirst(
      cli.login({
        target: { kind: session.kind, name: session.name },
        deviceCode: info?.deviceCode === true,
        onDeviceCode: (code) => publishCode(session.name, code),
      }),
      Deferred.await(owner).pipe(Effect.as("cancelled" as const)),
    );
    let problem = outcomeProblem(outcome);
    if (outcome === "succeeded") {
      yield* probeSession(session, true);
      if (sessionStateOf(probes.get(session.name)?.result ?? null, true) !== "valid")
        problem = "failed";
    }
    if (flow?.cancel !== owner) return;
    flow = null;
    if (problem === null) problems.delete(session.name);
    else problems.set(session.name, problem);
    yield* notify;
  });

  const signIn = Effect.fn("DesktopAwsCloud.signIn")(function* (sessionId: string) {
    const session = config.sessions.find((s) => s.name === sessionId);
    if (session === undefined) return yield* refuse("unknown-session");
    if (flow !== null) return yield* refuse("busy");
    const cancel = yield* Deferred.make<void>();
    flow = { sessionId, step: "working", deviceCode: null, cancel };
    problems.delete(sessionId);
    yield* notify;
    yield* Effect.forkIn(
      runSignIn(session, cancel).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("AWS sign-in stopped unexpectedly.", {
            sessionId,
            operation: "sign-in",
            defects: defectKinds(cause),
          }).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (flow?.cancel === cancel) flow = null;
                problems.set(sessionId, "failed");
              }),
            ),
            Effect.andThen(notify),
          ),
        ),
      ),
      scope,
    );
    return yield* snapshot;
  });

  const cancelFlow = Effect.fn("DesktopAwsCloud.cancel")(function* (sessionId: string) {
    if (flow?.sessionId === sessionId) yield* Deferred.succeed(flow.cancel, undefined);
    return yield* snapshot;
  });

  const control = Effect.fn("DesktopAwsCloud.control")(function* (action: DesktopAwsAction) {
    if (action.action === "cancel") return yield* cancelFlow(action.sessionId);
    if (!(yield* enabled)) return DISABLED;
    if (action.action === "import") {
      yield* reload(true);
      return yield* snapshot;
    }
    yield* ensureLoaded;
    return yield* signIn(action.sessionId);
  });

  const configure = Effect.gen(function* () {
    if (!(yield* enabled) && flow !== null) yield* Deferred.succeed(flow.cancel, undefined);
  });

  const subscribe = Effect.fn("DesktopAwsCloud.subscribe")(function* (
    listener: (state: DesktopAwsState) => Effect.Effect<void>,
  ) {
    const subscription = yield* PubSub.subscribe(changes).pipe(
      Effect.provideService(Scope.Scope, scope),
    );
    yield* Stream.fromSubscription(subscription).pipe(
      Stream.runForEach(() => snapshot.pipe(Effect.flatMap(listener))),
      Effect.forkIn(scope),
    );
  });

  const profileOf = Effect.fn("DesktopAwsCloud.profileOf")(function* (sessionId: string) {
    if (!(yield* enabled)) return null;
    yield* ensureLoaded;
    const first = config.sessions.find((s) => s.name === sessionId)?.profiles[0];
    return first === undefined ? null : { name: first.name, region: first.region };
  });

  const reloadIfOn = enabled.pipe(
    Effect.flatMap((on) => (on && loaded ? reload(false) : Effect.void)),
  );
  const preferProbeProfiles = Effect.fn("DesktopAwsCloud.preferProbeProfiles")(function* (
    profiles: ReadonlyArray<string>,
  ) {
    const same =
      profiles.length === preferred.length &&
      profiles.every((name, index) => name === preferred[index]);
    if (same) return;
    preferred = [...profiles];
    yield* reloadIfOn;
  });
  // A missing config directory or a watch the platform refuses only means the file is not followed.
  const watchConfig = Effect.suspend(() =>
    fileSystem.watch(path.dirname(configPath())).pipe(
      Stream.filter((event) => path.basename(event.path) === path.basename(configPath())),
      Stream.debounce(WATCH_SETTLE),
      Stream.runForEach(() => reloadIfOn),
    ),
  ).pipe(Effect.ignore);
  const tick = Effect.sleep(PROBE_EVERY_MS).pipe(Effect.andThen(reloadIfOn), Effect.forever);
  yield* Effect.forkIn(watchConfig, scope);
  yield* Effect.forkIn(tick, scope);

  return DesktopAwsCloud.of({
    getState: Effect.gen(function* () {
      if (!(yield* enabled)) return DISABLED;
      yield* ensureLoaded;
      // A read from Settings never probes on its own; one whose cached token ended since its last probe does,
      // so an ended session is not shown as valid. With no end passed it costs one clock read.
      const nowMs = yield* Clock.currentTimeMillis;
      const ended = config.sessions.some((session) =>
        hasEndedSince(probes.get(session.name), caches.get(session.name) ?? NO_CACHE, nowMs),
      );
      if (ended) yield* reload(false);
      return yield* snapshot;
    }),
    refresh,
    control,
    configure,
    subscribe,
    profileOf,
    preferProbeProfiles,
  });
});

export const layerWithEnv = (
  readEnv: () => Readonly<Record<string, string | undefined>>,
): Layer.Layer<
  DesktopAwsCloud,
  never,
  | DesktopClientSettings.DesktopClientSettings
  | DesktopEnvironment.DesktopEnvironment
  | ElectronShell.ElectronShell
  | AwsCli
  | FileSystem.FileSystem
  | Path.Path
> => Layer.effect(DesktopAwsCloud, makeWith(readEnv));

export const layer = layerWithEnv(() => process.env);
