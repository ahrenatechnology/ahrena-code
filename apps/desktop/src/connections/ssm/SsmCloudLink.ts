import type { DesktopAwsState } from "@t3tools/contracts";

import type { CloudLookup } from "./SsmConnectionState.ts";

/** A valid session this close to its end counts as expiring: sign in again before it drops. */
const EXPIRING_WITHIN_MS = 10 * 60 * 1000;

export function cloudLookup(aws: DesktopAwsState, sessionId: string, now: number): CloudLookup {
  const entry = aws.sessions.find((candidate) => candidate.id === sessionId);
  const link = (state: CloudLookup["cloud"]["state"], expiresAt: string | null = null) =>
    ({ sessionId, state, expiresAt }) as const;
  if (entry === undefined) return { cloud: link("not-found"), loginPossible: false };
  if (entry.status === "storage-unavailable")
    return { cloud: link("unavailable"), loginPossible: false };
  if (entry.status === "signed-out") return { cloud: link("never"), loginPossible: true };
  if (entry.status === "expired") return { cloud: link("expired"), loginPossible: true };
  if (entry.status === "signing-in") return { cloud: link("unknown"), loginPossible: true };
  const endsAt = entry.expiresAt === null ? Number.NaN : Date.parse(entry.expiresAt);
  const expiring = Number.isNaN(endsAt) || endsAt - now < EXPIRING_WITHIN_MS;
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
