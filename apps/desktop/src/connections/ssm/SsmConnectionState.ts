import type {
  DesktopSsmCloudLink,
  DesktopSsmCloudState,
  DesktopSsmConnectionConfig,
  DesktopSsmConnectionState,
  DesktopSsmConnectionView,
  DesktopSsmError,
  DesktopSsmExpiredSession,
  DesktopSsmJob,
  DesktopSsmPortView,
  DesktopSsmReason,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

/**
 * The state of a connection, and why it is down, as the Ahrena Console derives them
 * (decision 0013 section 4): a pure function of what the app already knows. The process this app
 * owns and a probe of each forwarded local port stand where the Console reads the remote core.
 */

/** The closed list of patterns searched in a failed start's own record, in order. */
export const LOG_PATTERNS: ReadonlyArray<readonly [RegExp, DesktopSsmReason]> = [
  [/TargetNotConnected/, "ssm-agent-offline"],
  [/Could not resolve hostname/, "host-unknown"],
  [/Permission denied \(publickey/, "key-refused"],
  [/Address already in use/, "port-busy"],
  [/Token has expired|Error loading SSO Token/, "sso-expired"],
];

/** At most this much of a run's record is searched: its last part, when it wrote more. */
const MAX_REASON_BYTES = 2 * 1024 * 1024;

/**
 * The reason of a failed run, from the bytes of the record from `offset` to its end. A record
 * shorter than the offset was rotated when the run opened it, so its bytes start at 0.
 * `exit-code` when nothing matches. The text never leaves this function.
 */
export function reasonFromBytes(
  bytes: Uint8Array,
  offset: number | null,
  maxBytes: number = MAX_REASON_BYTES,
): DesktopSsmReason {
  if (offset === null) return "exit-code";
  let start = bytes.length < offset ? 0 : offset;
  if (bytes.length - start > maxBytes) start = bytes.length - maxBytes;
  if (bytes.length - start <= 0) return "exit-code";
  const text = new TextDecoder().decode(bytes.subarray(start));
  return LOG_PATTERNS.find(([pattern]) => pattern.test(text))?.[1] ?? "exit-code";
}

export interface Failure {
  readonly reason: DesktopSsmReason;
  readonly at: string;
  readonly exitCode: number | null;
  /** Set when the desktop itself dropped the tunnel because this session's credentials ended. */
  readonly session: DesktopSsmExpiredSession | null;
}

export interface CloudLookup {
  readonly cloud: DesktopSsmCloudLink;
  /** The linked session can be signed in from here (it is known and can sign in). */
  readonly loginPossible: boolean;
}

export interface Memo {
  readonly state: DesktopSsmConnectionState;
  readonly since: string | null;
}

export interface DeriveInput {
  readonly config: DesktopSsmConnectionConfig;
  readonly job: DesktopSsmJob | null;
  /** The job's processes are still alive (a canceled one may still be dying). */
  readonly jobAlive: boolean;
  readonly stoppedAt: string | null;
  readonly failure: Failure | null;
  /** The session a drop named has signed in again: that drop is no reason any more. */
  readonly failureRenewed: boolean;
  /**
   * The tunnel process this app owns, when it started and the session it started with (an edit
   * saved meanwhile applies on the next start). `end` is that session's end, when it has ended.
   */
  readonly tunnel: {
    readonly alive: boolean;
    readonly since: string | null;
    readonly sessionId: string | null;
    readonly end: DesktopSsmExpiredSession | null;
  };
  readonly ports: ReadonlyArray<DesktopSsmPortView>;
  readonly cloud: CloudLookup;
  readonly now: number;
  /** The state and since of the previous derivation. */
  readonly memo: Memo | null;
}

const RELOGIN_STATES: ReadonlyArray<DesktopSsmCloudState> = [
  "expired",
  "expiring",
  "never",
  "unknown",
];

/**
 * The tunnel answers: its process lives, the session it started with has not ended and, where it
 * forwards ports, one of them responds. A process on an ended session is about to be stopped.
 */
const answers = (i: DeriveInput): boolean =>
  i.tunnel.alive &&
  i.tunnel.end === null &&
  (i.ports.length === 0 || i.ports.some((p) => p.probe === "responding"));

/** The tunnel lives and every forwarded port closes at once: nothing answers over there. */
const silent = (i: DeriveInput): boolean =>
  i.tunnel.alive && i.ports.length > 0 && i.ports.every((p) => p.probe === "unanswered");

function stateOf(i: DeriveInput): DesktopSsmConnectionState {
  if (i.jobAlive && i.job?.state === "running")
    return i.job.kind === "stop" ? "stopping" : "starting";
  if (i.stoppedAt !== null) return "stopped";
  if (answers(i)) return "up";
  return i.failure === null ? "down" : "failing";
}

function sinceOf(i: DeriveInput, state: DesktopSsmConnectionState, nowIso: string): string | null {
  if (i.memo?.state === state) return i.memo.since;
  if (state === "up") return i.tunnel.since ?? nowIso;
  if (state === "stopped") return i.stoppedAt;
  if (state === "starting" || state === "stopping") return i.job?.startedAt ?? nowIso;
  if (state === "failing") return i.failure?.at ?? nowIso;
  return nowIso;
}

/** The reason of a connection that is down, in the order of the Console's closed list. */
function errorOf(i: DeriveInput, since: string | null, nowIso: string): DesktopSsmError | null {
  const at = since ?? nowIso;
  const expired = (session: DesktopSsmExpiredSession, when: string): DesktopSsmError => ({
    reason: "sso-expired",
    at: when,
    exitCode: null,
    holder: null,
    session,
  });
  const busy = i.ports.find((p) => p.probe === "busy");
  if (i.tunnel.end !== null) return expired(i.tunnel.end, at);
  const drop = i.failure?.session ?? null;
  if (drop !== null && !i.failureRenewed) return expired(drop, i.failure?.at ?? at);
  // A live tunnel belongs to the session it started with: the saved one says nothing about it.
  if (!i.tunnel.alive && i.cloud.cloud.state === "expired") {
    return expired({ sessionId: i.cloud.cloud.sessionId, expiredAt: i.cloud.cloud.expiresAt }, at);
  }
  if (busy !== undefined) {
    return { reason: "port-busy", at, exitCode: null, holder: busy.holder, session: null };
  }
  if (silent(i)) {
    return { reason: "core-not-answering", at, exitCode: null, holder: null, session: null };
  }
  if (i.failure === null || drop !== null) return null;
  return {
    reason: i.failure.reason,
    at: i.failure.at,
    exitCode: i.failure.exitCode,
    holder: null,
    session: null,
  };
}

/**
 * A stop, alone or the first step of a reconnect, ran out of time and its process still lives.
 * A tunnel whose session ended is State 24 whatever else is true of it: that reason wins on the
 * card and on the tray, so a stop that did not finish speaks only for a tunnel that has not ended.
 */
const stopFailed = (i: DeriveInput): boolean =>
  i.tunnel.alive &&
  i.tunnel.end === null &&
  !i.jobAlive &&
  i.job?.state === "timed-out" &&
  i.job.step === "stop";

function actionsOf(i: DeriveInput, state: DesktopSsmConnectionState) {
  const idle = !i.jobAlive;
  return {
    start: idle && state !== "up",
    // A tunnel whose process lives is stopped, whatever its ports answer.
    stop: idle && i.tunnel.alive,
    reconnect: idle && state !== "stopped",
    loginAndStart:
      idle &&
      state !== "up" &&
      i.cloud.loginPossible &&
      RELOGIN_STATES.includes(i.cloud.cloud.state),
  };
}

export function deriveConnection(i: DeriveInput): {
  readonly view: DesktopSsmConnectionView;
  readonly memo: Memo;
} {
  const nowIso = DateTime.formatIso(DateTime.makeUnsafe(i.now));
  const state = stateOf(i);
  const since = sinceOf(i, state, nowIso);
  const down = state === "down" || state === "failing";
  const view: DesktopSsmConnectionView = {
    config: i.config,
    state,
    since,
    ports: i.ports.map((p) => ({ ...p })),
    cloud: { ...i.cloud.cloud },
    lastError: down ? errorOf(i, since, nowIso) : null,
    actions: actionsOf(i, state),
    job: i.job === null ? null : { ...i.job, steps: [...i.job.steps] },
    tunnel: i.tunnel.alive
      ? {
          sessionId: i.tunnel.sessionId ?? i.config.sessionId,
          since: i.tunnel.since ?? nowIso,
          ended: i.tunnel.end !== null,
          stopFailed: stopFailed(i),
        }
      : null,
  };
  return { view, memo: { state, since } };
}
