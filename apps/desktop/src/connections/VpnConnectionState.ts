import type { DesktopVpnConnection, DesktopVpnReason } from "@t3tools/contracts";
import type { HelperStatusReport } from "./VpnHelperProtocol.ts";

const HELPER_REASONS: ReadonlySet<string> = new Set<DesktopVpnReason>([
  "auth_failed",
  "engine_fatal",
  "engine_exited",
  "management_timeout",
  "management_unavailable",
  "unauthorized",
  "invalid_profile",
  "busy",
  "not_running",
  "no_prompt",
  "invalid_answer",
  "engine_unavailable",
  "helper_replaced",
  "too_many_connections",
  "internal",
]);

// A code a newer helper sends, or one that is the app's own, is "unknown": the helper never
// picks what the screen says, and its diagnostic text is for the log only.
export function reasonForHelperCode(code: string | null): DesktopVpnReason {
  return code !== null && HELPER_REASONS.has(code) ? (code as DesktopVpnReason) : "unknown";
}

export interface ConnectionContext {
  readonly previous: DesktopVpnConnection;
  readonly now: string;
  /** The address read from the tunnel interface, when it could be. */
  readonly ip: string | null;
}

function connecting(previous: DesktopVpnConnection, now: string): DesktopVpnConnection {
  // The helper has no "reconnecting" state: a session that was up and goes back to connecting is one.
  // `since` is when the link dropped, so it is stamped on the way in and kept while reconnecting.
  if (previous.phase === "reconnecting") return previous;
  if (previous.phase === "connected") return { phase: "reconnecting", since: now };
  return { phase: "connecting" };
}

function connected(context: ConnectionContext): DesktopVpnConnection {
  const { previous } = context;
  if (previous.phase === "connected") {
    return { ...previous, ip: previous.ip ?? context.ip };
  }
  return { phase: "connected", ip: context.ip, since: context.now };
}

// The most of a challenge that reaches the renderer's state; the contract holds the same bound.
const MAX_PROMPT_CHALLENGE = 512;

function awaiting(report: HelperStatusReport): DesktopVpnConnection {
  const { prompt } = report;
  if (prompt === null) return { phase: "connecting" };
  if (report.federated && prompt.kind === "dynamic_challenge") return { phase: "awaiting-browser" };
  const challenge =
    prompt.challenge === null ? null : prompt.challenge.slice(0, MAX_PROMPT_CHALLENGE);
  return { phase: "awaiting-input", prompt: { ...prompt, challenge } };
}

// A federated profile has no password to get wrong: a refused answer is a refused sign-in.
function failureReason(report: HelperStatusReport): DesktopVpnReason {
  if (report.federated && report.failure === "auth_failed") return "sign_in_refused";
  return reasonForHelperCode(report.failure);
}

export function connectionFromReport(
  report: HelperStatusReport,
  context: ConnectionContext,
): DesktopVpnConnection {
  switch (report.state) {
    case "idle":
      return { phase: "disconnected" };
    case "starting":
    case "connecting":
      return connecting(context.previous, context.now);
    case "awaiting_input":
      return awaiting(report);
    case "connected":
      return connected(context);
    case "stopping":
      return { phase: "disconnecting" };
    case "failed":
      return { phase: "error", reason: failureReason(report) };
  }
}
