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
import type { VpnMemory, VpnSessionRecord } from "./VpnMemory.ts";
import type { VpnConfirmations } from "./VpnProfileDialogs.ts";
import { inspectProfile } from "./VpnProfileImport.ts";
import type { VpnProfiles } from "./VpnProfiles.ts";
import type { VpnStoredDocument, VpnStoredProfile } from "./VpnProfileStore.ts";
import {
  VpnFederatedSignInError,
  type VpnFederatedSignIn,
  type VpnFederatedSignInFailure,
  type VpnHelperRegistration,
  type VpnTunnelProbe,
} from "./VpnPorts.ts";

const DISCONNECTED: DesktopVpnConnection = { phase: "disconnected" };
const POLL_INTERVAL = "1 second";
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

type AnswerAction = Extract<DesktopVpnAction, { readonly action: "answer" }>;

export interface VpnSessionInput {
  readonly memory: VpnMemory;
  readonly profiles: VpnProfiles;
  readonly helper: VpnHelperClient["Service"];
  readonly probe: VpnTunnelProbe["Service"];
  readonly federated: VpnFederatedSignIn["Service"];
  readonly registration: VpnHelperRegistration["Service"];
  readonly confirmations: VpnConfirmations["Service"];
  readonly mutex: Semaphore.Semaphore;
  readonly emit: Effect.Effect<void>;
  readonly scope: Scope.Scope;
}

/** What the app asks of the VPN session: start, watch, answer and stop. */
export interface VpnSession {
  readonly connect: (id: string) => Effect.Effect<void>;
  readonly disconnect: (id: string) => Effect.Effect<void>;
  readonly answer: (action: AnswerAction) => Effect.Effect<void>;
  readonly refresh: Effect.Effect<void>;
  readonly connectionOf: (id: string) => DesktopVpnConnection;
}

const secret = (value: string | undefined) => (value === undefined ? null : Redacted.make(value));

// The one engine the helper runs, seen from the app: start, watch, answer, stop. A secret goes
// only into a request to the helper; it is never stored here, logged, or put in the state.
export function makeSession(input: VpnSessionInput): VpnSession {
  const { memory, profiles, helper, probe, federated, registration, confirmations } = input;
  const { mutex, emit, scope } = input;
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

  const endSession = Effect.fn("VpnSession.end")(function* (
    id: string,
    connection: DesktopVpnConnection,
  ) {
    const browser = memory.session?.browser ?? null;
    const wasUp = memory.session?.wasUp ?? false;
    memory.session = null;
    if (memory.engineMayRun !== id) yield* profiles.markActive(null);
    setConnection(
      id,
      connection.phase === "error" && wasUp ? { ...connection, dropped: true } : connection,
    );
    if (browser !== null) yield* Fiber.interrupt(browser);
  });
  const failWith = (
    id: string,
    reason: Extract<DesktopVpnConnection, { phase: "error" }>["reason"],
  ) => endSession(id, { phase: "error", reason });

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
    // An engine this app left running is stopped first; the helper stops it asynchronously, so the
    // start can still answer busy, and the next try finds it gone.
    if (memory.engineMayRun !== null) yield* stopEngine(memory.engineMayRun);
    else if (memory.strayEngine) yield* stopEngine(id);
    const before = yield* probe.addresses;
    const outcome = yield* send({ type: "start", profile: profile.profile });
    if (outcome._tag === "Failure") {
      yield* stopEngine(id);
      return yield* failWith(id, "helper_unreachable");
    }
    if (outcome.success.type === "error") {
      if (outcome.success.code === "busy") memory.problem = "busy";
      else yield* onHelperError(id, outcome.success);
      return;
    }
    yield* profiles.markActive(id);
    memory.session = {
      profileId: id,
      reattached: false,
      before,
      promptAnswered: false,
      signedIn: false,
      browser: null,
      wasUp: false,
      droppedAt: null,
    };
    setConnection(id, { phase: "connecting" });
    yield* startPolling;
  });

  const disconnect = Effect.fn("VpnSession.disconnect")(function* (id: string) {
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

  return { connect, disconnect, answer, refresh, connectionOf };
}
