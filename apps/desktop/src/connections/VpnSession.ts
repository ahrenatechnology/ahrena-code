import type {
  DesktopVpnAction,
  DesktopVpnConnection,
  DesktopVpnPrompt,
  DesktopVpnReason,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import type * as Scope from "effect/Scope";
import type * as Semaphore from "effect/Semaphore";
import { connectionFromReport, reasonForHelperCode } from "./VpnConnectionState.ts";
import type { VpnHelperClient } from "./VpnHelperClient.ts";
import type { HelperRequest, HelperResponse, HelperStatusReport } from "./VpnHelperProtocol.ts";
import type { VpnMemory, VpnReconnect, VpnSessionRecord } from "./VpnMemory.ts";
import type { VpnConfirmations } from "./VpnProfileDialogs.ts";
import { inspectProfile } from "./VpnProfileImport.ts";
import type { VpnProfiles } from "./VpnProfiles.ts";
import type { VpnStoredDocument, VpnStoredProfile } from "./VpnProfileStore.ts";
import {
  helperRenewal,
  VpnFederatedSignInError,
  type VpnFederatedSignIn,
  type VpnFederatedSignInFailure,
  type VpnHelperRegistration,
  type VpnTunnelProbe,
} from "./VpnPorts.ts";

const DISCONNECTED: DesktopVpnConnection = { phase: "disconnected" };
const POLL_INTERVAL = "1 second";
// The wait before each automatic reconnect of a dropped link; one attempt per entry.
const RECONNECT_DELAYS = ["5 seconds", "15 seconds", "45 seconds"] as const;
// How long a start refused by a helper an update retired waits for launchd to bring up the current one.
const HANDOVER_WAIT = "15 seconds";
// A second attempt with the same profile and credentials cannot resolve these, and sending a
// rejected password again counts against the account.
const UNRETRYABLE_REASONS: ReadonlySet<DesktopVpnReason> = new Set([
  "auth_failed",
  "unauthorized",
  "invalid_profile",
]);
const LIVE_STATES: ReadonlySet<HelperStatusReport["state"]> = new Set([
  "starting",
  "connecting",
  "awaiting_input",
  "connected",
  "stopping",
]);

// The profile a live engine found after a restart belongs to: the one recorded at its start.
// Otherwise there is no profile it can be shown on.
const ownerOf = (document: VpnStoredDocument | null): string | null =>
  document?.profiles.find((profile) => profile.id === document.activeProfileId)?.id ?? null;

const SIGN_IN_REASONS: Record<VpnFederatedSignInFailure, DesktopVpnReason> = {
  unavailable: "federated_unavailable",
  port_busy: "sign_in_port_busy",
  timed_out: "sign_in_timed_out",
  refused: "sign_in_refused",
};

// A drop is reconnected without the person only when none is needed: no browser sign-in, no first-
// connection question, and an account prompt, if there is one, answered from storage.
const reconnectsAlone = (profile: VpnStoredProfile | undefined): profile is VpnStoredProfile =>
  profile !== undefined &&
  !profile.federated &&
  profile.hostsConfirmedAt !== null &&
  (!profile.needsCredentials || (profile.credentials === "stored" && profile.secrets !== null));

type ErrorConnection = Extract<DesktopVpnConnection, { phase: "error" }>;

type AnswerAction = Extract<DesktopVpnAction, { readonly action: "answer" }>;

export interface VpnSessionInput {
  readonly memory: VpnMemory;
  readonly profiles: VpnProfiles;
  readonly helper: VpnHelperClient["Service"];
  readonly probe: VpnTunnelProbe["Service"];
  readonly federated: VpnFederatedSignIn["Service"];
  readonly registration: VpnHelperRegistration["Service"];
  readonly confirmations: VpnConfirmations["Service"];
  /** This app's version, which the running helper's must match. */
  readonly appVersion: string;
  readonly mutex: Semaphore.Semaphore;
  readonly emit: Effect.Effect<void>;
  readonly scope: Scope.Scope;
}

/** What the app asks of the VPN session: start, watch, answer and stop. */
export interface VpnSession {
  readonly connect: (id: string) => Effect.Effect<void>;
  readonly disconnect: (id: string) => Effect.Effect<void>;
  /** Drops a pending automatic reconnect of the profile, leaving it in its dropped error. */
  readonly cancelReconnect: (id: string) => Effect.Effect<void>;
  readonly answer: (action: AnswerAction) => Effect.Effect<void>;
  readonly refresh: Effect.Effect<void>;
  readonly connectionOf: (id: string) => DesktopVpnConnection;
}

const secret = (value: string | undefined) => (value === undefined ? null : Redacted.make(value));

// The one engine the helper runs, seen from the app: start, watch, answer, stop. A secret goes
// only into a request to the helper; it is never stored here, logged, or put in the state.
export function makeSession(input: VpnSessionInput): VpnSession {
  const { memory, profiles, helper, probe, federated, registration, confirmations } = input;
  const { mutex, emit, scope, appVersion } = input;
  const connectionOf = (id: string) => memory.connections.get(id) ?? DISCONNECTED;
  const setConnection = (id: string, connection: DesktopVpnConnection) => {
    if (connection.phase === "disconnected") memory.connections.delete(id);
    else memory.connections.set(id, connection);
  };
  const send = (request: HelperRequest) => helper.request(request).pipe(Effect.result);

  // The engine counts as stopped only on `ok` or `not_running`. Any other reply, or none, leaves it
  // possibly running: that is remembered, and the stop is sent again before the next Connect or Disconnect.
  const engineStopped = (outcome: Result.Result<HelperResponse, unknown>) =>
    outcome._tag === "Success" &&
    (outcome.success.type === "ok" ||
      (outcome.success.type === "error" && outcome.success.code === "not_running"));
  const stopEngine = Effect.fn("VpnSession.stopEngine")(function* (id: string) {
    const outcome = yield* send({ type: "stop" });
    if (!engineStopped(outcome)) {
      memory.engineMayRun = id;
      yield* profiles.markActive(id);
      return outcome;
    }
    if (memory.engineMayRun === id) memory.engineMayRun = null;
    memory.strayEngine = false;
    yield* profiles.markActive(null);
    return outcome;
  });

  // The one place a session's connection is shaped by its history: a link that was up and goes back
  // to connecting is reconnecting, with the time it dropped; a prompt keeps its phase but the drop is
  // remembered; coming back up forgets it; a stop is no drop.
  const follow = (
    session: VpnSessionRecord,
    connection: DesktopVpnConnection,
    now: string,
  ): DesktopVpnConnection => {
    switch (connection.phase) {
      case "connected":
        session.wasUp = true;
        session.droppedAt = null;
        if (memory.reconnect?.profileId === session.profileId) memory.reconnect = null;
        return connection;
      case "disconnecting":
        session.wasUp = false;
        session.droppedAt = null;
        return connection;
      case "connecting":
      case "reconnecting":
      case "awaiting-input":
      case "awaiting-browser": {
        if (!session.wasUp) return connection;
        session.droppedAt ??= connection.phase === "reconnecting" ? connection.since : now;
        return connection.phase === "connecting" || connection.phase === "reconnecting"
          ? { phase: "reconnecting", since: session.droppedAt }
          : connection;
      }
      case "disconnected":
      case "error":
        return connection;
    }
  };
  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
  const resumeConnecting = Effect.fn("VpnSession.resumeConnecting")(function* (
    session: VpnSessionRecord,
  ) {
    setConnection(session.profileId, follow(session, { phase: "connecting" }, yield* nowIso));
  });

  const giveUp = Effect.fn("VpnSession.giveUp")(function* (reconnect: VpnReconnect) {
    if (memory.reconnect?.profileId === reconnect.profileId) memory.reconnect = null;
    yield* Effect.logInfo("Gave up reconnecting a dropped VPN profile.", {
      profileId: reconnect.profileId,
      attempt: reconnect.attempt,
      reason: reconnect.reason,
    });
  });

  // A link that dropped, or an automatic attempt that failed: the next attempt is scheduled after its
  // delay, or, with none left or a profile that needs a person, the profile stays in its dropped error.
  const afterDrop = Effect.fn("VpnSession.afterDrop")(function* (
    id: string,
    reason: ErrorConnection["reason"],
    since: string,
  ) {
    const previous = memory.reconnect?.profileId === id ? memory.reconnect : null;
    const dropped: ErrorConnection = { phase: "error", reason, dropped: true };
    if (UNRETRYABLE_REASONS.has(reason)) {
      if (previous !== null) yield* giveUp({ ...previous, reason });
      return setConnection(id, dropped);
    }
    if (previous === null && !reconnectsAlone(yield* profiles.find(id)))
      return setConnection(id, dropped);
    const attempt = (previous?.attempt ?? 0) + 1;
    const delay = RECONNECT_DELAYS[attempt - 1];
    if (delay === undefined) {
      if (previous !== null) yield* giveUp({ ...previous, reason });
      return setConnection(id, dropped);
    }
    const reconnect: VpnReconnect = { profileId: id, attempt, since, reason, wait: null };
    memory.reconnect = reconnect;
    setConnection(id, { phase: "reconnecting", since });
    reconnect.wait = yield* Effect.forkIn(
      Effect.sleep(delay).pipe(
        Effect.andThen(mutex.withPermits(1)(attemptReconnect(reconnect))),
        Effect.andThen(emit),
      ),
      scope,
    );
  });

  const renewHelper = Effect.gen(function* () {
    memory.helperRenewal = "checked";
    memory.helper = yield* registration.reregister;
  });

  // Once per run: a helper of another version, or one that names none, is replaced by this app's own.
  const checkHelperVersion = Effect.fn("VpnSession.checkHelperVersion")(function* (
    report: HelperStatusReport,
  ) {
    memory.helperVersion = report.version ?? null;
    if (memory.helperRenewal === "checked") return;
    const renewal = helperRenewal({
      appVersion,
      helperVersion: report.version,
      tunnelUp: LIVE_STATES.has(report.state),
    });
    if (renewal === "reregister") return yield* renewHelper;
    memory.helperRenewal = renewal === "wait" ? "waiting" : "checked";
  });

  // A session that was up and ends in error dropped: it is reconnected when it can be, unless `retry`
  // is off. A re-attached session is never started again by this app on its own.
  const endSession = Effect.fn("VpnSession.end")(function* (
    id: string,
    connection: DesktopVpnConnection,
    retry = true,
  ) {
    const session = memory.session;
    const browser = session?.browser ?? null;
    memory.session = null;
    if (memory.engineMayRun !== id) yield* profiles.markActive(null);
    if (connection.phase !== "error" || session === null || !session.wasUp) {
      setConnection(id, connection);
    } else if (retry && !session.reattached) {
      yield* afterDrop(id, connection.reason, session.droppedAt ?? (yield* nowIso));
    } else {
      setConnection(id, { ...connection, dropped: true });
    }
    if (browser !== null) yield* Fiber.interrupt(browser);
    if (memory.helperRenewal === "waiting" && memory.engineMayRun === null) yield* renewHelper;
  });
  const failWith = (id: string, reason: ErrorConnection["reason"]) =>
    endSession(id, { phase: "error", reason });

  // An automatic attempt reached something only a person can do: the engine is stopped and the
  // profile stays in the error of the drop, with no further attempt.
  const stopAttempt = Effect.fn("VpnSession.stopAttempt")(function* (
    session: VpnSessionRecord,
    reconnect: VpnReconnect,
  ) {
    yield* giveUp(reconnect);
    yield* stopEngine(session.profileId);
    yield* endSession(session.profileId, { phase: "error", reason: reconnect.reason }, false);
  });

  const onHelperError = Effect.fn("VpnSession.onHelperError")(function* (
    id: string,
    response: Extract<HelperResponse, { type: "error" }>,
  ) {
    yield* Effect.logWarning("The VPN helper refused a request.", { code: response.code });
    if (response.code === "not_running") return yield* endSession(id, DISCONNECTED);
    return yield* failWith(id, reasonForHelperCode(response.code));
  });

  // A helper error on a request of a live session, other than "nothing is running", leaves the
  // engine alive: stop it before the session ends. Not for connect or disconnect, which end differently.
  const stopThenOnHelperError = Effect.fn("VpnSession.stopThenOnHelperError")(function* (
    id: string,
    response: Extract<HelperResponse, { type: "error" }>,
  ) {
    if (response.code !== "not_running") yield* stopEngine(id);
    return yield* onHelperError(id, response);
  });

  const addressSince = (before: ReadonlySet<string>) =>
    probe.addresses.pipe(
      Effect.map((after) => [...after].find((address) => !before.has(address)) ?? null),
    );

  // The sign-in of a federated profile runs in its own fiber and outside the lock, so polling and
  // Cancel go on while the person is in the browser. Only applying its result takes the lock.
  const applySignIn = Effect.fn("VpnSession.applySignIn")(function* (
    session: VpnSessionRecord,
    outcome: Result.Result<Redacted.Redacted<string>, VpnFederatedSignInError>,
  ) {
    if (memory.session !== session) return;
    // Ending the session interrupts its browser fiber; this is that fiber, so it lets go first.
    session.browser = null;
    if (Result.isFailure(outcome)) {
      yield* stopEngine(session.profileId);
      return yield* failWith(session.profileId, SIGN_IN_REASONS[outcome.failure.reason]);
    }
    const sent = yield* send({
      type: "answer",
      prompt: "dynamic_challenge",
      username: null,
      password: null,
      challengeResponse: outcome.success,
    });
    if (sent._tag === "Failure") {
      yield* stopEngine(session.profileId);
      return yield* failWith(session.profileId, "helper_unreachable");
    }
    if (sent.success.type === "error") {
      yield* stopEngine(session.profileId);
      return yield* onHelperError(session.profileId, sent.success);
    }
    yield* resumeConnecting(session);
  });

  const signInAndApply = (session: VpnSessionRecord, challenge: string | null) =>
    federated
      .run({
        profileId: session.profileId,
        challenge: challenge === null ? null : Redacted.make(challenge),
      })
      .pipe(
        Effect.catchDefect(() =>
          Effect.fail(new VpnFederatedSignInError({ reason: "unavailable" })),
        ),
        Effect.result,
        Effect.flatMap((outcome) => mutex.withPermits(1)(applySignIn(session, outcome))),
        Effect.andThen(emit),
      );

  // A second challenge before the tunnel is up is not one this sign-in answered: refuse it.
  const refuseSignIn = Effect.fn("VpnSession.refuseSignIn")(function* (session: VpnSessionRecord) {
    yield* stopEngine(session.profileId);
    yield* failWith(session.profileId, "sign_in_refused");
  });

  // Nothing shows this app started a re-attached engine with that profile: it is given no
  // credential and no sign-in. It is stopped, so the next Connect starts one that is known.
  const refuseReattached = Effect.fn("VpnSession.refuseReattached")(function* (
    session: VpnSessionRecord,
  ) {
    yield* stopEngine(session.profileId);
    yield* failWith(session.profileId, "unknown");
  });

  const startBrowser = Effect.fn("VpnSession.startBrowser")(function* (
    session: VpnSessionRecord,
    challenge: string | null,
  ) {
    if (session.reattached) return yield* refuseReattached(session);
    if (session.browser !== null) return;
    if (session.signedIn) return yield* refuseSignIn(session);
    session.signedIn = true;
    session.browser = yield* Effect.forkIn(signInAndApply(session, challenge), scope);
  });

  const answerStored = Effect.fn("VpnSession.answerStored")(function* (
    session: VpnSessionRecord,
    prompt: DesktopVpnPrompt,
  ) {
    if (session.reattached) return yield* refuseReattached(session);
    const profile = yield* profiles.find(session.profileId);
    const secrets = profile?.credentials === "stored" ? profile.secrets : null;
    if (session.promptAnswered || secrets === null || prompt.kind !== "auth") return;
    // A challenge needs a fresh answer each time; the person is asked for it.
    if (prompt.challenge !== null) return;
    session.promptAnswered = true;
    const outcome = yield* send({
      type: "answer",
      prompt: "auth",
      username: secrets.username,
      password: secrets.password,
      challengeResponse: null,
    });
    if (outcome._tag === "Failure") {
      yield* stopEngine(session.profileId);
      return yield* failWith(session.profileId, "helper_unreachable");
    }
    if (outcome.success.type === "error")
      return yield* stopThenOnHelperError(session.profileId, outcome.success);
    yield* resumeConnecting(session);
  });

  const applyReport = Effect.fn("VpnSession.applyReport")(function* (
    session: VpnSessionRecord,
    report: HelperStatusReport,
  ) {
    const id = session.profileId;
    const ip = report.state === "connected" ? yield* addressSince(session.before) : null;
    const now = yield* nowIso;
    const connection = follow(
      session,
      connectionFromReport(report, { previous: connectionOf(id), now, ip }),
      now,
    );
    if (report.state !== "awaiting_input") session.promptAnswered = false;
    if (report.state === "connected") session.signedIn = false;
    if (connection.phase === "disconnected" || connection.phase === "error") {
      if (report.failure !== null)
        yield* Effect.logWarning("The VPN session failed.", { failure: report.failure });
      return yield* endSession(id, connection);
    }
    // A federated session signs in at the identity provider: it is never asked for an account.
    if (
      report.federated &&
      connection.phase === "awaiting-input" &&
      connection.prompt.kind === "auth"
    )
      return yield* refuseSignIn(session);
    setConnection(id, connection);
    if (connection.phase === "awaiting-input") yield* answerStored(session, connection.prompt);
    const reconnect = memory.reconnect?.profileId === id ? memory.reconnect : null;
    if (
      reconnect !== null &&
      memory.session === session &&
      (connection.phase === "awaiting-browser" ||
        (connection.phase === "awaiting-input" && !session.promptAnswered))
    )
      return yield* stopAttempt(session, reconnect);
    if (connection.phase === "awaiting-browser")
      yield* startBrowser(session, report.prompt?.challenge ?? null);
  });

  // A session this app did not start in this run, such as one left by the app before a restart:
  // the helper still runs it, so it is followed and stopped like one started here, but never answered.
  // Typed by hand: it starts the polling loop, which calls back into it through the poll.
  const reattach: () => Effect.Effect<void> = Effect.fn("VpnSession.reattach")(function* () {
    const outcome = yield* send({ type: "status" });
    if (outcome._tag === "Failure" || outcome.success.type !== "status") return;
    const report = outcome.success;
    yield* checkHelperVersion(report);
    if (!LIVE_STATES.has(report.state)) {
      memory.strayEngine = false;
      if (memory.engineMayRun === null) yield* profiles.markActive(null);
      return;
    }
    const owner = ownerOf(yield* profiles.load);
    memory.strayEngine = owner === null;
    if (owner === null) return;
    // The tunnel is already up: its address is the only one there, or it cannot be told apart.
    const addresses = yield* probe.addresses;
    const session: VpnSessionRecord = {
      profileId: owner,
      reattached: true,
      before: addresses.size === 1 ? new Set() : addresses,
      promptAnswered: false,
      signedIn: false,
      browser: null,
      wasUp: false,
      droppedAt: null,
    };
    memory.session = session;
    yield* applyReport(session, report);
    if (memory.session === session) yield* startPolling;
  });

  const pollOnce = Effect.fn("VpnSession.poll")(function* () {
    const session = memory.session;
    if (session === null) return yield* reattach();
    const outcome = yield* send({ type: "status" });
    if (outcome._tag === "Failure") {
      yield* stopEngine(session.profileId);
      return yield* failWith(session.profileId, "helper_unreachable");
    }
    if (outcome.success.type === "status") return yield* applyReport(session, outcome.success);
    if (outcome.success.type === "error")
      return yield* stopThenOnHelperError(session.profileId, outcome.success);
  });

  const signature = () => JSON.stringify([...memory.connections]);
  const tick = Effect.gen(function* () {
    const before = signature();
    yield* pollOnce();
    if (signature() !== before) yield* emit;
  });

  const startPolling = Effect.gen(function* () {
    if (memory.polling) return;
    memory.polling = true;
    const loop = Effect.gen(function* () {
      while (memory.session !== null) {
        yield* Effect.sleep(POLL_INTERVAL);
        yield* mutex.withPermits(1)(tick);
      }
    }).pipe(Effect.ensuring(Effect.sync(() => (memory.polling = false))));
    yield* Effect.forkIn(loop, scope);
  });

  const approved = Effect.gen(function* () {
    const status = yield* registration.status;
    memory.helper = status === "approved" ? status : yield* registration.register;
    return memory.helper === "approved";
  });

  // The first time a profile connects, the person sees which servers it reaches. A yes is recorded
  // on the profile so the question is asked once; a no, or a record that cannot be kept, stops the connection.
  const confirmFirstConnect = Effect.fn("VpnSession.confirmFirstConnect")(function* (
    profile: VpnStoredProfile,
  ) {
    const inspection = inspectProfile(Redacted.value(profile.profile));
    if (inspection._tag === "Refused") {
      yield* failWith(profile.id, "invalid_profile");
      return false;
    }
    const confirmed = yield* confirmations.firstConnect({
      name: profile.name,
      hosts: inspection.remotes,
    });
    if (!confirmed) return false;
    yield* profiles.confirmHosts(profile.id);
    return memory.problem === null;
  });

  const connect = Effect.fn("VpnSession.connect")(function* (id: string) {
    const profile = yield* profiles.require(id);
    if (profile === undefined) return;
    if (memory.session !== null) {
      if (memory.session.profileId !== id) memory.problem = "other-vpn-active";
      return;
    }
    if (!(yield* approved)) {
      memory.problem = "helper-not-approved";
      return;
    }
    if (profile.hostsConfirmedAt === null && !(yield* confirmFirstConnect(profile))) return;
    // The person's own Connect takes over a pending automatic one.
    yield* cancelReconnect(id);
    if ((yield* startEngine(profile, null)) === "busy") memory.problem = "busy";
  });

  // The retired helper answers every request but a start, so it can only be told from the current one
  // by going away: the current helper is up once a request fails and a later one is answered.
  const awaitCurrentHelper = Effect.gen(function* () {
    let left = false;
    for (;;) {
      yield* Effect.sleep(POLL_INTERVAL);
      const outcome = yield* send({ type: "status" });
      if (outcome._tag === "Failure") left = true;
      else if (left) return;
    }
  }).pipe(Effect.timeoutOption(HANDOVER_WAIT));

  const requestStart = Effect.fn("VpnSession.requestStart")(function* (
    profile: VpnStoredProfile,
    droppedAt: string | null,
  ) {
    const start: HelperRequest = { type: "start", profile: profile.profile };
    const first = yield* send(start);
    if (
      first._tag === "Failure" ||
      first.success.type !== "error" ||
      first.success.code !== "helper_replaced"
    )
      return { outcome: first, replaced: false };
    yield* Effect.logInfo("Waiting for the current VPN helper after a handover.", {
      profileId: profile.id,
    });
    setConnection(
      profile.id,
      droppedAt === null ? { phase: "connecting" } : { phase: "reconnecting", since: droppedAt },
    );
    yield* emit;
    yield* awaitCurrentHelper;
    return { outcome: yield* send(start), replaced: true };
  });

  // `droppedAt` is set on an automatic reconnect: the new session reads as the link that dropped then.
  const startEngine = Effect.fn("VpnSession.startEngine")(function* (
    profile: VpnStoredProfile,
    droppedAt: string | null,
  ) {
    const id = profile.id;
    // An engine this app left running is stopped first; the helper stops it asynchronously, so the
    // start can still answer busy, and the next try finds it gone.
    if (memory.engineMayRun !== null) yield* stopEngine(memory.engineMayRun);
    else if (memory.strayEngine) yield* stopEngine(id);
    const before = yield* probe.addresses;
    const { outcome, replaced } = yield* requestStart(profile, droppedAt);
    if (outcome._tag === "Failure") {
      yield* stopEngine(id);
      yield* failWith(id, replaced ? "helper_replaced" : "helper_unreachable");
      return "failed" as const;
    }
    if (outcome.success.type === "error") {
      if (outcome.success.code === "busy") return "busy" as const;
      // A retired helper that refuses a start even after the wait still holds a connected engine.
      if (replaced && outcome.success.code === "helper_replaced") {
        yield* reattach();
        if (memory.session !== null) {
          if (memory.session.profileId !== id) {
            setConnection(id, DISCONNECTED);
            memory.problem = "other-vpn-active";
          }
          return "started" as const;
        }
      }
      yield* onHelperError(id, outcome.success);
      return "failed" as const;
    }
    yield* profiles.markActive(id);
    memory.session = {
      profileId: id,
      reattached: false,
      before,
      promptAnswered: false,
      signedIn: false,
      browser: null,
      wasUp: droppedAt !== null,
      droppedAt,
    };
    setConnection(
      id,
      droppedAt === null ? { phase: "connecting" } : { phase: "reconnecting", since: droppedAt },
    );
    yield* startPolling;
    return "started" as const;
  });

  // Typed by hand: an attempt that fails schedules the next one through `afterDrop`, which forks this.
  const attemptReconnect: (reconnect: VpnReconnect) => Effect.Effect<void> = Effect.fn(
    "VpnSession.attemptReconnect",
  )(function* (reconnect: VpnReconnect) {
    if (memory.reconnect !== reconnect) return;
    reconnect.wait = null;
    const id = reconnect.profileId;
    const profile = yield* profiles.find(id);
    if (!reconnectsAlone(profile) || memory.session !== null) {
      yield* giveUp(reconnect);
      if (profile !== undefined)
        setConnection(id, { phase: "error", reason: reconnect.reason, dropped: true });
      return;
    }
    yield* Effect.logInfo("Reconnecting a dropped VPN profile.", {
      profileId: id,
      attempt: reconnect.attempt,
      reason: reconnect.reason,
    });
    const outcome = yield* startEngine(profile, reconnect.since);
    if (outcome === "started") return;
    const ended = connectionOf(id);
    const reason =
      outcome === "busy" ? "busy" : ended.phase === "error" ? ended.reason : reconnect.reason;
    yield* afterDrop(id, reason, reconnect.since);
  });

  const cancelReconnect = Effect.fn("VpnSession.cancelReconnect")(function* (id: string) {
    const reconnect = memory.reconnect;
    if (reconnect?.profileId !== id) return;
    memory.reconnect = null;
    if (reconnect.wait !== null) yield* Fiber.interrupt(reconnect.wait);
    if (memory.session?.profileId !== id)
      setConnection(id, { phase: "error", reason: reconnect.reason, dropped: true });
  });

  const disconnect = Effect.fn("VpnSession.disconnect")(function* (id: string) {
    // A Disconnect is never undone: a pending reconnect goes, and its dropped error is cleared below.
    yield* cancelReconnect(id);
    const session = memory.session;
    if (session === null || session.profileId !== id) {
      if (memory.engineMayRun === id || memory.strayEngine) {
        const stopped = yield* stopEngine(id);
        if (engineStopped(stopped) && connectionOf(id).phase === "error") {
          setConnection(id, DISCONNECTED);
        }
      } else if (connectionOf(id).phase === "error") setConnection(id, DISCONNECTED);
      else memory.problem = "not-connected";
      return;
    }
    if (session.browser !== null) yield* Fiber.interrupt(session.browser);
    session.browser = null;
    const outcome = yield* stopEngine(id);
    if (outcome._tag === "Failure") return yield* failWith(id, "helper_unreachable");
    if (outcome.success.type === "error") return yield* onHelperError(id, outcome.success);
    setConnection(id, follow(session, { phase: "disconnecting" }, yield* nowIso));
  });

  const rememberAnswer = (action: AnswerAction) =>
    profiles.remember(action.profileId, {
      ...(action.username === undefined ? {} : { username: Redacted.make(action.username) }),
      ...(action.password === undefined ? {} : { password: Redacted.make(action.password) }),
    });

  const answer = Effect.fn("VpnSession.answer")(function* (action: AnswerAction) {
    const session = memory.session;
    const connection = session === null ? DISCONNECTED : connectionOf(session.profileId);
    if (
      session === null ||
      session.profileId !== action.profileId ||
      connection.phase !== "awaiting-input"
    ) {
      memory.problem = "invalid-answer";
      return;
    }
    const outcome = yield* send({
      type: "answer",
      prompt: connection.prompt.kind,
      username: secret(action.username),
      password: secret(action.password),
      challengeResponse: secret(action.challengeResponse),
    });
    if (outcome._tag === "Failure") {
      yield* stopEngine(session.profileId);
      return yield* failWith(session.profileId, "helper_unreachable");
    }
    if (outcome.success.type === "error") {
      if (outcome.success.code === "invalid_answer") memory.problem = "invalid-answer";
      else yield* stopThenOnHelperError(session.profileId, outcome.success);
      return;
    }
    session.promptAnswered = true;
    yield* resumeConnecting(session);
    // Only the account prompt is remembered: a key passphrase or a challenge answer is never stored.
    if (action.remember && connection.prompt.kind === "auth") yield* rememberAnswer(action);
  });

  const refresh = mutex.withPermits(1)(tick);

  return { connect, disconnect, cancelReconnect, answer, refresh, connectionOf };
}
