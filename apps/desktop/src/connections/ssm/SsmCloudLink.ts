import {
  isAwsSessionExpiring,
  type DesktopAwsState,
  type DesktopSsmExpiredSession,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import type { DesktopAwsCloud } from "../../cloud/DesktopAwsCloud.ts";
import type { CloudLookup, Failure } from "./SsmConnectionState.ts";

const LOGIN_TIMEOUT = "300 seconds";

/**
 * The AWS CLI probe finds no sign-in it can use: `expired`, or `signed-out` (an `aws sso logout`
 * outside the app). `unreachable` is not an end: the probe did not run, even where the cached
 * token's end has passed and the session reads `expired`. That passing alone is not one either,
 * since the CLI renews it.
 */
export function endOf(aws: DesktopAwsState, sessionId: string): DesktopSsmExpiredSession | null {
  const entry = aws.sessions.find((candidate) => candidate.id === sessionId);
  if (entry === undefined) return null;
  const ended =
    (entry.status === "expired" || entry.status === "signed-out") &&
    entry.problem !== "unreachable";
  return ended ? { sessionId, expiredAt: entry.expiresAt } : null;
}

/** The session holds a sign-in the CLI can use now. */
export function credentialsLive(aws: DesktopAwsState, sessionId: string): boolean {
  return aws.sessions.find((candidate) => candidate.id === sessionId)?.status === "valid";
}

export function cloudLookup(aws: DesktopAwsState, sessionId: string, now: number): CloudLookup {
  const entry = aws.sessions.find((candidate) => candidate.id === sessionId);
  const link = (state: CloudLookup["cloud"]["state"], expiresAt: string | null = null) =>
    ({ sessionId, state, expiresAt }) as const;
  if (entry === undefined) return { cloud: link("not-found"), loginPossible: false };
  if (entry.status === "valid") {
    // A passed time is never shown beside a session that works: the CLI holds newer credentials.
    const ahead = entry.expiresAt !== null && Date.parse(entry.expiresAt) > now;
    const expiring = entry.refreshable !== true && isAwsSessionExpiring(entry.expiresAt, now);
    const state = expiring ? "expiring" : "valid";
    return {
      cloud: link(state, ahead ? entry.expiresAt : null),
      loginPossible: true,
      ...(entry.verifiedAt === undefined ? {} : { verifiedAt: entry.verifiedAt }),
    };
  }
  if (entry.status === "expired")
    return { cloud: link("expired", entry.expiresAt), loginPossible: true };
  if (entry.status === "signing-in")
    return { cloud: link("unknown", entry.expiresAt), loginPossible: true };
  // The CLI could not be asked, which is not the same as never having signed in.
  const cloud = entry.problem === "unreachable" ? link("unknown", entry.expiresAt) : link("never");
  return { cloud, loginPossible: true };
}

/**
 * A probe run after a command's or a tunnel's output reported an expired login found the sign-in
 * working: the person signed in elsewhere, so that output is no evidence any more. A failure that
 * names its session is a drop, which `credentialsLive` answers for.
 */
export function signedInSince(failure: Failure | null, lookup: CloudLookup | null): boolean {
  if (failure?.reason !== "sso-expired" || failure.session !== null) return false;
  const verifiedAt = lookup?.verifiedAt;
  return verifiedAt !== undefined && Date.parse(verifiedAt) > Date.parse(failure.at);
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

/**
 * The one way an app session is signed in and waited for: starts the app's AWS sign-in, then waits
 * for `states` (the cloud's own published states) to say it ended. A sign-in still open after five
 * minutes is cancelled and reads `timed-out`.
 */
export const signInAndWait = Effect.fn("SsmCloudLink.signInAndWait")(function* (
  cloud: DesktopAwsCloud["Service"],
  states: PubSub.PubSub<DesktopAwsState>,
  sessionId: string,
) {
  const wait = Effect.scoped(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(states);
      const first = signInVerdict(
        yield* cloud.control({ action: "sign-in", sessionId }),
        sessionId,
      );
      const verdict =
        first !== "pending"
          ? first
          : yield* Stream.fromSubscription(subscription).pipe(
              Stream.map((state) => signInVerdict(state, sessionId)),
              Stream.filter((next) => next !== "pending"),
              Stream.runHead,
              Effect.map(Option.getOrElse(() => "failed" as const)),
            );
      return verdict === "valid" ? ("valid" as const) : ("failed" as const);
    }),
  );
  return yield* wait.pipe(
    Effect.timeoutOrElse({
      duration: LOGIN_TIMEOUT,
      orElse: () =>
        cloud.control({ action: "cancel", sessionId }).pipe(Effect.as("timed-out" as const)),
    }),
  );
});
