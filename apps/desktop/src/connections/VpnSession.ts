import type { DesktopVpnAction, DesktopVpnConnection, DesktopVpnPrompt } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import type * as Semaphore from "effect/Semaphore";
import { connectionFromReport, reasonForHelperCode } from "./VpnConnectionState.ts";
import type { VpnHelperClient } from "./VpnHelperClient.ts";
import type { HelperRequest, HelperResponse, HelperStatusReport } from "./VpnHelperProtocol.ts";
import type { VpnMemory, VpnSessionRecord } from "./VpnMemory.ts";
import type { VpnConfirmations } from "./VpnProfileDialogs.ts";
import { inspectProfile } from "./VpnProfileImport.ts";
import type { VpnProfiles } from "./VpnProfiles.ts";
import type { VpnStoredProfile } from "./VpnProfileStore.ts";
import type { VpnFederatedSignIn, VpnHelperRegistration, VpnTunnelProbe } from "./VpnPorts.ts";

const DISCONNECTED: DesktopVpnConnection = { phase: "disconnected" };
const POLL_INTERVAL = "1 second";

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

  const addressSince = (before: ReadonlySet<string>) =>
    probe.addresses.pipe(
      Effect.map((after) => [...after].find((address) => !before.has(address)) ?? null),
    );

  // A dynamic challenge answered from the browser sign-in; runs outside the lock until it has a result.
  const startBrowser = Effect.fn("VpnSession.startBrowser")(function* (
    session: VpnSessionRecord,
    challenge: string | null,
  ) {
    if (session.browser !== null || session.promptAnswered) return;
    const answer = (response: Redacted.Redacted<string>) =>
      send({
        type: "answer",
        prompt: "dynamic_challenge",
        username: null,
        password: null,
        challengeResponse: response,
      }).pipe(
        Effect.flatMap((outcome) => {
          session.browser = null;
          if (outcome._tag === "Failure") return failWith(session.profileId, "helper_unreachable");
          if (outcome.success.type === "error")
            return onHelperError(session.profileId, outcome.success);
          session.promptAnswered = true;
          return resumeConnecting(session);
        }),
      );
    const abandon = Effect.gen(function* () {
      session.browser = null;
      yield* send({ type: "stop" });
      yield* failWith(session.profileId, "federated_unavailable");
    });
    const work = federated.run({ profileId: session.profileId, challenge }).pipe(
      Effect.matchEffect({
        onFailure: () => (memory.session === session ? abandon : Effect.void),
        onSuccess: (response) => (memory.session === session ? answer(response) : Effect.void),
      }),
      mutex.withPermits(1),
      Effect.andThen(emit),
    );
    session.browser = yield* Effect.forkIn(work, scope);
  });

  const answerStored = Effect.fn("VpnSession.answerStored")(function* (
    session: VpnSessionRecord,
    prompt: DesktopVpnPrompt,
  ) {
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
    if (outcome._tag === "Failure") return yield* failWith(session.profileId, "helper_unreachable");
    if (outcome.success.type === "error")
      return yield* onHelperError(session.profileId, outcome.success);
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
    if (connection.phase === "disconnected" || connection.phase === "error") {
      if (report.failure !== null)
        yield* Effect.logWarning("The VPN session failed.", { failure: report.failure });
      return yield* endSession(id, connection);
    }
    setConnection(id, connection);
    if (connection.phase === "awaiting-input") yield* answerStored(session, connection.prompt);
    if (connection.phase === "awaiting-browser")
      yield* startBrowser(session, report.prompt?.challenge ?? null);
  });

  const pollOnce = Effect.fn("VpnSession.poll")(function* () {
    const session = memory.session;
    if (session === null) return;
    const outcome = yield* send({ type: "status" });
    if (outcome._tag === "Failure") return yield* failWith(session.profileId, "helper_unreachable");
    if (outcome.success.type === "status") return yield* applyReport(session, outcome.success);
    if (outcome.success.type === "error")
      return yield* onHelperError(session.profileId, outcome.success);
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
    const before = yield* probe.addresses;
    const outcome = yield* send({ type: "start", profile: profile.profile });
    if (outcome._tag === "Failure") return yield* failWith(id, "helper_unreachable");
    if (outcome.success.type === "error") {
      if (outcome.success.code === "busy") memory.problem = "busy";
      else yield* onHelperError(id, outcome.success);
      return;
    }
    memory.session = {
      profileId: id,
      before,
      promptAnswered: false,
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
      if (connectionOf(id).phase === "error") setConnection(id, DISCONNECTED);
      else memory.problem = "not-connected";
      return;
    }
    if (session.browser !== null) yield* Fiber.interrupt(session.browser);
    session.browser = null;
    const outcome = yield* send({ type: "stop" });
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
    if (outcome._tag === "Failure") return yield* failWith(session.profileId, "helper_unreachable");
    if (outcome.success.type === "error") {
      if (outcome.success.code === "invalid_answer") memory.problem = "invalid-answer";
      else yield* onHelperError(session.profileId, outcome.success);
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
