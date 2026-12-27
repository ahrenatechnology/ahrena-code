import { DESKTOP_SSM_OUTPUT_LINE_LENGTH, DESKTOP_SSM_OUTPUT_TAIL_LINES } from "@t3tools/contracts";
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
const LOG_PATTERNS: ReadonlyArray<readonly [RegExp, DesktopSsmReason]> = [
  [/TargetNotConnected/, "ssm-agent-offline"],
  [/Could not resolve hostname/, "host-unknown"],
  [/Permission denied \(publickey/, "key-refused"],
  [/Address already in use/, "port-busy"],
  [/Token has expired|Error loading SSO Token/, "sso-expired"],
  // What the person's own ProxyCommand script writes, in pt-BR, when its AWS login did not happen.
  [/SSO expirado|login SSO nao concluido|SSO continua invalido/, "sso-expired"],
  // What ssh writes when its ProxyCommand ends before the handshake.
  [/kex_exchange_identification|Connection closed by UNKNOWN/, "proxy-command-failed"],
];

/** A line naming the proxy is a cause only beside ssh's own exit 255. */
const PROXY_LINE = /ProxyCommand|proxy/i;
const SSH_ERROR_EXIT = 255;

/** At most this much of a run's record is searched: its last part, when it wrote more. */
const MAX_REASON_BYTES = 2 * 1024 * 1024;

const recordText = (bytes: Uint8Array, offset: number, maxBytes: number): string => {
  let start = bytes.length < offset ? 0 : offset;
  if (bytes.length - start > maxBytes) start = bytes.length - maxBytes;
  return new TextDecoder().decode(bytes.subarray(start));
};

/**
 * The reason of a failed run, from the bytes of the record from `offset` to its end. A record
 * shorter than the offset was rotated when the run opened it, so its bytes start at 0.
 * `exit-code` when nothing matches.
 */
export function reasonFromBytes(
  bytes: Uint8Array,
  offset: number | null,
  exitCode: number | null = null,
  maxBytes: number = MAX_REASON_BYTES,
): DesktopSsmReason {
  if (offset === null) return "exit-code";
  const text = recordText(bytes, offset, maxBytes);
  const known = LOG_PATTERNS.find(([pattern]) => pattern.test(text))?.[1];
  if (known !== undefined) return known;
  return exitCode === SSH_ERROR_EXIT && PROXY_LINE.test(text)
    ? "proxy-command-failed"
    : "exit-code";
}

const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|.)/g;

