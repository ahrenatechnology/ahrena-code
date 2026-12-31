import type { OwnedMemoryPreferences, make as makePreferences } from "./OwnedMemoryPreferences.ts";
import { preferenceDecision } from "./ownedMemoryPolicy.ts";
import * as Equal from "effect/Equal";
import type { OwnedMemoryMode } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import * as Result from "effect/Result";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Deferred from "effect/Deferred";
import * as Option from "effect/Option";
import * as DateTime from "effect/DateTime";

import * as ServerActivation from "../serverActivation.ts";

export interface OwnedMemoryStatus {
  readonly mode?: OwnedMemoryMode;
  readonly enabled: boolean;
  readonly state: "disabled" | "starting" | "ready" | "restarting" | "unavailable";
  readonly restartCount: number;
  readonly reason:
    | "runtime_unavailable"
    | "start_failed"
    | "restart_limit"
    | "storage_unavailable"
    | null;
  readonly restartHistory?: ReadonlyArray<OwnedMemoryRestart>;
}

export interface OwnedMemoryRestart {
  readonly at: string;
  readonly cause: "process_exited" | "start_failed" | "restart_limit";
}

// One lifecycle event: the query carries event, agent, workspace, project, source_event and
// ingest_key; the body carries session_id, cwd and the event data.
export interface HookBatchItem {
  readonly url: string;
  readonly body: Readonly<Record<string, unknown>>;
}

export const hookOutcomes = [
  "stored",
  "replayed",
  "resumed",
  "ignored_end",
  "dropped_policy",
  "dropped_subagent",
  "dropped_unauthorized",
  "dropped_collision",
  "dropped_invalid",
] as const;
// An unacknowledged item was not processed and is retried unchanged with the same key.
export type HookOutcome = (typeof hookOutcomes)[number] | "unacknowledged";

