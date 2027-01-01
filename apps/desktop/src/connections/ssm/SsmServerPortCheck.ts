import type {
  DesktopSsmConnectionConfig,
  DesktopSsmPortView,
  DesktopSsmServerPortMove,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  LEGACY_SERVER_PORT,
  SERVER_PORT,
  type ServerPortEvidence,
  type ServerPortMove,
  retargetMovedServerPort,
  serverPortMoves,
} from "./SsmServerPortMove.ts";
import { runTunnelProcess } from "./SsmTunnelProcess.ts";
import type { TunnelSpec } from "./SsmTunnelSpec.ts";

/** What one look at a live tunnel found: no evidence while nothing asked for a look. */
export interface ServerPortCheck {
  readonly evidence: ServerPortEvidence | null;
  readonly moves: readonly ServerPortMove[];
}

/** The move the connection view shows: the first forward a look found on the old port, or none. */
export function serverPortMoveOf(check: ServerPortCheck | null): DesktopSsmServerPortMove | null {
  const [move] = check?.moves ?? [];
  return move === undefined ? null : { from: move.from, to: move.to };
}

/**
 * Looks at the host once when a forward to 3773 gets no answer: `probeMovedPort` says whether
 * 3780 answers on the host's loopback. Nothing is probed while every 3773 forward answers.
 */
export const checkServerPortMove = (
  ports: readonly DesktopSsmPortView[],
  probeMovedPort: Effect.Effect<boolean>,
): Effect.Effect<ServerPortCheck> =>
  ports.some((port) => port.remotePort === LEGACY_SERVER_PORT && port.probe === "unanswered")
    ? probeMovedPort.pipe(
        Effect.map((servesMovedPort) => {
          const evidence = { servesMovedPort };
          return { evidence, moves: serverPortMoves(ports, evidence) };
        }),
      )
    : Effect.succeed({ evidence: null, moves: [] });

/** The host's loopback check, run by the remote shell: exit 0 only when 3780 accepts a connection. */
const REMOTE_PROBE = `nc -z -w 3 127.0.0.1 ${SERVER_PORT} 2>/dev/null || bash -c 'exec 3<>/dev/tcp/127.0.0.1/${SERVER_PORT}' 2>/dev/null`;

/**
 * The tunnel's own ssh, options and proxy, run once with a command instead of its forwards: the
 * check rides the same SSH route as the tunnel and listens on nothing on either side.
 */
export function movedPortProbeSpec(tunnel: TunnelSpec): TunnelSpec {
  const args: string[] = [];
  for (let index = 0; index < tunnel.args.length; index += 1) {
    const arg = tunnel.args[index];
    if (arg === "-N") continue;
    if (arg === "-L") {
      index += 1;
      continue;
    }
    if (arg !== undefined) args.push(arg);
  }
  return { ...tunnel, args: [...args, "--", REMOTE_PROBE], localPorts: [] };
}

const PROBE_TIMEOUT = "20 seconds";

/** Runs the one-shot check as the tunnel runs; any failure to run it counts as 3780 not answering. */
export const runMovedPortProbe = (
  spec: TunnelSpec,
): Effect.Effect<boolean, never, ChildProcessSpawner.ChildProcessSpawner> =>
  runTunnelProcess({ spec, environment: {}, onOutput: () => undefined }).pipe(
    Effect.map((exitCode) => exitCode === 0),
    Effect.timeout(PROBE_TIMEOUT),
    Effect.orElseSucceed(() => false),
  );

/**
 * The saved connections with `id`'s profile moved to 3780, after a connect that succeeded on a
 * host found serving 3780. `null` when nothing changes, so nothing is written.
 */
export function savedWithMovedPort(
  saved: ReadonlyArray<DesktopSsmConnectionConfig>,
  id: string,
  evidence: ServerPortEvidence,
): ReadonlyArray<DesktopSsmConnectionConfig> | null {
  let changed = false;
  const next = saved.map((config) => {
    if (config.id !== id) return config;
    const moved = retargetMovedServerPort(config, evidence);
    changed = moved !== config;
    return moved;
  });
  return changed ? next : null;
}
