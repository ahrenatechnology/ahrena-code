import {
  isAwsSessionExpiring,
  type DesktopSsmCloudLink,
  type DesktopSsmConnectionState,
  type DesktopSsmState,
} from "@t3tools/contracts";
import {
  classifyConnectionFailure,
  type ConnectionFailure,
} from "@t3tools/shared/connectionFailure";

/** The fields of a provider-neutral tool turn item the classifier reads. */
export type ReconnectToolItem =
  | {
      readonly id: string;
      readonly type: "command_execution";
      readonly output?: string | undefined;
      readonly exitCode?: number | undefined;
    }
  | { readonly id: string; readonly type: "dynamic_tool"; readonly output?: unknown };

export interface ToolConnectionFailure {
  readonly itemId: string;
  readonly kind: ConnectionFailure;
}

/** Only the tail of a long output is read: the error that ended a command is at its end. */
const MAX_TEXT = 8_000;

const textOf = (output: unknown): string => {
  if (output === undefined || output === null) return "";
  if (typeof output === "string") return output.slice(-MAX_TEXT);
  try {
    return (JSON.stringify(output) ?? "").slice(-MAX_TEXT);
  } catch {
    return "";
  }
};

/**
 * The connection failure the thread's last tool result names, or null. Only the last tool
 * result counts: a later one that worked means the agent got past it.
 */
export function latestToolConnectionFailure(
  items: ReadonlyArray<ReconnectToolItem>,
): ToolConnectionFailure | null {
  const last = items.at(-1);
  if (last === undefined) return null;
  const kind =
    last.type === "command_execution"
      ? classifyConnectionFailure(textOf(last.output), last.exitCode ?? null)
      : classifyConnectionFailure(textOf(last.output));
  return kind === null ? null : { itemId: last.id, kind };
}

/** The SSM connection or machine a thread's environment is reached through. */
export interface SsmEnvironmentLink {
  readonly id: string;
  readonly label: string;
  readonly state: DesktopSsmConnectionState;
  readonly cloud: DesktopSsmCloudLink | null;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

const loopbackPort = (httpBaseUrl: string): number | null => {
  try {
    const url = new URL(httpBaseUrl);
    if (!LOOPBACK.has(url.hostname)) return null;
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    return Number.isInteger(port) ? port : null;
  } catch {
    return null;
  }
};

/**
 * An environment is bound to the tunnel whose Mac-side port its loopback URL uses: that is how
 * a remote machine reached over SSM appears to this client. Any other URL binds nothing.
 */
export function ssmLinkForEnvironment(
  state: DesktopSsmState | null,
  httpBaseUrl: string | null,
): SsmEnvironmentLink | null {
  if (state === null || httpBaseUrl === null) return null;
  const port = loopbackPort(httpBaseUrl);
  if (port === null) return null;
  const connection = state.connections.find((entry) =>
    entry.ports.some((forward) => forward.localPort === port),
  );
  if (connection !== undefined) {
    return {
      id: connection.config.id,
      label: connection.config.label,
      state: connection.state,
      cloud: connection.cloud,
    };
  }
  const machine = state.machines?.find(
    (entry) => entry.port === port || entry.ports.some((forward) => forward.localPort === port),
  );
  return machine === undefined
    ? null
    : { id: machine.id, label: machine.label, state: machine.state, cloud: machine.cloud };
}

export interface ThreadReconnectNeed {
  readonly kind: ConnectionFailure;
  /** `session` is the desktop's own reading; `tool-result` is an agent's failed call. */
  readonly source: "session" | "tool-result";
  readonly connectionId: string | null;
  readonly sessionId: string | null;
  readonly failureId: string | null;
}

const awsNeedsSignIn = (cloud: DesktopSsmCloudLink | null, nowMs: number): boolean =>
  cloud !== null &&
  (cloud.state === "expired" ||
    cloud.state === "expiring" ||
    isAwsSessionExpiring(cloud.expiresAt, nowMs));

/**
 * The card a thread shows now. A bound tunnel's live reading is the whole answer: once its
 * session is valid and it is up, no card shows. An unbound thread goes by its last tool result.
 */
export function threadReconnectNeed(input: {
  readonly failure: ToolConnectionFailure | null;
  readonly link: SsmEnvironmentLink | null;
  readonly nowMs: number;
}): ThreadReconnectNeed | null {
  const { failure, link, nowMs } = input;
  const failureId = failure?.itemId ?? null;
  if (link !== null) {
    const bound = { connectionId: link.id, sessionId: link.cloud?.sessionId ?? null, failureId };
    if (awsNeedsSignIn(link.cloud, nowMs)) {
      return { kind: "aws-login-expired", source: "session", ...bound };
    }
    if (link.state === "down" || link.state === "failing") {
      return { kind: "tunnel-down", source: "session", ...bound };
    }
    return null;
  }
  return failure === null
    ? null
    : { kind: failure.kind, source: "tool-result", connectionId: null, sessionId: null, failureId };
}