/** Each shape that could identify an account, a machine or a person, or carry a credential. */
const REDACTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  // A shell's trace of an assignment: the value is whatever the person's script holds.
  [/\b(AWS_PROFILE=)(?:"[^"]*"|'[^']*'|\S+)/g, "$1<profile>"],
  [/\b([A-Z_][A-Z0-9_]*=)(?!<profile>)(?:"[^"]*"|'[^']*'|\S+)/g, "$1<value>"],
  [/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>"],
  [/\barn:[^\s"']+/g, "<arn>"],
  // An SSM session id starts with the signed-in user's name.
  [/(session ?id:?\s*)[^\s<]\S*/gi, "$1<session>"],
  [/\b(?:AKIA|ASIA|AROA|AIDA)[A-Z0-9]{12,}/g, "<access-key>"],
  [/\b((?:password|passwd|secret|token)\s*[=:]\s*)[^\s<]\S*/gi, "$1<token>"],
  [/[^\s@'"(<]+@[^\s'":)>]+/g, "<address>"],
  // ssh's own messages name a host the desktop may not know, such as a jump host.
  // An IPv6 literal is left whole for its own pattern: cut at its first colon, the rest would stay.
  [
    /((?:resolve hostname|authenticat(?:ed|ing) to|connect to host|connecting to|forwarded to remote address|port \d+ (?:forwarding to|for)|local forward \S+ ->)\s+)(?!<|[0-9a-f]{0,4}:[0-9a-f]{0,4}:)[^\s:]+/gi,
    "$1<host>",
  ],
  // The login `ssh -v` authenticates as.
  [/(\bas\s+')[^'<]+(?=')/g, "$1<user>"],
  [/(--profile(?:=|\s+)["']?)[^\s'"<]+/g, "$1<profile>"],
  [/(\bprofile \()[^)<]+(?=\))/g, "$1<profile>"],
  // Full or compressed, with a zone or an IPv4 tail; a clock time has neither shape.
  [
    /(?<![\w:.])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:(?:[0-9a-f]{1,4}:){0,6}(?:(?:\d{1,3}\.){3}\d{1,3}|[0-9a-f]{1,4}))?)(?:%[\w.-]+)?(?!\w|:[0-9a-f:])/gi,
    "<ip>",
  ],
  // AWS's private host name carries the private IPv4 address.
  [/\bip-(?:\d{1,3}-){3}\d{1,3}(?:\.[\w-]+)*/g, "<host>"],
  // Any dotted name ending in letters. A file name has the same shape and is hidden with it.
  [/(?<![\w-])(?:[\w-]+\.)+[a-z]{2,63}(?![\w-])/gi, "<host>"],
  [/\bm?i-[0-9a-f]{8,17}\b/g, "<target>"],
  [/(?<!\d)\d{12}(?!\d)/g, "<account>"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<ip>"],
  [/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/g, "<code>"],
  [/(?:\/Users|\/home)\/[^/\s'":]+/g, "~"],
  // A long run with no slash, or one mixing cases and digits as base64 does; a plain path is neither.
  [
    /(?=[A-Za-z0-9+/=_-]{32})(?:[A-Za-z0-9+=_-]{32,}|(?=[A-Za-z0-9+/=_-]*\d)(?=[A-Za-z0-9+/=_-]*[a-z])(?=[A-Za-z0-9+/=_-]*[A-Z])[A-Za-z0-9+/=_-]{32,})[A-Za-z0-9+/=_-]*/g,
    "<token>",
  ],
];

/** A line is cut here, at a word's end, before the patterns run: they are quadratic on one huge word. */
const MAX_SCANNED_LINE = 2_000;

const scanned = (line: string): string =>
  line.length <= MAX_SCANNED_LINE
    ? line
    : line.slice(0, MAX_SCANNED_LINE).replace(/(\s)\S*$/, "$1");

/**
 * Names this Mac's own configuration holds, which no shape tells apart from a word: the ssh
 * config's names for a machine's host, and the AWS profiles and sessions.
 */
export interface LocalNames {
  readonly hosts: ReadonlyArray<string>;
  readonly profiles: ReadonlyArray<string>;
}

const NO_NAMES: LocalNames = { hosts: [], profiles: [] };

/** Each name as a whole word, the longest first so a name inside another cannot split it. */
const namePattern = (
  names: ReadonlyArray<string>,
  to: string,
): Array<readonly [RegExp, string]> => {
  const sources = names
    .filter((name) => name.length > 1)
    .toSorted((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (sources.length === 0) return [];
  return [[new RegExp(`(?<![\\w<-])(?:${sources.join("|")})(?![\\w-])`, "gi"), to]];
};

const cleanLine = (line: string, redactions: typeof REDACTIONS): string =>
  redactions
    .reduce(
      (text, [pattern, replacement]) => text.replace(pattern, replacement),
      scanned(line)
        .replace(ANSI, "")
        .replace(/[\s\p{Cc}\p{Cf}]+/gu, " "),
    )
    .trim()
    .slice(0, DESKTOP_SSM_OUTPUT_LINE_LENGTH);

/**
 * The last lines of a run that matched no known cause, or only the proxy heuristic, the only part of a record that leaves the
 * desktop: each redacted before it is cut, so a cut cannot leave half an identifier unrecognized.
 */
export function outputTail(
  bytes: Uint8Array,
  offset: number,
  names: LocalNames = NO_NAMES,
): ReadonlyArray<string> {
  // The shapes run first: a name replaced inside an address would break its pattern.
  const redactions = [
    ...REDACTIONS,
    ...namePattern(names.hosts, "<host>"),
    ...namePattern(names.profiles, "<profile>"),
  ];
  return (
    recordText(bytes, offset, MAX_REASON_BYTES)
      .split(/[\r\n]+/)
      .filter((line) => line.trim() !== "")
      // Only the end is cleaned, with room for lines that hold nothing but control sequences.
      .slice(-4 * DESKTOP_SSM_OUTPUT_TAIL_LINES)
      .map((line) => cleanLine(line, redactions))
      .filter((line) => line !== "")
      .slice(-DESKTOP_SSM_OUTPUT_TAIL_LINES)
  );
}

export interface Failure {
  readonly reason: DesktopSsmReason;
  readonly at: string;
  readonly exitCode: number | null;
  /** Set when the desktop itself dropped the tunnel because this session's credentials ended. */
  readonly session: DesktopSsmExpiredSession | null;
  /** Kept only for a run whose reason `keepsTail`. */
  readonly outputTail?: ReadonlyArray<string>;
}

export interface CloudLookup {
  readonly cloud: DesktopSsmCloudLink;
  /** The linked session can be signed in from here (it is known and can sign in). */
  readonly loginPossible: boolean;
  /** When the probe that found the sign-in working was run; absent when none did. */
  readonly verifiedAt?: string;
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
  return failureError(i.failure, null);
}

/** A reason no line of the output settles: none matched, or only the proxy heuristic may have. */
export const keepsTail = (reason: DesktopSsmReason): boolean =>
  reason === "exit-code" || reason === "proxy-command-failed";

/** A run's failure as the view carries it: the output's tail only when its reason keeps one. */
export const failureError = (failure: Failure, holder: string | null): DesktopSsmError => ({
  reason: failure.reason,
  at: failure.at,
  exitCode: failure.exitCode,
  holder,
  session: null,
  ...(keepsTail(failure.reason) && failure.outputTail?.length
    ? { outputTail: failure.outputTail }
    : {}),
});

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

/** The link needs a login, or the failed run's own output said so. */
export const needsLogin = (cloud: CloudLookup, error: DesktopSsmError | null): boolean =>
  cloud.loginPossible &&
  (RELOGIN_STATES.includes(cloud.cloud.state) || error?.reason === "sso-expired");

function actionsOf(
  i: DeriveInput,
  state: DesktopSsmConnectionState,
  error: DesktopSsmError | null,
) {
  const idle = !i.jobAlive;
  return {
    start: idle && state !== "up",
    // A tunnel whose process lives is stopped, whatever its ports answer.
    stop: idle && i.tunnel.alive,
    reconnect: idle && state !== "stopped",
    loginAndStart: idle && state !== "up" && needsLogin(i.cloud, error),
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
  const lastError = down ? errorOf(i, since, nowIso) : null;
  const view: DesktopSsmConnectionView = {
    config: i.config,
    state,
    since,
    ports: i.ports.map((p) => ({ ...p })),
    cloud: { ...i.cloud.cloud },
    lastError,
    actions: actionsOf(i, state, lastError),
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
