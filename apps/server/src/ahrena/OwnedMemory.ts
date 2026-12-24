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
}

export interface Instance {
  readonly instanceId: string;
  readonly callTool: (
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<
    unknown,
    "unavailable" | "page_not_found" | "precondition_failed" | "query_scope_not_found"
  >;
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
    // Return immediately, before asynchronous acquisition. Stop must also be nonblocking.
    readonly start: (input: {
      readonly directory: string;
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
    readonly load: Effect.Effect<Preference, "storage_unavailable">;
    readonly save: (
      enabled: boolean,
      mode?: OwnedMemoryMode,
    ) => Effect.Effect<void, "storage_unavailable">;
  }
>()("ahrena-code/ahrena/OwnedMemory/Storage") {}

export class OwnedMemory extends Context.Service<
  OwnedMemory,
  {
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
  let status: OwnedMemoryStatus & { readonly mode: OwnedMemoryMode } = {
    mode: "protected",
    enabled: true,
    state: "starting",
    restartCount: 0,
    reason: null,
  };
  let worker: Fiber.Fiber<void> | undefined;

  let owner: RuntimeHandle | undefined;
  let exitWatch: Fiber.Fiber<void> | undefined;
  let revoked = Deferred.makeUnsafe<void>();
  let instance: Instance | undefined;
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
  const attempt = Effect.fnUntraced(function* () {
    const bytes = yield* random.randomBytes(32);
    const handle = runtime.start({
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
    instance = {
      instanceId: client.instanceId,
      callTool: Effect.fnUntraced(function* (
        name: string,
        args: Readonly<Record<string, unknown>>,
      ) {
        if (!active(handle)) return yield* Effect.fail("unavailable" as const);
        // Only race interruptible waits. The adapter may be stuck in its own finalizer.
        const unavailable = Effect.fail("unavailable" as const);
        const response = yield* Effect.acquireUseRelease(
          Effect.forkDetach(
            Effect.suspend(() => (active(handle) ? client.callTool(name, args) : unavailable)),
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
      }),
    };
    status = { ...status, state: "ready" };
    yield* Deferred.await(handle.exited);
    instance = undefined;
  });
  const supervise = Effect.fn("OwnedMemory.supervise")(function* () {
    for (;;) {
      const result = yield* attempt().pipe(
        Effect.catchDefect(() => Effect.fail("start_failed" as const)),
        Effect.result,
      );
      if (Result.isFailure(result)) {
        yield* revoke();
        status = {
          ...status,
          state: "unavailable",
          reason: result.failure === "runtime_unavailable" ? "runtime_unavailable" : "start_failed",
        };
        return;
      }
      if (status.restartCount >= 3) {
        status = { ...status, state: "unavailable", reason: "restart_limit" };
        yield* Effect.logWarning("Owned memory restart limit reached", {
          operation: "OwnedMemory.supervise",
          category: "restart_limit",
          restartCount: status.restartCount,
        });
        return;
      }
      status = { ...status, state: "restarting", restartCount: status.restartCount + 1 };
      yield* Effect.sleep(1000 * 2 ** (status.restartCount - 1));
    }
  });
  const applyPreference = Effect.fnUntraced(function* (
    stopped: boolean,
    next: Result.Result<Preference, "storage_unavailable">,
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
    };
    if (!stopped || closed) {
      status = { ...status, state: "unavailable", reason: "start_failed" };
    } else if (status.enabled) {
      worker = yield* Effect.forkDetach(supervise());
    }
    return status;
  });
  // A cancelled OS call can still commit. Keep its place until cleanup finishes,
  // but only wait on the fiber handle so timeouts and shutdown never join that cleanup.
  let pending: Fiber.Fiber<Preference, "storage_unavailable"> | undefined;
  const runStorage = Effect.fnUntraced(function* (
    preference: Effect.Effect<Preference, "storage_unavailable">,
  ) {
    if (pending) yield* Fiber.await(pending);
    return yield* Effect.acquireUseRelease(
      Effect.forkDetach(preference, { startImmediately: true }).pipe(
        Effect.map((operation) => {
          pending = operation;
          return operation;
        }),
      ),
      (operation) => Fiber.join(operation),
      (operation) =>
        Effect.sync(() => {
          if (operation.pollUnsafe() === undefined) operation.interruptUnsafe();
        }),
    );
  });
  const replace = Effect.fnUntraced(
    function* (preference: Effect.Effect<Preference, "storage_unavailable">) {
      status = { ...status, state: "restarting", reason: null };
      const stopped = yield* stop();
      const next = yield* runStorage(preference).pipe(
        Effect.timeoutOrElse({
          duration: "5 seconds",
          orElse: () => Effect.fail("storage_unavailable" as const),
        }),
        Effect.interruptible,
        Effect.catchDefect(() => Effect.fail("storage_unavailable" as const)),
        Effect.result,
      );
      if (Result.isSuccess(next)) pending = undefined;
      return yield* Effect.uninterruptible(applyPreference(stopped, next));
    },
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        status = { ...status, state: "unavailable", reason: "storage_unavailable" };
      }),
    ),
  );
  const restart = replace(storage.load).pipe(lock.withPermits(1));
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
    return yield* replace(Effect.suspend(() => storage.save(enabled, mode)).pipe(Effect.as(mode)));
  }, lock.withPermits(1));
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
  return OwnedMemory.of({ getStatus: Effect.sync(() => status), getInstance, setEnabled, restart });
});

export const layer = Layer.effect(OwnedMemory, make);
