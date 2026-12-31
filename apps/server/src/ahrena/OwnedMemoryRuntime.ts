// oxlint-disable-next-line effecttsgo/node-builtin-import -- RuntimeHandle needs native spawn, signal error and exit events separately.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as FileSystem from "effect/FileSystem";
import * as EffectPath from "effect/Path";
import * as Option from "effect/Option";
import { hookBatchBody, isToolFailure } from "./OwnedMemoryRuntimeMcp.ts";
import * as WindowsTcp from "../process/windowsTcpListeners.ts";
import { connectorFor } from "./OwnedMemoryRuntimeConnector.ts";
import { resolveBinary } from "./OwnedMemoryRuntimeBinary.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { memoryEnvironment } from "./ownedMemoryPolicy.ts";
import * as Memory from "./OwnedMemory.ts";
import * as Fake from "./OwnedMemoryRuntimeFake.ts";
import { EMBEDDING_MODEL, EMBEDDING_MODEL_FILES } from "./OwnedMemoryEmbeddingModel.ts";

type Input = Parameters<Memory.Runtime["Service"]["start"]>[0];
interface Child {
  readonly pid?: number | undefined;
  kill(signal: NodeJS.Signals): boolean;
  once(event: "spawn", listener: () => void): void;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  on(event: "error", listener: () => void): void;
}

interface Dependencies {
  readonly installed?: (directory: string) => Effect.Effect<boolean>;
  readonly platform: NodeJS.Platform;
  readonly warn: (
    fields:
      | {
          readonly operation: "OwnedMemoryRuntime.start";
          readonly stage: "before_ready";
          readonly exitCode?: number;
          readonly signal?: NodeJS.Signals;
        }
      | {
          readonly operation: "OwnedMemoryRuntime.verifyWindowsConnection";
          readonly category: "identity_uncertain";
        },
  ) => void;
  readonly isAbsolute: (path: string) => boolean;
  readonly binary: () => Promise<string | undefined>;
  readonly spawn: (file: string, args: string[], options: NodeChildProcess.SpawnOptions) => Child;
  // Prove the accepted socket belongs to this live child, without credentials.
  // Pin that socket for the entire session and close it on abort. Never reconnect.
  readonly connect?: Connector | undefined;
}

export type Connector = (
  pid: number,
  signal: AbortSignal,
  onDisconnect: () => void,
) => Promise<{
  readonly initialize: (options: {
    readonly path: "/mcp";
    readonly token: Input["token"];
    readonly redirect: "error";
    readonly proxy: false;
  }) => Promise<{
    readonly callTool: (
      name: string,
      args: Readonly<Record<string, unknown>>,
      signal: AbortSignal,
    ) => Promise<unknown>;
    // Same pinned socket and token as /mcp; the body is already within the batch limits.
    readonly sendHookBatch: (
      body: string,
      count: number,
      signal: AbortSignal,
    ) => Promise<ReadonlyArray<Memory.HookOutcome>>;
  }>;
}>;

function signal(child: Child, name: NodeJS.Signals) {
  try {
    child.kill(name);
  } catch {
    // Signal delivery cannot confirm exit. Keep the supervisor's ownership fence.
  }
}

