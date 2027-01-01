import type { DesktopSsmConnectionConfig, DesktopSsmPortView } from "@t3tools/contracts";

/** The server port before 0.15. Nothing listens on it after the update, and no alias bridges it. */
export const LEGACY_SERVER_PORT = 3773;
/** The server port from 0.15 on. */
export const SERVER_PORT = 3780;

/** What the host was found serving, by the server's own report or the SSH helper's look. */
export interface ServerPortEvidence {
  readonly servesMovedPort: boolean;
}

/** A forward that still targets the pre-0.15 port, and the port to point it at. */
export interface ServerPortMove {
  readonly localPort: number | null;
  readonly from: typeof LEGACY_SERVER_PORT;
  readonly to: typeof SERVER_PORT;
}

/** The forwards to 3773 whose far side refuses, on a host found serving 3780. */
export function serverPortMoves(
  ports: readonly DesktopSsmPortView[],
  evidence: ServerPortEvidence,
): readonly ServerPortMove[] {
  if (!evidence.servesMovedPort) return [];
  return ports
    .filter((port) => port.remotePort === LEGACY_SERVER_PORT && port.probe === "unanswered")
    .map((port) => ({ localPort: port.localPort, from: LEGACY_SERVER_PORT, to: SERVER_PORT }));
}

/**
 * The saved profile with its 3773 target moved to 3780, on a host found serving 3780. A 3773
 * forward beside one to 3780 is dropped. The same profile comes back when nothing changes.
 */
export function retargetMovedServerPort(
  config: DesktopSsmConnectionConfig,
  evidence: ServerPortEvidence,
): DesktopSsmConnectionConfig {
  if (!evidence.servesMovedPort) return config;
  if (config.kind === "port-forward") {
    return config.remotePort === LEGACY_SERVER_PORT
      ? { ...config, remotePort: SERVER_PORT }
      : config;
  }
  if (!config.forwards.some((forward) => forward.remotePort === LEGACY_SERVER_PORT)) return config;
  const forwardsMovedPort = config.forwards.some((forward) => forward.remotePort === SERVER_PORT);
  const forwards = config.forwards.flatMap((forward) => {
    if (forward.remotePort !== LEGACY_SERVER_PORT) return [forward];
    return forwardsMovedPort ? [] : [{ ...forward, remotePort: SERVER_PORT }];
  });
  return { ...config, forwards };
}
