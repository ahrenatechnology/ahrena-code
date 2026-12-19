import type { DesktopAwsAction, DesktopAwsSetup, DesktopAwsState } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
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
import { AwsFlowError, makeAwsSignInSteps } from "./AwsSignInSteps.ts";
import { AwsSsoApi } from "./AwsSsoApi.ts";
import { readSsoSessions } from "./AwsSsoConfigImport.ts";
import { AwsSsoStore, type AwsSsoStoredDocument } from "./AwsSsoStore.ts";
import { DesktopAwsCredentials } from "./DesktopAwsCredentials.ts";

type Problem = NonNullable<DesktopAwsState["problem"]>;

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
  }
>()("@t3tools/desktop/cloud/DesktopAwsCloud") {}

const IDLE: DesktopAwsState = {
  status: "needs-setup",
  setup: null,
  importable: [],
  deviceCode: null,
  accounts: [],
  selectedAccountId: null,
  roles: [],
  session: null,
  problem: null,
};
const DISABLED: DesktopAwsState = { ...IDLE, status: "disabled" };

/** Where the state returns to when an operation stops before reaching its own end state. */
const restingStatus = (state: DesktopAwsState): DesktopAwsState["status"] => {
  if (state.session !== null) return "ready";
  if (state.selectedAccountId !== null && state.roles.length > 0) return "choosing-role";
  return state.accounts.length > 0 ? "choosing-account" : "signed-out";
};

const sameSetup = (a: DesktopAwsSetup, b: DesktopAwsSetup) =>
  a.startUrl === b.startUrl && a.region === b.region;

/** The state the renderer sees and the document that is persisted, with the one way to change each. */
const makeHolder = Effect.gen(function* () {
  const store = yield* AwsSsoStore;
  const changes = yield* PubSub.sliding<void>(1);
  let state = IDLE;
  let document: AwsSsoStoredDocument | null = null;
  let loaded = false;
  const publish = (patch: Partial<DesktopAwsState>) =>
    Effect.suspend(() => {
      state = { ...state, ...patch };
      return PubSub.publish(changes, undefined).pipe(Effect.asVoid);
    });
  const persist = (next: AwsSsoStoredDocument) =>
    store.save(next).pipe(
      Effect.catchTags({
        AwsSsoStoreError: (error) =>
          Effect.logWarning("AWS sign-in could not be stored.", { reason: error.reason }).pipe(
            Effect.andThen(publish({ problem: "storage-unavailable" })),
          ),
      }),
    );
  const replace = (next: AwsSsoStoredDocument) =>
    Effect.suspend(() => {
      document = next;
      return persist(next);
    });
  const update = (patch: Partial<AwsSsoStoredDocument>) =>
    document === null ? Effect.void : replace({ ...document, ...patch });
  const load = Effect.suspend(() => {
    if (loaded) return Effect.void;
    loaded = true;
    return store.load.pipe(
      Effect.catchTags({
        AwsSsoStoreError: (error) =>
          Effect.logWarning("AWS sign-in store could not be read.", { reason: error.reason }).pipe(
            Effect.as(Option.none<AwsSsoStoredDocument>()),
          ),
      }),
      Effect.flatMap((found) => {
        if (Option.isNone(found)) return Effect.void;
        document = found.value;
        return publish({ status: "signed-out", setup: found.value.setup });
      }),
    );
  });
  return {
    changes,
    load,
    publish,
    replace,
    update,
    state: Effect.sync(() => state),
    document: Effect.suspend(() =>
      document === null ? Effect.die("AWS sign-in has no setup.") : Effect.succeed(document),
    ),
    hasSetup: Effect.sync(() => document !== null),
    currentDocument: Effect.sync(() => document),
  };
});

