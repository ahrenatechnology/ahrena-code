import type {
  DesktopAwsAction,
  DesktopAwsImportableSession,
  DesktopAwsProblem,
  DesktopAwsState,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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
import { AwsFlowError, makeAwsSignInSteps, type AwsFlowView } from "./AwsSignInSteps.ts";
import { AwsSsoApi } from "./AwsSsoApi.ts";
import { readSsoSessions } from "./AwsSsoConfigImport.ts";
import { projectAwsState } from "./AwsStateProjection.ts";
import { AwsSsoStore, type AwsSessionRecord } from "./AwsSsoStore.ts";
import { DesktopAwsCredentials } from "./DesktopAwsCredentials.ts";

const MAX_SESSIONS = 32;
const MAX_PROFILES = 200;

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

const DISABLED: DesktopAwsState = {
  status: "disabled",
  sessions: [],
  importable: [],
  flow: null,
  problem: null,
};

/** Where the flow returns to when an operation stops before reaching its own end state. */
const restingStatus = (view: AwsFlowView): AwsFlowView["status"] => {
  if (view.session !== null) return "ready";
  if (view.selectedAccountId !== null && view.roles.length > 0) return "choosing-role";
  return view.accounts.length > 0 ? "choosing-account" : "signed-out";
};

const freshView = (sessionId: string): AwsFlowView => ({
  sessionId,
  status: "signing-in",
  deviceCode: null,
  accounts: [],
  selectedAccountId: null,
  roles: [],
  session: null,
});

const sameProfile = (
  a: { readonly accountId: string; readonly roleName: string },
  b: { readonly accountId: string; readonly roleName: string },
) => a.accountId === b.accountId && a.roleName === b.roleName;

/** What importing a configured session would still add to the sessions already known. */
const stillImportable = (
  configured: ReadonlyArray<DesktopAwsImportableSession>,
  records: ReadonlyArray<AwsSessionRecord>,
) =>
  configured.filter((found) => {
    const known = records.find((record) => record.id === found.name);
    return (
      known === undefined ||
      found.profiles.some((profile) => !known.profiles.some((p) => sameProfile(p, profile)))
    );
  });

const mergeImported = (
  records: ReadonlyArray<AwsSessionRecord>,
  configured: ReadonlyArray<DesktopAwsImportableSession>,
): ReadonlyArray<AwsSessionRecord> => {
  const next = [...records];
  for (const found of configured) {
    const index = next.findIndex((record) => record.id === found.name);
    const known = index === -1 ? null : next[index]!;
    if (known === null && next.length >= MAX_SESSIONS) continue;
    const base: AwsSessionRecord = known ?? {
      id: found.name,
      setup: { startUrl: found.startUrl, region: found.region },
      registration: null,
      token: null,
      selection: null,
      profiles: [],
    };
    const added = found.profiles.filter((p) => !base.profiles.some((q) => sameProfile(q, p)));
    const merged = { ...base, profiles: [...base.profiles, ...added].slice(0, MAX_PROFILES) };
    if (index === -1) next.push(merged);
    else next[index] = merged;
  }
  return next;
};

/** Every session's record and the one running flow, with the one way to change each. */
const makeHolder = Effect.gen(function* () {
  const store = yield* AwsSsoStore;
  const changes = yield* PubSub.sliding<void>(1);
  let records: ReadonlyArray<AwsSessionRecord> = [];
  let view: AwsFlowView | null = null;
  let problems: ReadonlyMap<string, DesktopAwsProblem> = new Map();
  let configured: ReadonlyArray<DesktopAwsImportableSession> = [];
  let storageFailed = false;
  let loaded = false;
  const notify = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const mutate = (change: () => void) =>
    Effect.suspend(() => {
      change();
      return notify;
    });
  const persist = Effect.suspend(() => store.save({ sessions: records })).pipe(
    Effect.andThen(
      Effect.sync(() => {
        storageFailed = false;
      }),
    ),
    Effect.catchTags({
      AwsSsoStoreError: (error) =>
        Effect.logWarning("AWS sign-in could not be stored.", { reason: error.reason }).pipe(
          Effect.andThen(
            Effect.sync(() => {
              storageFailed = true;
            }),
          ),
        ),
    }),
  );
  const setRecords = (next: ReadonlyArray<AwsSessionRecord>) =>
    Effect.suspend(() => {
      records = next;
      return persist.pipe(Effect.andThen(notify));
    });
  const load = Effect.suspend(() => {
    if (loaded) return Effect.void;
    loaded = true;
    return store.load.pipe(
      Effect.catchTags({
        AwsSsoStoreError: (error) =>
          Effect.logWarning("AWS sign-in store could not be read.", { reason: error.reason }).pipe(
            Effect.as(Option.none<{ readonly sessions: ReadonlyArray<AwsSessionRecord> }>()),
          ),
      }),
      Effect.flatMap((found) =>
        Option.isNone(found)
          ? Effect.void
          : mutate(() => {
              records = found.value.sessions;
            }),
      ),
    );
  });
  const beginFlow = (sessionId: string) =>
    mutate(() => {
      view =
        view?.sessionId === sessionId ? { ...view, status: "signing-in" } : freshView(sessionId);
      const rest = new Map(problems);
      rest.delete(sessionId);
      problems = rest;
    });
  const finishFlow = (sessionId: string, problem: DesktopAwsProblem | null) =>
    mutate(() => {
      if (view?.sessionId === sessionId) {
        const status = view.status === "signing-in" ? restingStatus(view) : view.status;
        view = { ...view, status, deviceCode: null };
      }
      if (problem !== null) problems = new Map(problems).set(sessionId, problem);
    });
  const dismissFlow = (sessionId: string) =>
    mutate(() => {
      if (view?.sessionId === sessionId) view = null;
    });
  const forget = (sessionId: string) =>
    Effect.suspend(() => {
      if (view?.sessionId === sessionId) view = null;
      const rest = new Map(problems);
      rest.delete(sessionId);
      problems = rest;
      return setRecords(records.filter((record) => record.id !== sessionId));
    });
  return {
    changes,
    load,
    beginFlow,
    finishFlow,
    dismissFlow,
    forget,
    setRecords,
    read: Effect.sync(() => ({ records, view, problems, storageFailed, configured })),
    setConfigured: (found: ReadonlyArray<DesktopAwsImportableSession>) =>
      mutate(() => {
        configured = found;
      }),
    session: (id: string) =>
      Effect.suspend(() => {
        const found = records.find((record) => record.id === id);
        return found === undefined
          ? Effect.die("AWS sign-in has no such session.")
          : Effect.succeed(found);
      }),
    updateSession: (id: string, patch: Partial<AwsSessionRecord>) =>
      Effect.suspend(() =>
        setRecords(records.map((record) => (record.id === id ? { ...record, ...patch } : record))),
      ),
    view: Effect.suspend(() =>
      view === null ? Effect.die("AWS sign-in has no flow.") : Effect.succeed(view),
    ),
    publishView: (patch: Partial<AwsFlowView>) =>
      mutate(() => {
        if (view !== null) view = { ...view, ...patch };
      }),
  };
});

const make = Effect.gen(function* () {
  const settings = yield* DesktopClientSettings.DesktopClientSettings;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const shell = yield* ElectronShell.ElectronShell;
  const credentials = yield* DesktopAwsCredentials;
  const api = yield* AwsSsoApi;
  const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const scope = yield* Scope.Scope;
  const holder = yield* makeHolder;
  const stepsFor = (id: string) =>
    makeAwsSignInSteps({
      sessionId: id,
      api,
      credentials,
      openBrowser: shell.openExternal,
      document: holder.session(id),
      state: holder.view,
      update: (patch) => holder.updateSession(id, patch),
      publish: holder.publishView,
    });
  let cancelActive: Deferred.Deferred<void> | null = null;
  const enabled = settings.get.pipe(
    Effect.map((value) => Option.isSome(value) && value.value.cloudConnectionsEnabled),
    Effect.orElseSucceed(() => false),
  );
  const project = Effect.gen(function* () {
    const held = yield* holder.read;
    const nowMs = yield* Clock.currentTimeMillis;
    const live = new Set<string>();
    for (const record of held.records) {
      if (record.selection === null) continue;
      const exit = yield* Effect.exit(
        credentials.environment({
          sessionId: record.id,
          accountId: record.selection.accountId,
          roleName: record.selection.roleName,
        }),
      );
      if (Exit.isSuccess(exit)) live.add(record.id);
    }
    return projectAwsState({
      records: held.records,
      view: held.view,
      problems: held.problems,
      storageFailed: held.storageFailed,
      operating: cancelActive !== null,
      importable: stillImportable(held.configured, held.records),
      live,
      nowMs,
      problem: null,
    });
  });
  const snapshot = Effect.gen(function* () {
    return (yield* enabled) ? yield* project : DISABLED;
  });
  const refuse = (problem: DesktopAwsProblem) =>
    snapshot.pipe(Effect.map((state) => ({ ...state, problem })));
  const settle = (
    sessionId: string,
    problem: DesktopAwsProblem | null,
    owner: Deferred.Deferred<void>,
  ) =>
    Effect.suspend(() => {
      if (cancelActive !== owner) return Effect.void;
      cancelActive = null;
      return holder.finishFlow(sessionId, problem);
    });
  const execute = (
    sessionId: string,
    work: Effect.Effect<void, AwsFlowError>,
    cancel: Deferred.Deferred<void>,
  ) =>
    Effect.raceFirst(
      work.pipe(
        Effect.as<DesktopAwsProblem | null>(null),
        Effect.catchTags({
          AwsFlowError: (error) => Effect.succeed<DesktopAwsProblem | null>(error.problem),
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning("AWS sign-in stopped unexpectedly.", {
            sessionId,
            interrupted: Cause.hasInterruptsOnly(cause),
          }).pipe(Effect.as<DesktopAwsProblem | null>("failed")),
        ),
      ),
      Deferred.await(cancel).pipe(Effect.as<DesktopAwsProblem | null>("cancelled")),
    ).pipe(Effect.flatMap((problem) => settle(sessionId, problem, cancel)));
  const start = Effect.fn("DesktopAwsCloud.start")(function* (
    sessionId: string,
    work: Effect.Effect<void, AwsFlowError>,
  ) {
    if (cancelActive !== null) return yield* refuse("busy");
    const cancel = yield* Deferred.make<void>();
    cancelActive = cancel;
    yield* holder.beginFlow(sessionId);
    yield* Effect.forkIn(execute(sessionId, work, cancel), scope);
    return yield* snapshot;
  });
  const knownSession = (id: string) =>
    holder.read.pipe(Effect.map((held) => held.records.some((record) => record.id === id)));
  const withSession = Effect.fn("DesktopAwsCloud.withSession")(function* (
    sessionId: string,
    work: (steps: ReturnType<typeof stepsFor>) => Effect.Effect<void, AwsFlowError>,
  ) {
    if (!(yield* knownSession(sessionId))) return yield* refuse("unknown-session");
    return yield* start(sessionId, work(stepsFor(sessionId)));
  });
  const addSession = Effect.fn("DesktopAwsCloud.addSession")(function* (
    action: Extract<DesktopAwsAction, { action: "add-session" }>,
  ) {
    const { records } = yield* holder.read;
    if (records.some((record) => record.id === action.sessionId))
      return yield* refuse("session-exists");
    if (records.length >= MAX_SESSIONS) return yield* refuse("too-many-sessions");
    yield* holder.setRecords([
      ...records,
      {
        id: action.sessionId,
        setup: { startUrl: action.startUrl, region: action.region },
        registration: null,
        token: null,
        selection: null,
        profiles: [],
      },
    ]);
    return yield* snapshot;
  });
  const removeSession = Effect.fn("DesktopAwsCloud.removeSession")(function* (sessionId: string) {
    const { records, view } = yield* holder.read;
    const found = records.find((record) => record.id === sessionId);
    if (found === undefined) return yield* refuse("unknown-session");
    if (cancelActive !== null && view?.sessionId === sessionId) return yield* refuse("busy");
    const forget = credentials.clear(sessionId).pipe(Effect.andThen(holder.forget(sessionId)));
    if (found.token === null) {
      yield* forget;
      return yield* snapshot;
    }
    return yield* start(sessionId, stepsFor(sessionId).revoke.pipe(Effect.andThen(forget)));
  });
  const importAll = Effect.fn("DesktopAwsCloud.import")(function* () {
    const held = yield* holder.read;
    const merged = mergeImported(held.records, held.configured);
    if (merged !== held.records) yield* holder.setRecords(merged);
    return yield* snapshot;
  });
  const refresh = Effect.gen(function* () {
    if (!(yield* enabled)) return DISABLED;
    yield* holder.load;
    yield* holder.setConfigured(
      yield* readSsoSessions(environment.homeDirectory).pipe(Effect.provideContext(files)),
    );
    return yield* snapshot;
  });
  const cancel = Effect.fn("DesktopAwsCloud.cancel")(function* (sessionId: string) {
    const { view } = yield* holder.read;
    if (view?.sessionId !== sessionId) return yield* snapshot;
    if (cancelActive !== null) yield* Deferred.succeed(cancelActive, undefined);
    else yield* holder.dismissFlow(sessionId);
    return yield* snapshot;
  });
  const dispatch = (action: DesktopAwsAction) => {
    switch (action.action) {
      case "cancel":
        return cancel(action.sessionId);
      case "add-session":
        return addSession(action);
      case "remove-session":
        return removeSession(action.sessionId);
      case "import":
        return importAll();
      case "sign-in":
        return withSession(action.sessionId, (steps) => steps.signIn);
      case "select-account":
        return withSession(action.sessionId, (steps) => steps.selectAccount(action.accountId));
      case "select-role":
        return withSession(action.sessionId, (steps) =>
          steps.selectRole(action.accountId, action.roleName),
        );
      case "verify":
        return withSession(action.sessionId, (steps) => steps.verify);
      case "sign-out":
        return withSession(action.sessionId, (steps) => steps.signOut);
    }
  };
  const control = Effect.fn("DesktopAwsCloud.control")(function* (action: DesktopAwsAction) {
    if (action.action === "cancel") return yield* dispatch(action);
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
