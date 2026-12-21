import type { DesktopAwsState, DesktopSsmExpiredSession } from "@t3tools/contracts";

import type { CloudLookup } from "./SsmConnectionState.ts";

/**
 * The credentials of a session ended: the AWS CLI's session expired. The CLI renews the access
 * token it caches, so that token's `expiresAt` passing is not an end, and a signing-in or
 * signed-out session is not one either. Null for a session that is unknown or still good.
 */
export function endOf(aws: DesktopAwsState, sessionId: string): DesktopSsmExpiredSession | null {
  const entry = aws.sessions.find((candidate) => candidate.id === sessionId);
  return entry?.status === "expired" ? { sessionId, expiredAt: entry.expiresAt } : null;
}

/** The session holds a sign-in the CLI can use now. */
export function credentialsLive(aws: DesktopAwsState, sessionId: string): boolean {
  return aws.sessions.find((candidate) => candidate.id === sessionId)?.status === "valid";
}

export function cloudLookup(aws: DesktopAwsState, sessionId: string): CloudLookup {
  const entry = aws.sessions.find((candidate) => candidate.id === sessionId);
  const link = (state: CloudLookup["cloud"]["state"], expiresAt: string | null = null) =>
    ({ sessionId, state, expiresAt }) as const;
  if (entry === undefined) return { cloud: link("not-found"), loginPossible: false };
  if (entry.status === "valid")
    return { cloud: link("valid", entry.expiresAt), loginPossible: true };
  if (entry.status === "expired")
    return { cloud: link("expired", entry.expiresAt), loginPossible: true };
  if (entry.status === "signing-in")
    return { cloud: link("unknown", entry.expiresAt), loginPossible: true };
  // The CLI could not be asked, which is not the same as never having signed in.
  return {
    cloud: link(entry.problem === "unreachable" ? "unknown" : "never"),
    loginPossible: true,
  };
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