export interface Instance {
  readonly instanceId: string;
  readonly callTool: (
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<
    unknown,
    "unavailable" | "page_not_found" | "precondition_failed" | "query_scope_not_found"
  >;
  // Outcomes follow the items' order. Over 256 items or 10 MiB is refused unsent.
  readonly sendHookBatch: (
    items: ReadonlyArray<HookBatchItem>,
  ) => Effect.Effect<ReadonlyArray<HookOutcome>, "unavailable" | "batch_refused">;
}

export type StartFailure = "runtime_unavailable" | "start_failed" | "identity_uncertain";

export interface RuntimeHandle {
  // Only authenticate after proving child ownership of the listener. No redirects.
  // Public health is insufficient: ready requires authenticated MCP access.
  readonly ready: Deferred.Deferred<Instance, StartFailure>;
  // Complete only when no child can still start or remain alive, including failed startup.
  readonly exited: Deferred.Deferred<void>;
  readonly requestStop: () => void;
}

export class Runtime extends Context.Service<
  Runtime,
  {
    readonly installed?: (directory: string) => Effect.Effect<boolean>;
    // Return immediately, before asynchronous acquisition. Stop must also be nonblocking.
    readonly start: (input: {
      readonly directory: string;
      readonly preferences?: OwnedMemoryPreferences;
      readonly host: "127.0.0.1";
      readonly token: Redacted.Redacted<string>;
      readonly inheritEnvironment: false;
    }) => RuntimeHandle;
  }
>()("ahrena-code/ahrena/OwnedMemory/Runtime") {}

type Preference = boolean | OwnedMemoryMode;

const modeOf = (value: Preference): OwnedMemoryMode =>
  typeof value === "boolean" ? (value ? "protected" : "disabled") : value;

export class Storage extends Context.Service<
  Storage,
  {
    readonly directory: string;
    readonly preferences?: Effect.Success<ReturnType<typeof makePreferences>>;
    readonly load: Effect.Effect<Preference, "storage_unavailable">;
    readonly save: (
      enabled: boolean,
      mode?: OwnedMemoryMode,
    ) => Effect.Effect<void, "storage_unavailable">;
  }
>()("ahrena-code/ahrena/OwnedMemory/Storage") {}

type PreferencesUnavailable = { readonly status: "unavailable"; readonly correlationId: string };
type ConfigurationResult =
  | PreferencesUnavailable
  | { readonly status: "denied" | "unsupported" | "rolled_back" | "applied" };
type Settings =
  | {
      readonly status: "available";
      readonly preferences: OwnedMemoryPreferences;
      readonly localModelInstalled: boolean;
      readonly supportsColdCompression: true;
      readonly canEnableObservationRetention: false;
    }
  | PreferencesUnavailable;

export class OwnedMemory extends Context.Service<
  OwnedMemory,
  {
    readonly getPreferences: Effect.Effect<Settings>;
    readonly configure: (next: OwnedMemoryPreferences) => Effect.Effect<ConfigurationResult>;
    readonly getInstance: Effect.Effect<Option.Option<Instance>>;
    readonly getStatus: Effect.Effect<OwnedMemoryStatus>;
    readonly setEnabled: (
      enabled: boolean,
      mode?: OwnedMemoryMode,
    ) => Effect.Effect<OwnedMemoryStatus>;
    readonly restart: Effect.Effect<OwnedMemoryStatus>;
  }
>()("ahrena-code/ahrena/OwnedMemory") {}

const make = Effect.gen(function* () {
  const storage = yield* Storage;
  const runtime = yield* Runtime;
  const random = yield* SecureRandom.SecureRandom;
  let closed = false;
  const lock = yield* Semaphore.make(1);
  let status: OwnedMemoryStatus & {
    readonly mode: OwnedMemoryMode;
    readonly restartHistory: ReadonlyArray<OwnedMemoryRestart>;
  } = {
    mode: "protected",
    enabled: true,
    state: "starting",
    restartCount: 0,
    reason: null,
    restartHistory: [],
  };
  const recordRestart = Effect.fnUntraced(function* (cause: OwnedMemoryRestart["cause"]) {
    const at = DateTime.formatIso(yield* DateTime.now);
    status = { ...status, restartHistory: [...status.restartHistory, { at, cause }].slice(-10) };
  });
  let worker: Fiber.Fiber<void> | undefined;

  let owner: RuntimeHandle | undefined;
  let exitWatch: Fiber.Fiber<void> | undefined;
  let revoked = Deferred.makeUnsafe<void>();
  let instance: Instance | undefined;
  // A timed-out save can still commit. Keep the source for rollback and the safe runtime value.
  let lastReady: { stored: OwnedMemoryPreferences; applied: OwnedMemoryPreferences } | undefined;
  const active = (handle: RuntimeHandle) =>
    !closed &&
    owner === handle &&
    !Deferred.isDoneUnsafe(revoked) &&
    !Deferred.isDoneUnsafe(handle.exited);
  const awaitExit = Effect.fnUntraced(function* (handle: RuntimeHandle) {
    const exit = yield* Deferred.await(handle.exited).pipe(Effect.timeoutOption("5 seconds"));
    if (Option.isSome(exit)) return;
    yield* Effect.logWarning("Owned memory exit timed out", {
      operation: "OwnedMemory.awaitExit",
      category: "exit_timeout",
    });
  });
  const revoke = Effect.fnUntraced(function* () {
    instance = undefined;
    Deferred.doneUnsafe(revoked, Effect.void);
    if (!owner || exitWatch || Deferred.isDoneUnsafe(owner.exited)) return;
    const handle = owner;
    const accepted = yield* Effect.try({
      try: () => handle.requestStop(),
      catch: () => "stop_request_failed" as const,
    }).pipe(Effect.isSuccess);
    if (!accepted) {
      yield* Effect.logWarning("Owned memory stop request failed", {
        operation: "OwnedMemory.requestStop",
        category: "stop_request_failed",
      });
      return;
    }
    // A restart can interrupt the readiness worker. Keep one deadline per accepted stop.
    exitWatch = yield* Effect.forkDetach(awaitExit(handle), { startImmediately: true });
  }, Effect.uninterruptible);
  const stop = Effect.fnUntraced(function* () {
    if (worker) worker.interruptUnsafe();
    worker = undefined;
    const handle = owner;
    if (!handle || Deferred.isDoneUnsafe(handle.exited)) return true;
    yield* revoke();
    if (exitWatch) yield* Fiber.join(exitWatch);
    return Deferred.isDoneUnsafe(handle.exited);
  });
  const attempt = Effect.fnUntraced(function* (readiness?: Deferred.Deferred<boolean>) {
    const bytes = yield* random.randomBytes(32);
    const preferences = storage.preferences
      ? yield* storage.preferences.load.pipe(Effect.timeout("5 seconds"))
      : undefined;
    const applied = preferences && { ...preferences, observationRetentionDays: null };
    const handle = runtime.start({
      ...(applied ? { preferences: applied } : {}),
      directory: storage.directory,
      host: "127.0.0.1",
      token: Redacted.make(Buffer.from(bytes).toString("base64url")),
      inheritEnvironment: false,
    });
    owner = handle;
    exitWatch = undefined;
    revoked = Deferred.makeUnsafe<void>();
    const invalidated = revoked;
    const client = yield* Deferred.await(handle.ready).pipe(
      Effect.timeoutOrElse({
        duration: "30 seconds",
        orElse: () => Effect.fail("start_failed" as const),
      }),
    );
    if (!active(handle)) return;
    if (preferences && applied) lastReady = { stored: preferences, applied };
    const guarded = Effect.fnUntraced(function* <A, E>(operation: () => Effect.Effect<A, E>) {
      if (!active(handle)) return yield* Effect.fail("unavailable" as const);
      // Only race interruptible waits. The adapter may be stuck in its own finalizer.
      const unavailable = Effect.fail("unavailable" as const);
      const response = yield* Effect.acquireUseRelease(
        Effect.forkDetach(
          Effect.suspend((): Effect.Effect<A, E | "unavailable"> =>
            active(handle) ? operation() : unavailable,
          ),
        ),
        (operation) =>
          Effect.raceAllFirst([
            Fiber.join(operation),
            Deferred.await(invalidated).pipe(Effect.andThen(unavailable)),
            Deferred.await(handle.exited).pipe(Effect.andThen(unavailable)),
            Effect.sleep("30 seconds").pipe(Effect.andThen(unavailable)),
          ]),
        (operation) =>
          Effect.sync(() => {
            if (!operation.pollUnsafe()) operation.interruptUnsafe();
          }),
      ).pipe(
        Effect.catchDefect(() => unavailable),
        Effect.result,
      );
      if (!active(handle)) return yield* Effect.fail("unavailable" as const);
      return yield* Effect.fromResult(response);
    });
    instance = {
      instanceId: client.instanceId,
      callTool: (name, args) => guarded(() => client.callTool(name, args)),
      sendHookBatch: (items) => guarded(() => client.sendHookBatch(items)),
    };
    status = { ...status, state: "ready" };
    if (readiness) Deferred.doneUnsafe(readiness, Effect.succeed(true));
    yield* Deferred.await(handle.exited);
    instance = undefined;
  });
  const supervise = Effect.fn("OwnedMemory.supervise")(function* (
    readiness?: Deferred.Deferred<boolean>,
  ) {
    for (;;) {
      const result = yield* attempt(readiness).pipe(
        Effect.catchDefect(() => Effect.fail("start_failed" as const)),
        Effect.result,
      );
      if (Result.isFailure(result) || (readiness && !Deferred.isDoneUnsafe(readiness))) {
        yield* revoke();
        if (readiness) Deferred.doneUnsafe(readiness, Effect.succeed(false));
        status = {
          ...status,
          state: "unavailable",
          reason:
            Result.isFailure(result) && result.failure === "runtime_unavailable"
              ? "runtime_unavailable"
              : "start_failed",
        };
        if (status.restartCount > 0) yield* recordRestart("start_failed");
        return;
      }
      if (status.restartCount >= 3) {
        status = { ...status, state: "unavailable", reason: "restart_limit" };
        yield* recordRestart("restart_limit");
        yield* Effect.logWarning("Owned memory restart limit reached", {
          operation: "OwnedMemory.supervise",
          category: "restart_limit",
          restartCount: status.restartCount,
        });
        return;
      }
      yield* recordRestart("process_exited");
      status = { ...status, state: "restarting", restartCount: status.restartCount + 1 };
      yield* Effect.sleep(1000 * 2 ** (status.restartCount - 1));
    }
  });
  const applyPreference = Effect.fnUntraced(function* (
    stopped: boolean,
    next: Result.Result<Preference, "storage_unavailable">,
    readiness?: Deferred.Deferred<boolean>,
  ) {
    if (Result.isFailure(next)) {
      status = { ...status, state: "unavailable", reason: "storage_unavailable" };
      return status;
    }
    const mode = modeOf(next.success);
    status = {
      mode,
      enabled: mode !== "disabled",
      state: mode === "disabled" ? "disabled" : "starting",
      restartCount: 0,
      reason: null,
      restartHistory: status.restartHistory,
    };
    if (!stopped || closed) {
      status = { ...status, state: "unavailable", reason: "start_failed" };
    } else if (status.enabled) {
      worker = yield* Effect.forkDetach(Effect.interruptible(supervise(readiness)));
    }
    return status;
  });
  // Interrupting an effectified rename discards its callback without cancelling the OS write.
  // Time out the join, but keep the writer in the queue until the callback actually returns.
  type StorageOperation = "read" | "loadMode" | "write";
  let pending: Fiber.Fiber<unknown, "storage_unavailable"> | undefined;
  const runStorage = Effect.fnUntraced(function* <A>(
    preference: Effect.Effect<A, "storage_unavailable">,
    kind: StorageOperation,
  ) {
    if (pending) yield* Fiber.await(pending);
    return yield* Effect.acquireUseRelease(
      Effect.forkDetach(Effect.interruptible(preference), { startImmediately: true }).pipe(
        Effect.map((operation) => {
          pending = operation;
          return operation;
        }),
      ),
      (operation) => Fiber.join(operation),
      (operation) =>
        Effect.sync(() => {
          // Loading legacy booleans can rename the migrated mode before returning.
          if (
            (kind === "read" || (kind === "loadMode" && closed)) &&
            operation.pollUnsafe() === undefined
          )
            operation.interruptUnsafe();
        }),
    );
  });
  const boundedStorage = <A>(
    operation: Effect.Effect<A, "storage_unavailable">,
    kind: StorageOperation,
  ) =>
    runStorage(operation, kind).pipe(
      Effect.interruptible,
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () => Effect.fail("storage_unavailable" as const),
      }),
      Effect.catchDefect(() => Effect.fail("storage_unavailable" as const)),
      Effect.ensuring(
        Effect.sync(() => {
          if (pending?.pollUnsafe() !== undefined) pending = undefined;
        }),
      ),
    );
  const replace = Effect.fnUntraced(
    function* (
      preference: Effect.Effect<Preference, "storage_unavailable">,
      kind: StorageOperation,
    ) {
      status = { ...status, state: "restarting", reason: null };
      const stopped = yield* stop();
      const next = yield* Effect.result(boundedStorage(preference, kind));
      return yield* Effect.uninterruptible(applyPreference(stopped, next));
    },
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        status = { ...status, state: "unavailable", reason: "storage_unavailable" };
      }),
    ),
  );
  const restart = replace(storage.load, "loadMode").pipe(lock.withPermits(1));
  yield* ServerActivation.forkParked(restart);
  const setEnabled = Effect.fn("OwnedMemory.setEnabled")(function* (
    enabled: boolean,
    mode: OwnedMemoryMode = modeOf(enabled),
  ) {
    if (enabled !== (mode !== "disabled")) return status;
    if (
      !pending &&
      status.mode === mode &&
      status.state !== "unavailable" &&
      status.state !== "starting"
    )
      return status;
    return yield* replace(
      Effect.suspend(() => storage.save(enabled, mode)).pipe(Effect.as(mode)),
      "write",
    );
  }, lock.withPermits(1));
  const installed = runtime.installed?.(storage.directory) ?? Effect.succeed(false);
  const unavailable = Effect.fnUntraced(function* (operation: "getPreferences" | "configure") {
    const correlationId = yield* random.uuidV4();
    yield* Effect.logWarning("memory.preferences-unavailable", { operation, correlationId });
    return { status: "unavailable", correlationId } as const;
  });
  const getPreferences: Effect.Effect<Settings> = Effect.gen(function* () {
    const preferences =
      storage.preferences &&
      (yield* Effect.option(boundedStorage(storage.preferences.load, "read")));
    if (!preferences || Option.isNone(preferences)) return yield* unavailable("getPreferences");
    return {
      status: "available",
      preferences: preferences.value,
      localModelInstalled: yield* boundedStorage(installed, "read"),
      canEnableObservationRetention: false,
      supportsColdCompression: true,
    } as const;
  }).pipe(
    Effect.catch(() => unavailable("getPreferences")),
    lock.withPermits(1),
  );
  const restartReady = Effect.fnUntraced(function* () {
    const signal = Deferred.makeUnsafe<boolean>();
    status = { ...status, state: "restarting", reason: null };
    const stopped = yield* stop();
    yield* applyPreference(stopped, Result.succeed(status.mode), signal);
    const ready =
      stopped &&
      !closed &&
      (yield* Deferred.await(signal).pipe(
        Effect.timeoutOrElse({ duration: "40 seconds", orElse: () => Effect.succeed(false) }),
      ));

    return ready && Option.isSome(yield* getInstance);
  });
  const configure = Effect.fn("OwnedMemory.configure")(
    function* (
      next: OwnedMemoryPreferences,
    ): Effect.fn.Return<ConfigurationResult, "storage_unavailable"> {
      const store = storage.preferences;
      if (
        !store ||
        closed ||
        (!worker && status.state === "starting") ||
        status.reason === "storage_unavailable"
      )
        return yield* unavailable("configure");
      const previous = yield* boundedStorage(store.load, "read");
      const decision = preferenceDecision(
        next,
        next.localEmbeddings && (yield* boundedStorage(installed, "read")),
      );
      if (decision === "unsupported") return { status: "unsupported" };
      const saved = Equal.equals(previous, next);
      if (
        saved &&
        (status.state === "disabled" ||
          (Option.isSome(yield* getInstance) && Equal.equals(lastReady?.applied, next)))
      )
        return { status: "applied" };
      const old = lastReady?.stored ?? previous;
      if (!saved) {
        yield* boundedStorage(
          Effect.suspend(() => store.save(next)),
          "write",
        );
      }
      if (!status.enabled || (yield* restartReady())) return { status: "applied" };
      yield* boundedStorage(
        Effect.suspend(() => store.save(old)),
        "write",
      );
      if (yield* restartReady()) return { status: "rolled_back" };
      return yield* unavailable("configure");
    },
    Effect.catch(() => unavailable("configure")),
    Effect.uninterruptible,
    lock.withPermits(1),
  );
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      closed = true;
      yield* stop();
    }),
  );
  const getInstance = Effect.sync(() =>
    instance && owner && active(owner) && status.state === "ready"
      ? Option.some(instance)
      : Option.none<Instance>(),
  );
  return OwnedMemory.of({
    getPreferences,
    configure,
    getStatus: Effect.sync(() => status),
    getInstance,
    setEnabled,
    restart,
  });
});

export const layer = Layer.effect(OwnedMemory, make);
