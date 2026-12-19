import type { DesktopSsmConnectionConfig } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";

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
  readonly session: SsmSessionPayload;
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
}

const PROXY_COMMAND =
  'exec "$AHRENA_SSM_PLUGIN" "$AHRENA_SSM_SESSION" "$AHRENA_SSM_REGION" StartSession "" "$AHRENA_SSM_PARAMS" "$AHRENA_SSM_ENDPOINT"';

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

function parametersJson(config: DesktopSsmConnectionConfig, localPort: number | null): string {
  const request = sessionRequest(config, localPort);
  return JSON.stringify({
    Target: config.targetId,
    DocumentName: request.documentName,
    Parameters: request.parameters,
  });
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
  const params = parametersJson(config, input.localPort);
  const endpoint = endpointOf(config.region);
  if (config.kind === "port-forward") {
    const response = JSON.stringify({
      SessionId: session.sessionId,
      TokenValue: Redacted.value(session.tokenValue),
      StreamUrl: session.streamUrl,
    });
    return {
      command: input.pluginPath,
      args: [response, config.region, "StartSession", "", params, endpoint],
      env: {},
      localPorts: input.localPort === null ? [] : [input.localPort],
    };
  }
  const response = Redacted.make(
    JSON.stringify({
      SessionId: session.sessionId,
      TokenValue: Redacted.value(session.tokenValue),
      StreamUrl: session.streamUrl,
    }),
  );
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
    `ProxyCommand=${PROXY_COMMAND}`,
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
    env: {
      AHRENA_SSM_PLUGIN: input.pluginPath,
      AHRENA_SSM_SESSION: response,
      AHRENA_SSM_REGION: config.region,
      AHRENA_SSM_PARAMS: params,
      AHRENA_SSM_ENDPOINT: endpoint,
    },
    localPorts: config.forwards.map((forward) => forward.localPort),
  };
}