function start(input: Input, deps: Dependencies): Memory.RuntimeHandle {
  const ready = Deferred.makeUnsafe<Memory.Instance, Memory.StartFailure>();
  const exited = Deferred.makeUnsafe<void>();
  const controller = new AbortController();
  const { signal: lifetime } = controller;
  let child: Child | undefined;
  let escalation: NodeJS.Timeout | undefined;
  const fail = (reason: Memory.StartFailure) => Deferred.doneUnsafe(ready, Effect.fail(reason));
  function finish() {
    clearTimeout(escalation);
    controller.abort();
    fail("start_failed");
    Deferred.doneUnsafe(exited, Effect.void);
  }
  function stop(reason: Memory.StartFailure) {
    if (lifetime.aborted) return;
    controller.abort();
    const current = child;
    if (!current) return finish();
    // oxlint-disable-next-line effecttsgo/global-timers -- Stop must survive caller interruption without keeping Node alive.
    escalation = setTimeout(() => signal(current, "SIGKILL"), 2000);
    escalation.unref();
    signal(current, "SIGTERM");
    fail(reason);
  }
  const requestStop = () => stop("start_failed");
  async function authenticate(pid: number) {
    if (lifetime.aborted) return;
    const connection = await deps.connect?.(pid, lifetime, requestStop).catch(() => undefined);
    if (lifetime.aborted) return;
    if (!connection) {
      if (deps.platform === "win32") {
        deps.warn({
          operation: "OwnedMemoryRuntime.verifyWindowsConnection",
          category: "identity_uncertain",
        });
      }
      stop("identity_uncertain");
      return;
    }
    const client = await connection.initialize({
      path: "/mcp",
      token: input.token,
      redirect: "error",
      proxy: false,
    });
    if (lifetime.aborted) return;
    Deferred.doneUnsafe(
      ready,
      Effect.succeed({
        instanceId: SecureRandom.uuidV4Unsafe(),
        callTool: (name, args) =>
          Effect.tryPromise({
            try: async (interrupt) => {
              lifetime.throwIfAborted();
              const result = await client.callTool(
                name,
                args,
                AbortSignal.any([interrupt, lifetime]),
              );
              lifetime.throwIfAborted();
              return result;
            },
            catch: (error) =>
              !lifetime.aborted && isToolFailure(error) ? error.reason : ("unavailable" as const),
          }),
        sendHookBatch: (items) =>
          Effect.suspend(() => {
            const body = hookBatchBody(items);
            if (body === undefined) return Effect.fail("batch_refused" as const);
            return Effect.tryPromise({
              try: async (interrupt) => {
                lifetime.throwIfAborted();
                const outcomes = await client.sendHookBatch(
                  body,
                  items.length,
                  AbortSignal.any([interrupt, lifetime]),
                );
                lifetime.throwIfAborted();
                return outcomes;
              },
              catch: () => "unavailable" as const,
            });
          }),
      }),
    );
  }
  async function launch() {
    const binary = await deps.binary();
    const modelAvailable =
      !input.preferences?.localEmbeddings ||
      (deps.installed && (await Effect.runPromise(deps.installed(input.directory))));
    if (
      !modelAvailable ||
      !deps.connect ||
      !binary ||
      !deps.isAbsolute(binary) ||
      lifetime.aborted
    ) {
      fail("runtime_unavailable");
      finish();
      return;
    }
    const processHandle = deps.spawn(
      binary,
      ["serve", "--transport", "http", "--bind", "127.0.0.1:0"],
      {
        cwd: input.directory,
        stdio: "ignore",
        windowsHide: true,
        shell: false,
        env: {
          AI_MEMORY_ENABLE_WEB: "false",
          AI_MEMORY_ENABLE_MANAGEMENT_UI: "false",
          AI_MEMORY_DATA_DIR: input.directory,
          HOME: input.directory,
          TMPDIR: input.directory,
          ...(deps.platform === "win32"
            ? { TEMP: input.directory, TMP: input.directory, USERPROFILE: input.directory }
            : {}),
          ...(input.preferences
            ? memoryEnvironment(input.preferences)
            : {
                AI_MEMORY_EMBEDDING_PROVIDER: "none",
                AI_MEMORY_DECAY__OBSERVATION_RETENTION_DAYS: "0",
              }),
          AI_MEMORY_RERANKER: "",
          AI_MEMORY_AUTH_TOKEN: Redacted.value(input.token),
        },
      },
    );
    child = processHandle;
    processHandle.once("exit", (code, signal) => {
      const early = !lifetime.aborted && !Deferred.isDoneUnsafe(ready);
      finish();
      if (!early) return;
      const fields = { operation: "OwnedMemoryRuntime.start", stage: "before_ready" } as const;
      if (code !== null && Number.isInteger(code) && code >= 0 && code <= 255)
        deps.warn({ ...fields, exitCode: code });
      else if (typeof signal === "string" && Object.hasOwn(NodeOS.constants.signals, signal))
        deps.warn({ ...fields, signal });
      else deps.warn(fields);
    });
    processHandle.on("error", () => {
      if (processHandle.pid === undefined) finish();
      else requestStop();
    });
    processHandle.once("spawn", () => {
      if (processHandle.pid === undefined) return requestStop();
      void authenticate(processHandle.pid).catch(requestStop);
    });
  }
  void launch().catch(() => (child ? requestStop() : finish()));
  return { ready, exited, requestStop };
}

export function make(deps: Dependencies): Memory.Runtime["Service"] {
  return Memory.Runtime.of({
    ...(deps.installed ? { installed: deps.installed } : {}),
    start: (input) => start(input, deps),
  });
}

// 3.7.3 fetches missing files before loading. Its loader verifies their pinned checksums.
export const modelInstalled = Effect.fn("OwnedMemoryRuntime.installed")(
  function* (directory: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* EffectPath.Path;
    const models = path.join(directory, "models");
    const model = path.join(models, EMBEDDING_MODEL);
    for (const folder of [directory, models, model]) {
      if ((yield* fs.lstat(folder)).type !== "Directory") return false;
    }
    for (const { name } of EMBEDDING_MODEL_FILES) {
      const info = yield* fs.lstat(path.join(model, name));
      if (info.type !== "File" || info.size === 0n || !Option.contains(info.nlink, 1n))
        return false;
    }
    return true;
  },
  Effect.orElseSucceed(() => false),
);

const layerBinary = Layer.effect(
  Memory.Runtime,
  Effect.gen(function* () {
    const context = yield* Effect.context<FileSystem.FileSystem | EffectPath.Path>();
    const path = yield* EffectPath.Path;
    const installed = (directory: string) =>
      modelInstalled(directory).pipe(Effect.provideContext(context));
    const platform = yield* HostProcess.Platform;
    const binding = platform === "win32" ? yield* WindowsTcp.NativeBinding : null;
    const key = `${platform}-${yield* HostProcess.Architecture}`;
    const hint = yield* Config.String("AHRENA_OWNED_MEMORY_BINARY").pipe(
      Config.option,
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    const binary = resolveBinary({
      moduleDir: import.meta.dirname,
      key,
      hint: Option.getOrUndefined(hint),
    });
    // Local /healthz may be anonymous. Never proxy it or use it to establish readiness.

    const runFork = Effect.runForkWith(context);
    return make({
      installed,
      warn: (fields) => {
        const message =
          fields.operation === "OwnedMemoryRuntime.start"
            ? "Owned memory exited before readiness"
            : "Owned memory Windows connection verification failed";
        runFork(Effect.logWarning(message, fields));
      },
      platform,
      connect: connectorFor(platform, binding ? WindowsTcp.nativeQuery(binding) : null),
      isAbsolute: path.isAbsolute,
      spawn: (file, args, options) => NodeChildProcess.spawn(file, args, options),
      binary: () => Effect.runPromiseWith(context)(binary),
    });
  }),
);

// Only the scenario harness sets this, so dev and packaged servers keep the pinned binary.
export const layer = Layer.unwrap(
  Config.Boolean("AHRENA_OWNED_MEMORY_FAKE").pipe(
    Config.withDefault(false),
    Effect.orElseSucceed(() => false),
    Effect.map((fake) => (fake ? Fake.layer : layerBinary)),
  ),
);
