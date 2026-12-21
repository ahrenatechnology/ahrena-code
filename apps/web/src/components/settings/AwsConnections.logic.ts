import type {
  DesktopAwsFlow,
  DesktopAwsProblem,
  DesktopAwsSessionEntry,
  DesktopAwsState,
} from "@t3tools/contracts";

import { formatCountdown } from "./connectionsFormat.logic";
import type {
  AwsSectionView,
  AwsSessionState,
  AwsSessionView,
  AwsSignInErrorCause,
} from "./connectionsView";

export interface AwsViewContext {
  readonly nowMs: number;
  /** Formats an ISO instant as the time of day the person reads (`22:02`). */
  readonly formatTime: (iso: string) => string;
}

/** The problems that read as a failed sign-in, on a signed-out or an expired session; the rest are not shown on the row. */
const ERROR_CAUSE: Partial<Record<DesktopAwsProblem, AwsSignInErrorCause>> = {
  expired: "code-expired",
  failed: "failed",
  unreachable: "network",
};

const errorCauseOf = (entry: DesktopAwsSessionEntry): AwsSignInErrorCause | undefined =>
  entry.problem === null ? undefined : ERROR_CAUSE[entry.problem];

function flowState(
  flow: DesktopAwsFlow | null,
  sessionId: string,
  context: AwsViewContext,
): AwsSessionState {
  const waiting: AwsSessionState = { kind: "signing-in", userCode: null, codeRemaining: "" };
  if (flow === null || flow.sessionId !== sessionId || flow.deviceCode === null) return waiting;
  // An expiry that cannot be read is treated as already past: the person is told to sign in again.
  const expiresAtMs = Date.parse(flow.deviceCode.expiresAt);
  const remainingSeconds = Number.isNaN(expiresAtMs)
    ? 0
    : Math.floor((expiresAtMs - context.nowMs) / 1000);
  return {
    kind: "signing-in",
    userCode: flow.deviceCode.userCode,
    codeRemaining: formatCountdown(remainingSeconds),
  };
}

function stateOf(
  entry: DesktopAwsSessionEntry,
  flow: DesktopAwsFlow | null,
  context: AwsViewContext,
): AwsSessionState {
  switch (entry.status) {
    case "signing-in":
      return flowState(flow, entry.id, context);
    case "valid":
      return { kind: "valid" };
    case "expired": {
      const cause = errorCauseOf(entry);
      return cause === undefined
        ? {
            kind: "expired",
            expiredAtTime: entry.expiresAt === null ? "" : context.formatTime(entry.expiresAt),
          }
        : { kind: "error", cause };
    }
    case "signed-out": {
      const cause = errorCauseOf(entry);
      return cause === undefined ? { kind: "no-session" } : { kind: "error", cause };
    }
  }
}

function sessionView(
  entry: DesktopAwsSessionEntry,
  flow: DesktopAwsFlow | null,
  context: AwsViewContext,
): AwsSessionView {
  const active = entry.activeProfile;
  return {
    name: entry.id,
    startUrl: entry.setup.startUrl,
    region: entry.setup.region,
    state: stateOf(entry, flow, context),
    account: active === null ? null : { name: active.accountId, role: active.roleName },
  };
}

/** Maps what the desktop publishes into what the AWS section draws; `null` while it is disabled. */
export function mapAwsState(
  state: DesktopAwsState,
  context: AwsViewContext,
): AwsSectionView | null {
  if (state.status === "disabled") return null;
  return {
    sessions: state.sessions.map((entry) => sessionView(entry, state.flow, context)),
    outOfScope: state.outOfScope,
  };
}