const make = Effect.gen(function* () {
  const settings = yield* DesktopClientSettings.DesktopClientSettings;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const shell = yield* ElectronShell.ElectronShell;
  const credentials = yield* DesktopAwsCredentials;
  const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const scope = yield* Scope.Scope;
  const holder = yield* makeHolder;
  const steps = makeAwsSignInSteps({
    api: yield* AwsSsoApi,
    credentials,
    openBrowser: shell.openExternal,
    document: holder.document,
    state: holder.state,
    update: holder.update,
    publish: holder.publish,
  });
  let cancelActive: Deferred.Deferred<void> | null = null;
  const enabled = settings.get.pipe(
    Effect.map((value) => Option.isSome(value) && value.value.cloudConnectionsEnabled),
    Effect.orElseSucceed(() => false),
  );
  const snapshot = Effect.gen(function* () {
    return (yield* enabled) ? yield* holder.state : DISABLED;
  });
  const settle = (problem: Problem | null, owner: Deferred.Deferred<void>) =>
    Effect.suspend(() => {
      if (cancelActive !== owner) return Effect.void;
      cancelActive = null;
      return holder.state.pipe(
        Effect.flatMap((state) =>
          holder.publish({
            status: state.status === "signing-in" ? restingStatus(state) : state.status,
            deviceCode: null,
            ...(problem === null ? {} : { problem }),
          }),
        ),
      );
    });
  const execute = (work: Effect.Effect<void, AwsFlowError>, cancel: Deferred.Deferred<void>) =>
    Effect.raceFirst(
      work.pipe(
        Effect.as<Problem | null>(null),
        Effect.catchTags({
          AwsFlowError: (error) => Effect.succeed<Problem | null>(error.problem),
        }),
        Effect.catchCause(() =>
          Effect.logWarning("AWS sign-in stopped unexpectedly.").pipe(
            Effect.as<Problem | null>("failed"),
          ),
        ),
      ),
      Deferred.await(cancel).pipe(Effect.as<Problem | null>("cancelled")),
    ).pipe(Effect.flatMap((problem) => settle(problem, cancel)));
  const start = Effect.fn("DesktopAwsCloud.start")(function* (
    work: Effect.Effect<void, AwsFlowError>,
  ) {
    if (cancelActive !== null && (yield* holder.state).status === "signing-in")
      return { ...(yield* snapshot), problem: "busy" as const };
    const cancel = yield* Deferred.make<void>();
    cancelActive = cancel;
    yield* holder.publish({ status: "signing-in", problem: null });
    yield* Effect.forkIn(execute(work, cancel), scope);
    return yield* snapshot;
  });
  const adopt = Effect.fn("DesktopAwsCloud.adopt")(function* (next: AwsSsoStoredDocument) {
    yield* credentials.clear;
    yield* holder.replace(next);
    yield* holder.publish({
      ...IDLE,
      status: "signed-out",
      setup: next.setup,
      importable: (yield* holder.state).importable,
    });
  });
  const configureSetup = Effect.fn("DesktopAwsCloud.configureSetup")(function* (
    setup: DesktopAwsSetup,
  ) {
    const current = yield* holder.currentDocument;
    if (current !== null && sameSetup(current.setup, setup)) return yield* snapshot;
    const next: AwsSsoStoredDocument = { setup, registration: null, token: null, selection: null };
    if (current?.token) {
      return yield* start(steps.revoke.pipe(Effect.andThen(adopt(next))));
    }
    yield* adopt(next);
    return yield* snapshot;
  });
  const importSession = Effect.fn("DesktopAwsCloud.import")(function* (name: string) {
    const found = (yield* holder.state).importable.find((session) => session.name === name);
    if (found === undefined) return { ...(yield* snapshot), problem: "unknown-selection" as const };
    return yield* configureSetup({ startUrl: found.startUrl, region: found.region });
  });
  const refresh = Effect.gen(function* () {
    if (!(yield* enabled)) return DISABLED;
    yield* holder.load;
    const importable = yield* readSsoSessions(environment.homeDirectory).pipe(
      Effect.provideContext(files),
    );
    yield* holder.publish({ importable });
    return yield* snapshot;
  });
  const cancel = Effect.gen(function* () {
    if (cancelActive !== null) yield* Deferred.succeed(cancelActive, undefined);
    return yield* snapshot;
  });
  const withSetup = Effect.fn("DesktopAwsCloud.withSetup")(function* (
    work: Effect.Effect<void, AwsFlowError>,
  ) {
    if (!(yield* holder.hasSetup)) return { ...(yield* snapshot), problem: "needs-setup" as const };
    return yield* start(work);
  });
  const dispatch = (action: DesktopAwsAction) => {
    switch (action.action) {
      case "cancel":
        return cancel;
      case "configure":
        return configureSetup({ startUrl: action.startUrl, region: action.region });
      case "import":
        return importSession(action.sessionName);
      case "sign-in":
        return withSetup(steps.signIn);
      case "select-account":
        return withSetup(steps.selectAccount(action.accountId));
      case "select-role":
        return withSetup(steps.selectRole(action.accountId, action.roleName));
      case "verify":
        return withSetup(steps.verify);
      case "sign-out":
        return withSetup(steps.signOut);
    }
  };
  const control = Effect.fn("DesktopAwsCloud.control")(function* (action: DesktopAwsAction) {
    if (action.action === "cancel") return yield* cancel;
    if (!(yield* enabled)) return DISABLED;
    yield* holder.load;
    return yield* dispatch(action);
  });
  const configure = Effect.gen(function* () {
    if (!(yield* enabled) && cancelActive !== null)
      yield* Deferred.succeed(cancelActive, undefined);
  });
  const subscribe = Effect.fn("DesktopAwsCloud.subscribe")(function* (
    listener: (state: DesktopAwsState) => Effect.Effect<void>,
  ) {
    const subscription = yield* PubSub.subscribe(holder.changes).pipe(
      Effect.provideService(Scope.Scope, scope),
    );
    yield* Stream.fromSubscription(subscription).pipe(
      Stream.runForEach(() => snapshot.pipe(Effect.flatMap(listener))),
      Effect.forkIn(scope),
    );
  });
  return DesktopAwsCloud.of({
    getState: Effect.andThen(enabled, (on) =>
      on ? holder.load.pipe(Effect.andThen(snapshot)) : snapshot,
    ),
    refresh,
    control,
    configure,
    subscribe,
  });
});

export const layer = Layer.effect(DesktopAwsCloud, make);
