import type { DesktopSsmReason } from "@t3tools/contracts";

/**
 * Why a machine connection failed, read from plain text: a tunnel run's record or any provider's
 * tool result. Pure, so the desktop and the web client read the same closed list.
 */
export type ConnectionFailure = "aws-login-expired" | "tunnel-down";

type FailureReason = Exclude<DesktopSsmReason, "exit-code" | "core-not-answering">;

/** The closed list of patterns searched in a failed run's text, in order. */
const PATTERNS: ReadonlyArray<readonly [RegExp, FailureReason]> = [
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

/** The first known cause the text names, or null when it names none. */
export function connectionFailureReason(
  text: string,
  exitCode: number | null = null,
): FailureReason | null {
  const known = PATTERNS.find(([pattern]) => pattern.test(text))?.[1];
  if (known !== undefined) return known;
  return exitCode === SSH_ERROR_EXIT && PROXY_LINE.test(text) ? "proxy-command-failed" : null;
}

/**
 * The reconnect a tool result calls for. Causes any ssh or git command also prints (an unknown
 * host, a refused key, a busy port) are not a dropped tunnel, so they classify as none.
 */
export function classifyConnectionFailure(
  text: string,
  exitCode: number | null = null,
): ConnectionFailure | null {
  const reason = connectionFailureReason(text, exitCode);
  if (reason === "sso-expired") return "aws-login-expired";
  if (reason === "proxy-command-failed" || reason === "ssm-agent-offline") return "tunnel-down";
  return null;
}
