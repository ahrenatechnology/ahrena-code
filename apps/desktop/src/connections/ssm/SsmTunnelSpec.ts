import type { DesktopSsmConnectionConfig } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";

import { proxyCommandOf } from "./proxy/SsmProxyLauncher.ts";

export interface SsmSessionPayload {
  readonly sessionId: string;
  readonly tokenValue: Redacted.Redacted<string>;
  readonly streamUrl: string;
}
export interface SsmSessionRequest {
  readonly documentName: string;
  readonly parameters: Readonly<Record<string, ReadonlyArray<string>>>;
}
export interface TunnelSpecInput {
  readonly config: DesktopSsmConnectionConfig;
  /** The free port the Mac side of a `port-forward` listens on; unused by `ssh-over-ssm`. */
  readonly localPort: number | null;
  /** A `port-forward` opens its session here; an `ssh-over-ssm` opens its own through the proxy. */
  readonly session: SsmSessionPayload | null;
  /** The stable `ssm-proxy` launcher an ssh `ProxyCommand` runs. */
  readonly proxyPath: string;
  readonly pluginPath: string;
  readonly sshPath: string;
  readonly knownHostsPath: string;
}
export interface TunnelSpec {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** Variables for the child, besides the credentials the provider adds. */
  readonly env: Readonly<Record<string, Redacted.Redacted<string> | string>>;
  readonly localPorts: ReadonlyArray<number>;
  /** `without-aws`: the child gets the app's environment minus every `AWS_*` variable. */
  readonly inheritEnv: "all" | "without-aws";
}

const endpointOf = (region: string) => `https://ssm.${region}.amazonaws.com`;

export function sessionRequest(
  config: DesktopSsmConnectionConfig,
  localPort: number | null,
): SsmSessionRequest {
  if (config.kind === "ssh-over-ssm") {
    return { documentName: "AWS-StartSSHSession", parameters: { portNumber: ["22"] } };
  }
  return {
    documentName: "AWS-StartPortForwardingSession",
    parameters: {
      portNumber: [String(config.remotePort)],
      localPortNumber: [String(localPort ?? 0)],
    },
  };
}

export interface PluginArgumentsInput {
  readonly session: {
    readonly SessionId: string;
    readonly TokenValue: string;
    readonly StreamUrl: string;
  };
  readonly region: string;
  readonly targetId: string;
  readonly documentName: string;
  readonly parameters: Readonly<Record<string, ReadonlyArray<string>>>;
}

/** The argv `session-manager-plugin` takes: the StartSession reply, then what asked for it. */
export function pluginArguments(input: PluginArgumentsInput): ReadonlyArray<string> {
  const params = JSON.stringify({
    Target: input.targetId,
    DocumentName: input.documentName,
    Parameters: input.parameters,
  });
  return [
    JSON.stringify(input.session),
    input.region,
    "StartSession",
    "",
    params,
    endpointOf(input.region),
  ];
}

export function buildTunnel(input: TunnelSpecInput): TunnelSpec {
  const { config, session } = input;
  if (config.kind === "port-forward") {
    if (session === null) throw new Error("A port-forward needs the session it opens.");
    const request = sessionRequest(config, input.localPort);
    return {
      command: input.pluginPath,
      args: pluginArguments({
        session: {
          SessionId: session.sessionId,
          TokenValue: Redacted.value(session.tokenValue),
          StreamUrl: session.streamUrl,
        },
        region: config.region,
        targetId: config.targetId,
        documentName: request.documentName,
        parameters: request.parameters,
      }),
      env: {},
      localPorts: input.localPort === null ? [] : [input.localPort],
      inheritEnv: "all",
    };
  }
  const identity =
    config.identityFile === undefined
      ? []
      : ["-i", config.identityFile, "-o", "IdentitiesOnly=yes"];
  const args = [
    "-N",
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "ConnectTimeout=30",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    `UserKnownHostsFile=${input.knownHostsPath}`,
    "-o",
    `ProxyCommand=${proxyCommandOf(input.proxyPath, config.sessionId, config.region)}`,
    ...identity,
    ...config.forwards.flatMap((forward) => [
      "-L",
      `127.0.0.1:${forward.localPort}:localhost:${forward.remotePort}`,
    ]),
    "-l",
    config.sshUser,
    config.targetId,
  ];
  return {
    command: input.sshPath,
    args,
    env: {},
    localPorts: config.forwards.map((forward) => forward.localPort),
    inheritEnv: "without-aws",
  };
}
