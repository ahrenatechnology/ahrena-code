import {
  type DesktopVpnAction,
  type DesktopVpnProfileEntry,
  DesktopVpnState,
  EnvironmentId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as DesktopConnectionCatalogStore from "../app/DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import { AwsVpnClientProfiles } from "./AwsVpnClientProfiles.ts";
import { VpnHelperClient } from "./VpnHelperClient.ts";
import { makeMemory, type VpnMemory } from "./VpnMemory.ts";
import { VpnConfirmations, VpnProfileFiles } from "./VpnProfileDialogs.ts";
import { VpnProfileStore, type VpnStoredProfile } from "./VpnProfileStore.ts";
import { makeProfiles, type VpnProfiles } from "./VpnProfiles.ts";
import { VpnFederatedSignIn, VpnHelperRegistration, VpnTunnelProbe } from "./VpnPorts.ts";
import { makeSession, type VpnSession } from "./VpnSession.ts";

const CatalogLabels = Schema.Struct({
  targets: Schema.Array(Schema.Struct({ environmentId: EnvironmentId, label: Schema.String })),
  removedEnvironmentIds: Schema.optionalKey(Schema.Array(EnvironmentId)),
});
const decodeCatalogLabels = Schema.decodeEffect(Schema.fromJsonString(CatalogLabels));
const emptyCatalog: typeof CatalogLabels.Type = { targets: [], removedEnvironmentIds: [] };

export class DesktopVpn extends Context.Service<
  DesktopVpn,
  {
    readonly changes: Stream.Stream<void>;
    readonly control: (action: DesktopVpnAction) => Effect.Effect<DesktopVpnState>;
    readonly getState: Effect.Effect<DesktopVpnState>;
    readonly refresh: Effect.Effect<DesktopVpnState>;
  }
>()("@t3tools/desktop/connections/DesktopVpn") {}

// An error leaves no session, but the engine can outlive it: one the helper could not be told to
// stop, or one found after a restart with no profile to show it on.
const connectionShown = (id: string, memory: VpnMemory, session: VpnSession) => {
  const connection = session.connectionOf(id);
  return connection.phase === "error" && (memory.engineMayRun === id || memory.strayEngine)
    ? { ...connection, engineRunning: true }
    : connection;
};

const entryOf = (
  profile: VpnStoredProfile,
  memory: VpnMemory,
  session: VpnSession,
): DesktopVpnProfileEntry => ({
  id: profile.id,
  name: profile.name,
  fileName: profile.fileName,
  importedAt: profile.importedAt,
  federated: profile.federated,
  needsCredentials: profile.needsCredentials,
  credentials: profile.credentials,
  credentialsStored: profile.secrets !== null,
  connection: connectionShown(profile.id, memory, session),
});

interface Dispatch {
  readonly memory: VpnMemory;
  readonly profiles: VpnProfiles;
  readonly session: VpnSession;
  readonly registration: VpnHelperRegistration["Service"];
}

// The actions that talk to the helper's engine. A copy outside /Applications sends none of them:
// the engine may be the installed app's tunnel.
const ENGINE_ACTIONS: ReadonlySet<DesktopVpnAction["action"]> = new Set([
  "connect",
  "disconnect",
  "answer",
]);

// Runs one action. The caller holds the lock and has cleared the previous problem.
const dispatch = (parts: Dispatch, action: DesktopVpnAction): Effect.Effect<void> => {
  if (!ENGINE_ACTIONS.has(action.action)) return run(parts, action);
  return parts.registration.status.pipe(
    Effect.flatMap((status) => {
      if (status !== "outside-applications") return run(parts, action);
      parts.memory.helper = status;
      parts.memory.problem = "helper-not-approved";
      return Effect.void;
    }),
  );
};

const run = (parts: Dispatch, action: DesktopVpnAction): Effect.Effect<void> => {
  const { memory, profiles, session, registration } = parts;
  switch (action.action) {
    case "import":
      return profiles.importProfile();
    case "remove":
      return memory.session?.profileId === action.profileId
        ? Effect.sync(() => (memory.problem = "busy"))
        : session
            .cancelReconnect(action.profileId)
            .pipe(Effect.andThen(profiles.remove(action.profileId)));
    case "connect":
      return session.connect(action.profileId);
    case "disconnect":
      return session.disconnect(action.profileId);
    case "answer":
      return session.answer(action);
    // A pending reconnect was decided on the profile as it was: an edit cancels it.
    case "set-credential-mode":
      return session
        .cancelReconnect(action.profileId)
        .pipe(Effect.andThen(profiles.setMode(action.profileId, action.mode)));
    case "forget-credentials":
      return session
        .cancelReconnect(action.profileId)
        .pipe(Effect.andThen(profiles.forget(action.profileId)));
    case "check-helper":
      return registration.status.pipe(Effect.map((status) => void (memory.helper = status)));
    case "open-helper-settings":
      return registration.openSettings;
  }
};

const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const settings = yield* DesktopClientSettings.DesktopClientSettings;
  const catalog = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
  const registration = yield* VpnHelperRegistration;
  const electronApp = yield* ElectronApp.ElectronApp;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const scope = yield* Scope.Scope;
  const changes = yield* PubSub.sliding<void>(1);
  const mutex = yield* Semaphore.make(1);
  const memory = makeMemory();
  const emit = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const confirmations = yield* VpnConfirmations;
  const profiles = makeProfiles({
    memory,
    store: yield* VpnProfileStore,
    files: yield* VpnProfileFiles,
    confirmations,
    detector: yield* AwsVpnClientProfiles,
  });
  const session = makeSession({
    memory,
    profiles,
    helper: yield* VpnHelperClient,
    probe: yield* VpnTunnelProbe,
    federated: yield* VpnFederatedSignIn,
    registration,
    confirmations,
    appVersion: environment.appVersion,
    mutex,
    emit,
    scope,
  });
  const enabled = settings.get.pipe(
    Effect.map((value) => Option.isSome(value) && value.value.localVpnIntegrationEnabled),
    Effect.orElseSucceed(() => false),
  );
  const gate = Effect.gen(function* () {
    if (!(yield* enabled)) return "disabled" as const;
    return platform === "darwin" ? null : ("unsupported" as const);
  });
  const labels = catalog.get.pipe(
    Effect.flatMap((value) =>
      Option.isSome(value) ? decodeCatalogLabels(value.value) : Effect.succeed(emptyCatalog),
    ),
    Effect.orElseSucceed(() => emptyCatalog),
  );
  const snapshot: Effect.Effect<DesktopVpnState> = Effect.gen(function* () {
    const blocked = yield* gate;
    const base = {
      helper: "unknown",
      profiles: [],
      importRefusal: null,
      problem: null,
      environments: [],
      bindings: [],
    } as const;
    if (blocked !== null) return { ...base, status: blocked };
    if (memory.helper === "unknown") memory.helper = yield* registration.status;
    const document = yield* profiles.load;
    const current = yield* settings.get.pipe(Effect.orElseSucceed(() => Option.none()));
    const catalogLabels = yield* labels;
    return {
      status: "ready",
      helper: memory.helper,
      ...(memory.helperVersion === null ? {} : { helperVersion: memory.helperVersion }),
      profiles: (document?.profiles ?? []).map((profile) => entryOf(profile, memory, session)),
      importRefusal: memory.importRefusal,
      problem: memory.problem ?? (memory.storageFailed ? "storage-unavailable" : null),
      environments: catalogLabels.targets.filter(
        (target) => !catalogLabels.removedEnvironmentIds?.includes(target.environmentId),
      ),
      bindings: Option.isSome(current) ? current.value.localVpnEnvironmentBindings : [],
    };
  });
  const control = Effect.fn("DesktopVpn.control")(function* (action: DesktopVpnAction) {
    yield* mutex.withPermits(1)(
      Effect.gen(function* () {
        memory.problem = null;
        if ((yield* gate) === null)
          yield* dispatch({ memory, profiles, session, registration }, action);
      }),
    );
    yield* emit;
    return yield* snapshot;
  });
  const refresh = Effect.gen(function* () {
    if ((yield* gate) === null) {
      memory.helper = yield* registration.status;
      if (memory.helper !== "outside-applications") yield* session.refresh;
    }
    yield* emit;
    return yield* snapshot;
  });
  // No screen asks for a refresh, so a session the helper kept across a restart is looked up here,
  // once the profile store can be decrypted.
  yield* Effect.forkIn(electronApp.whenReady.pipe(Effect.andThen(refresh), Effect.ignore), scope, {
    startImmediately: true,
  });
  return DesktopVpn.of({
    changes: Stream.fromPubSub(changes),
    control,
    getState: snapshot,
    refresh,
  });
});

export const layer = Layer.effect(DesktopVpn, make);
