import {
  isAwsSessionExpiring,
  type DesktopAwsState,
  type DesktopSsmCloudLink,
  type DesktopSsmState,
} from "@t3tools/contracts";

import type { AwsSessionTime, AwsSessionWord } from "./connectionsView";

export type AwsSessionReport =
  | "removed"
  | "unavailable"
  | "signing-in"
  | "expired"
  | "check-failed"
  | "signed-out"
  | "expiring"
  | "valid"
  | "not-checked";

export interface AwsSessionFacts {
  readonly reported: AwsSessionReport;
  readonly expiresAt: string | null;
  /** The CLI renews the token without a sign-in, so its end is neither an expiry nor a warning. */
  readonly refreshable?: boolean | undefined;
  /** When the latest run that said the login expired failed. */
  readonly loginFailedAtMs?: number | undefined;
  /** When a sign-in of the session last finished. */
  readonly signedInAtMs?: number | undefined;
}

export interface AwsSessionReading {
  readonly state: AwsSessionWord | "not-checked";
  readonly time: { readonly phrase: AwsSessionTime["phrase"]; readonly iso: string } | null;
}

/**
 * A run's "login expired" holds until a sign-in of the session finishes after it. The desktop drops
 * the error itself once a later probe reads the session valid; a sign-in seen here counts before that
 * push arrives.
 */
export const isLoginFailureLive = (
  failedAtMs: number | undefined,
  signedInAtMs: number | undefined,
): boolean => failedAtMs !== undefined && (signedInAtMs ?? -Infinity) <= failedAtMs;

/**
 * The one rule of the word and time an AWS session reads as, for the SSM card, its starting band and
 * the IAM Identity Center row. The first state that applies wins.
 */
export function readAwsSession(facts: AwsSessionFacts, nowMs: number): AwsSessionReading {
  const { reported, expiresAt } = facts;
  const refreshable = facts.refreshable === true;
  const endMs = expiresAt === null ? Number.NaN : Date.parse(expiresAt);
  const passed = endMs <= nowMs;
  const reading = (
    state: AwsSessionReading["state"],
    phrase: AwsSessionTime["phrase"],
  ): AwsSessionReading => ({
    state,
    time: expiresAt === null || Number.isNaN(endMs) ? null : { phrase, iso: expiresAt },
  });

  if (reported === "removed") return { state: "removed", time: null };
  if (reported === "unavailable" || reported === "signing-in") {
    return reading(reported, "last-known");
  }
  if (
    reported === "expired" ||
    (passed && !refreshable) ||
    isLoginFailureLive(facts.loginFailedAtMs, facts.signedInAtMs)
  ) {
    return reading("expired", passed ? "expired" : "last-known");
  }
  if (reported === "check-failed" || reported === "not-checked") {
    return reading(reported, "last-known");
  }
  if (reported === "signed-out") return { state: "none", time: null };
  const expiring =
    reported === "expiring" || (!refreshable && isAwsSessionExpiring(expiresAt, nowMs));
  return reading(expiring ? "expiring" : "valid", passed ? "last-known" : "expires");
}

const REPORT_OF_LINK: Record<DesktopSsmCloudLink["state"], AwsSessionReport> = {
  valid: "valid",
  expiring: "expiring",
  expired: "expired",
  never: "signed-out",
  unknown: "check-failed",
  "not-found": "removed",
  unavailable: "unavailable",
};

const isCliProblem = (problem: DesktopAwsState["problem"]): boolean =>
  problem === "cli-missing" || problem === "cli-unsupported";

/**
 * What the desktop's AWS state says of a session. The connection's link speaks only for a session
 * that state has no row for.
 */
export function desktopSessionFacts(
  sessionId: string,
  aws: DesktopAwsState | null,
  link: DesktopSsmCloudLink | null,
): Pick<AwsSessionFacts, "reported" | "expiresAt" | "refreshable"> {
  const entry = aws?.sessions.find((candidate) => candidate.id === sessionId);
  if (aws === null || entry === undefined) {
    return {
      reported: link === null ? "removed" : REPORT_OF_LINK[link.state],
      expiresAt: link?.expiresAt ?? null,
    };
  }
  const reported = ((): AwsSessionReport => {
    if (isCliProblem(aws.problem) || isCliProblem(entry.problem)) return "unavailable";
    if (aws.flow?.sessionId === sessionId || entry.status === "signing-in") return "signing-in";
    if (entry.status === "expired") return "expired";
    if (entry.problem === "unreachable") return "check-failed";
    return entry.status;
  })();
  return { reported, expiresAt: entry.expiresAt, refreshable: entry.refreshable };
}

/** By session, when the latest run of a tunnel failed on an expired login. */
export function loginFailuresOf(ssm: DesktopSsmState | null): ReadonlyMap<string, number> {
  const failures = new Map<string, number>();
  for (const view of [...(ssm?.connections ?? []), ...(ssm?.machines ?? [])]) {
    const error = view.lastError;
    if (error?.reason !== "sso-expired") continue;
    const sessionId = error.session?.sessionId ?? view.cloud?.sessionId;
    const atMs = Date.parse(error.at);
    if (sessionId === undefined || Number.isNaN(atMs)) continue;
    failures.set(sessionId, Math.max(atMs, failures.get(sessionId) ?? atMs));
  }
  return failures;
}

/** The sessions whose sign-in ended well between two states the desktop published. */
export function finishedSignIns(
  previous: DesktopAwsState,
  next: DesktopAwsState,
): ReadonlyArray<string> {
  const signingIn = (state: DesktopAwsState, sessionId: string) =>
    state.flow?.sessionId === sessionId ||
    state.sessions.some((entry) => entry.id === sessionId && entry.status === "signing-in");
  return next.sessions
    .filter(
      (entry) =>
        entry.status === "valid" &&
        entry.problem === null &&
        signingIn(previous, entry.id) &&
        !signingIn(next, entry.id),
    )
    .map((entry) => entry.id);
}
