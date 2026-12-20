import type { DesktopAwsState, DesktopSsmExpiredSession } from "@t3tools/contracts";

import type { CloudLookup } from "./SsmConnectionState.ts";

/** A valid session this close to its end, or closer, counts as expiring: sign in again before it drops. */
const EXPIRING_WITHIN_MS = 15 * 60 * 1000;

const instantOf = (iso: string | null): number => (iso === null ? Number.NaN : Date.parse(iso));

/**
 * The credentials of a session ended: it says so, or its expiry has passed by the wall clock
 * (a status read earlier can still say `valid`; the old credentials of a session that is signing
 * in again are as dead as an expired one). Null for a session that is unknown, signed out or
 * still good.
 */
export function endOf(
  aws: DesktopAwsState,
  sessionId: string,
  now: number,
): DesktopSsmExpiredSession | null {
  const entry = aws.sessions.find((candidate) => candidate.id === sessionId);
  if (entry === undefined || entry.status === "signed-out") return null;
  const ended = entry.status === "expired" || instantOf(entry.expiresAt) <= now;
  return ended ? { sessionId, expiredAt: entry.expiresAt } : null;
}

/** The session holds credentials that are good now: signed in, and not past its expiry. */
export function credentialsLive(aws: DesktopAwsState, sessionId: string, now: number): boolean {
  const entry = aws.sessions.find((candidate) => candidate.id === sessionId);
  return entry?.status === "valid" && instantOf(entry.expiresAt) > now;
}

export function cloudLookup(aws: DesktopAwsState, sessionId: string, now: number): CloudLookup {
  const entry = aws.sessions.find((candidate) => candidate.id === sessionId);
  const link = (state: CloudLookup["cloud"]["state"], expiresAt: string | null = null) =>
    ({ sessionId, state, expiresAt }) as const;
  if (entry === undefined) return { cloud: link("not-found"), loginPossible: false };
  if (entry.status === "storage-unavailable")
    return { cloud: link("unavailable"), loginPossible: false };
  if (entry.status === "signed-out") return { cloud: link("never"), loginPossible: true };
  if (entry.status === "expired")
    return { cloud: link("expired", entry.expiresAt), loginPossible: true };
  if (entry.status === "signing-in")
    return { cloud: link("unknown", entry.expiresAt), loginPossible: true };
  const endsAt = instantOf(entry.expiresAt);
  if (endsAt <= now) return { cloud: link("expired", entry.expiresAt), loginPossible: true };
  const expiring = Number.isNaN(endsAt) || endsAt - now <= EXPIRING_WITHIN_MS;
  return { cloud: link(expiring ? "expiring" : "valid", entry.expiresAt), loginPossible: true };
}

/**
 * What the session's sign-in has come to: finished (`valid`), still waiting on the person
 * (`pending`), or over without a session (`failed`: cancelled, denied, or gone).
 */
export function signInVerdict(
  aws: DesktopAwsState,
  sessionId: string,
): "valid" | "pending" | "failed" {
  if (aws.flow?.sessionId === sessionId) return "pending";
  const entry = aws.sessions.find((candidate) => candidate.id === sessionId);
  if (entry?.status === "valid") return "valid";
  return entry?.status === "signing-in" ? "pending" : "failed";
}
