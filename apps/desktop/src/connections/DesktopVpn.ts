import {
  DesktopVpnState,
  DesktopVpnAction,
  type DesktopVpnProblem,
  EnvironmentId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as DesktopConnectionCatalogStore from "../app/DesktopConnectionCatalogStore.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";

const CLIENT_PATH = "/Applications/Tunnelblick.app";
// Ask only for names and states. Do not launch the client during discovery or read its files.
const READ_PROFILES = `
const app = Application('net.tunnelblick.tunnelblick');
if (!app.running()) {
  JSON.stringify({ running: false, profiles: [] });
} else {
  JSON.stringify({ running: true, profiles: app.configurations().map(c => ({
    name: c.name(), state: c.state()
  })) });
}`;
const ClientOutput = Schema.Struct({
  running: Schema.Boolean,
  profiles: Schema.Array(Schema.Struct({ name: Schema.String, state: Schema.String })).check(
    Schema.isMaxLength(256),
  ),
});
const decodeOutput = Schema.decodeUnknownEffect(Schema.fromJsonString(ClientOutput));
const decodeState = Schema.decodeUnknownEffect(DesktopVpnState);

type Preflight = { readonly problem: DesktopVpnProblem } | { readonly resolved: DesktopVpnState };

// Decides from the refreshed state alone whether a request is refused, already satisfied,
// or may be dispatched (null).
function preflight(
  request: DesktopVpnAction,
  state: DesktopVpnState,
  operations: ReadonlyMap<string, unknown>,
): Preflight | null {
  const target = state.profiles.find((profile) => profile.name === request.profileName);
  if (state.status !== "available") return { problem: "unavailable" };
  if (!target) return { problem: "missing-profile" };
  if (request.action === "disconnect") {
    return !operations.has(request.profileName) && target.state === "disconnected"
      ? { resolved: state }
      : null;
  }
  const bound = state.bindings?.some(
    (binding) =>
      binding.profileName === request.profileName &&
      state.environments?.some(
        (environment) => environment.environmentId === binding.environmentId,
      ),
  );
  if (!bound) return { problem: "missing-environment" };
  if (operations.size > 0) return { problem: "busy" };
  if (
    state.profiles.some(
      (profile) => profile.name !== request.profileName && profile.state !== "disconnected",
    )
  )
    return { problem: "other-vpn-active" };
  if (target.state === "connected") return { resolved: state };
  if (target.state !== "disconnected") return { problem: "busy" };
  return null;
}

// Arguments stay data, including names containing quotes or AppleScript fragments. Recheck
// inside the client before dispatch; the mutex alone cannot serialize another VPN client UI.
const CONTROL_PROFILE = `function run(argv) {
  const app = Application('net.tunnelblick.tunnelblick');
  if (!app.running()) return JSON.stringify({ problem: 'unavailable' });
  const configs = app.configurations();
  if (configs.length > 256) return JSON.stringify({ problem: 'unavailable' });
  const target = configs.find(c => c.name() === argv[1]);
  if (!target) return JSON.stringify({ problem: 'missing-profile' });
  if (argv[0] === 'connect') {
    if (configs.some(c => c.name() !== argv[1] && c.state() !== 'EXITING'))
      return JSON.stringify({ problem: 'other-vpn-active' });
    if (target.state() !== 'EXITING') return JSON.stringify({ problem: 'busy' });
    if (app.connect(argv[1]) !== true) return JSON.stringify({ problem: 'command-failed' });
  } else if (argv[0] === 'disconnect') {
    if (app.disconnect(argv[1]) !== true) return JSON.stringify({ problem: 'command-failed' });
  } else return JSON.stringify({ problem: 'command-failed' });
  return JSON.stringify({ problem: null });
}`;
const CommandOutput = Schema.Struct({
  problem: Schema.NullOr(
    Schema.Literals([
      "unavailable",
      "missing-profile",
      "other-vpn-active",
      "busy",
      "command-failed",
    ]),
  ),
});
const CatalogLabels = Schema.Struct({
  targets: Schema.Array(Schema.Struct({ environmentId: EnvironmentId, label: Schema.String })),
  removedEnvironmentIds: Schema.optionalKey(Schema.Array(EnvironmentId)),
});

const decodeCommandOutput = Schema.decodeUnknownEffect(Schema.fromJsonString(CommandOutput));
type VpnOperation = "read" | "connect" | "disconnect" | "open";

const decodeCatalogLabels = Schema.decodeEffect(Schema.fromJsonString(CatalogLabels));

export class VpnClientError extends Schema.TaggedError<VpnClientError>()("VpnClientError", {
  reason: Schema.Literals(["disabled", "unsupported", "not-installed", "failed", "output-limit"]),
}) {
  override get message() {
    return "Could not access the local VPN client.";
  }
}

export class DesktopVpn extends Context.Service<
  DesktopVpn,
  {
    readonly changes: Stream.Stream<void>;
    readonly control: (action: DesktopVpnAction) => Effect.Effect<DesktopVpnState>;
    readonly getState: Effect.Effect<DesktopVpnState>;
    readonly refresh: Effect.Effect<DesktopVpnState>;
    readonly openClient: Effect.Effect<void, VpnClientError>;
  }
>()("@t3tools/desktop/connections/DesktopVpn") {}

const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const fs = yield* FileSystem.FileSystem;
  const settings = yield* DesktopClientSettings.DesktopClientSettings;
  const catalog = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
  const changes = yield* PubSub.sliding<void>(1);
  const mutex = yield* Semaphore.make(1);
  let activeRequest: DesktopVpnAction | null = null;
  let cancellationRequested = false;
  const operations = new Map<string, NonNullable<DesktopVpnState["operation"]>>();
  let problem: DesktopVpnProblem | null = null;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  let snapshot: DesktopVpnState = { status: "unchecked", profiles: [], checkedAt: null };
  const enabled = settings.get.pipe(
    Effect.map((value) => Option.isSome(value) && value.value.localVpnIntegrationEnabled),
    Effect.orElseSucceed(() => false),
  );
  const gate = Effect.fn("DesktopVpn.gate")(function* () {
    if (!(yield* enabled)) return "disabled" as const;
    if (platform !== "darwin") return "unsupported" as const;
    if (!(yield* fs.exists(CLIENT_PATH).pipe(Effect.orElseSucceed(() => false))))
      return "not-installed" as const;
    return null;
  });
  const warnCommandFailed = (
    operation: VpnOperation,
    reason: string,
    exitCode: number | null,
  ): Effect.Effect<void> =>
    Effect.logWarning("Could not run the VPN client command.", { operation, reason, exitCode });
  const decodeLogged =
    <A>(
      operation: VpnOperation,
      decode: (output: string) => Effect.Effect<A, Schema.SchemaError>,
    ) =>
    (output: string) =>
      decode(output).pipe(Effect.tapError(() => warnCommandFailed(operation, "decode-failed", 0)));
  const run = Effect.fn("DesktopVpn.run")(function* (
    operation: VpnOperation,
    command: string,
    args: readonly string[],
  ) {
    let exitCode: number | null = null;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* spawner.spawn(
          ChildProcess.make(command, args, {
            stdin: "ignore",
            killSignal: "SIGTERM",
            forceKillAfter: "2 seconds",
          }),
        );
        let bytes = 0;
        const stdout = process.stdout.pipe(
          Stream.mapEffect((chunk) => {
            bytes += chunk.length;
            return bytes > 65_536
              ? Effect.fail(new VpnClientError({ reason: "output-limit" }))
              : Effect.succeed(chunk);
          }),
          Stream.decodeText(),
          Stream.mkString,
        );
        const [output, , exit] = yield* Effect.all(
          [stdout, process.stderr.pipe(Stream.runDrain), process.exitCode],
          { concurrency: "unbounded" },
        );
        exitCode = Number(exit);
        if (exitCode !== 0) return yield* new VpnClientError({ reason: "failed" });
        return output;
      }),
    ).pipe(
      Effect.timeout("15 seconds"),
      Effect.tapError((error) =>
        warnCommandFailed(
          operation,
          error._tag === "VpnClientError" ? error.reason : error._tag,
          exitCode,
        ),
      ),
      Effect.mapError(() => new VpnClientError({ reason: "failed" })),
    );
  });
  const emptyCatalog: typeof CatalogLabels.Type = { targets: [], removedEnvironmentIds: [] };
  const getState: Effect.Effect<DesktopVpnState> = Effect.gen(function* () {
    if (!(yield* enabled)) return { status: "disabled", profiles: [], checkedAt: null } as const;
    if (platform !== "darwin")
      return { status: "unsupported", profiles: [], checkedAt: null } as const;
    const current = yield* settings.get.pipe(Effect.orElseSucceed(() => Option.none()));
    const document = yield* catalog.get.pipe(
      Effect.flatMap((value) =>
        Option.isSome(value) ? decodeCatalogLabels(value.value) : Effect.succeed(emptyCatalog),
      ),
      Effect.orElseSucceed(() => emptyCatalog),
    );
    return {
      ...snapshot,
      operation:
        cancellationRequested && activeRequest
          ? { ...activeRequest, action: "disconnect", phase: "running" }
          : ([...operations.values()].find((pending) => pending.phase === "running") ??
            operations.values().next().value ??
            null),
      problem,
      environments: document.targets.filter(
        (target) => !document.removedEnvironmentIds?.includes(target.environmentId),
      ),
      bindings: Option.isSome(current) ? current.value.localVpnEnvironmentBindings : [],
    };
  });
  const emit = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const read = Effect.gen(function* () {
    const blocked = yield* gate();
    if (blocked) {
      if (blocked === "not-installed")
        snapshot = { status: blocked, profiles: [], checkedAt: null };
      return { status: blocked, profiles: [], checkedAt: null };
    }
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const result = yield* run("read", "/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      READ_PROFILES,
    ]).pipe(
      Effect.flatMap(decodeLogged("read", decodeOutput)),
      Effect.map((output) => ({
        status: output.running ? ("available" as const) : ("not-running" as const),
        profiles: output.profiles.map((profile) => ({
          name: profile.name,
          state:
            profile.state === "CONNECTED"
              ? ("connected" as const)
              : profile.state === "EXITING"
                ? ("disconnected" as const)
                : [
                      "CONNECTING",
                      "RECONNECTING",
                      "WAIT",
                      "AUTH",
                      "GET_CONFIG",
                      "ASSIGN_IP",
                      "ADD_ROUTES",
                    ].includes(profile.state)
                  ? ("connecting" as const)
                  : ("unknown" as const),
        })),
        checkedAt,
      })),
      Effect.flatMap((mapped) =>
        decodeState(mapped).pipe(
          Effect.tapError(() => warnCommandFailed("read", "state-decode-failed", 0)),
        ),
      ),
      Effect.orElseSucceed(() => ({
        status: "unavailable" as const,
        profiles: [],
        checkedAt: null,
      })),
    );
    snapshot = result;
    return result;
  });
  const refresh = mutex.withPermits(1)(
    Effect.gen(function* () {
      yield* read;
      for (const [name, pending] of operations) {
        const current = snapshot.profiles.find((profile) => profile.name === name);
        if (current?.state === (pending.action === "connect" ? "connected" : "disconnected")) {
          operations.delete(name);
        }
      }
      if (operations.size === 0) problem = null;
      yield* emit;
      return yield* getState;
    }),
  );
  const dispatch = Effect.fn("DesktopVpn.dispatch")(function* (request: DesktopVpnAction) {
    const previous = operations.get(request.profileName);
    operations.set(request.profileName, { ...request, phase: "running" });
    yield* emit;
    const dispatched = yield* run(request.action, "/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      CONTROL_PROFILE,
      request.action,
      request.profileName,
    ]).pipe(
      Effect.flatMap(decodeLogged(request.action, decodeCommandOutput)),
      Effect.orElseSucceed(() => ({ problem: "command-failed" as const })),
    );
    if (dispatched.problem) {
      // A transport error may occur after dispatch. Never retry a command automatically.
      problem = dispatched.problem;
      if (dispatched.problem === "command-failed") {
        operations.set(request.profileName, { ...request, phase: "unconfirmed" });
      } else if (previous) {
        operations.set(request.profileName, previous);
      } else {
        operations.delete(request.profileName);
      }
    } else {
      yield* Effect.gen(function* () {
        for (let attempt = 0; attempt < 10; attempt++) {
          if (cancellationRequested || !(yield* enabled)) break;
          yield* refresh;
          if (!operations.has(request.profileName)) return;
          yield* Effect.sleep("1 second");
        }
      }).pipe(Effect.timeoutOption("20 seconds"));
      if (!operations.has(request.profileName)) return;
      operations.set(request.profileName, { ...request, phase: "unconfirmed" });
      problem = "not-confirmed";
    }
    yield* emit;
  });
  const execute = Effect.fn("DesktopVpn.execute")(function* (request: DesktopVpnAction) {
    return yield* Effect.gen(function* () {
      problem = null;
      const blocked = yield* gate();
      if (blocked) {
        if (blocked === "not-installed")
          snapshot = { status: blocked, profiles: [], checkedAt: null };
        yield* emit;
        return yield* getState;
      }
      const outcome = preflight(request, yield* refresh, operations);
      if (outcome && "resolved" in outcome) return outcome.resolved;
      if (outcome) problem = outcome.problem;
      if (problem) {
        yield* emit;
        return yield* getState;
      }
      if (!(yield* enabled) || (request.action === "connect" && cancellationRequested))
        return yield* getState;
      yield* dispatch(request);
      return yield* getState;
    });
  });
  const control = Effect.fn("DesktopVpn.control")(function* (request: DesktopVpnAction) {
    if (activeRequest) {
      if (
        request.action === "disconnect" &&
        activeRequest.action === "connect" &&
        activeRequest.profileName === request.profileName
      ) {
        cancellationRequested = true;
        yield* emit;
        return yield* getState;
      }
      return { ...(yield* getState), problem: "busy" as const };
    }
    activeRequest = request;
    return yield* Effect.gen(function* () {
      const result = yield* execute(request);
      if (!cancellationRequested) return result;
      cancellationRequested = false;
      activeRequest = { ...request, action: "disconnect" };
      return yield* execute(activeRequest);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          activeRequest = null;
          cancellationRequested = false;
        }),
      ),
    );
  });
  return DesktopVpn.of({
    getState,
    refresh,
    control,
    changes: Stream.fromPubSub(changes),
    openClient: Effect.gen(function* () {
      const blocked = yield* gate();
      if (blocked) return yield* new VpnClientError({ reason: blocked });
      yield* run("open", "/usr/bin/open", ["-a", CLIENT_PATH]);
    }),
  });
});

export const layer = Layer.effect(DesktopVpn, make);
