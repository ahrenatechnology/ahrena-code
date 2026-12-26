import type {
  DesktopSsmConnectionState,
  DesktopSsmError,
  DesktopSsmJob,
  DesktopSsmMachineSource,
  DesktopSsmMachineView,
  DesktopSsmPortView,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  failureError,
  needsLogin,
  type CloudLookup,
  type Failure,
  type Memo,
} from "./SsmConnectionState.ts";
import type { SsmPortOutcome } from "./SsmPortProbe.ts";
import type { SshForward } from "./SsmSshDetect.ts";

export interface MachineDeriveInput {
  readonly machine: {
    readonly id: string;
    readonly label: string;
    readonly source: DesktopSsmMachineSource;
    readonly port: number | null;
    /** What the ssh config forwards that port to on the far side; null when it does not say. */
    readonly remotePort: number | null;
    /** Every forward of the machine's ssh host, its own port's included. */
    readonly forwards: ReadonlyArray<SshForward>;
    readonly hasStop: boolean;
    readonly sourceUnreadable: boolean;
  };
  readonly job: DesktopSsmJob | null;
  readonly jobAlive: boolean;
  readonly stoppedAt: string | null;
  readonly failure: Failure | null;
  /** What a probe of the machine's port found, or null when it has no port or was not probed. */
  readonly probe: SsmPortOutcome | null;
  /** What probes of the other forwarded ports found. They report only: no state comes of them. */
  readonly forwardProbes: ReadonlyMap<number, SsmPortOutcome>;
  /** A machine without a port is believed up after a successful start, until a stop or a failure. */
  readonly assumedUp: boolean;
  readonly cloud: CloudLookup | null;
  readonly now: number;
  readonly memo: Memo | null;
}

const reachable = (i: MachineDeriveInput): boolean =>
  i.machine.port === null ? i.assumedUp : i.probe?.probe === "responding";

function stateOf(i: MachineDeriveInput): DesktopSsmConnectionState {
  if (i.jobAlive && i.job?.state === "running")
    return i.job.kind === "stop" ? "stopping" : "starting";
  if (i.stoppedAt !== null) return "stopped";
  if (reachable(i)) return "up";
  return i.failure === null ? "down" : "failing";
}

function sinceOf(i: MachineDeriveInput, state: DesktopSsmConnectionState, nowIso: string) {
  if (i.memo?.state === state) return i.memo.since;
  if (state === "stopped") return i.stoppedAt;
  if (state === "starting" || state === "stopping") return i.job?.startedAt ?? nowIso;
  if (state === "failing") return i.failure?.at ?? nowIso;
  return nowIso;
}

/** The reason of a machine that is down, in the order of the Console's closed list. */
function errorOf(
  i: MachineDeriveInput,
  since: string | null,
  nowIso: string,
): DesktopSsmError | null {
  const at = since ?? nowIso;
  const link = i.cloud?.cloud;
  if (link?.state === "expired") {
    return {
      reason: "sso-expired",
      at,
      exitCode: null,
      holder: null,
      session: { sessionId: link.sessionId, expiredAt: link.expiresAt },
    };
  }
  if (i.probe?.probe === "busy") {
    return { reason: "port-busy", at, exitCode: null, holder: i.probe.holder, session: null };
  }
  if (i.probe?.probe === "unanswered") {
    return { reason: "core-not-answering", at, exitCode: null, holder: null, session: null };
  }
  return i.failure === null ? null : failureError(i.failure, null);
}

/** The contract's bound on a machine's ports. */
const MAX_PORTS = 64;

const portView = (localPort: number, remotePort: number, outcome: SsmPortOutcome | null) => ({
  localPort,
  remotePort,
  label: null,
  probe: outcome?.probe ?? "outside",
  holder: outcome?.holder ?? null,
});

/** The machine's own port first, which a reader takes the reason's port from, then the others. */
function portsOf(i: MachineDeriveInput): ReadonlyArray<DesktopSsmPortView> {
  const { port, remotePort, forwards } = i.machine;
  const own = port === null ? [] : [portView(port, remotePort ?? port, i.probe)];
  const others = forwards
    .filter((forward) => forward.localPort !== port)
    .map((forward) =>
      portView(
        forward.localPort,
        forward.remotePort,
        i.forwardProbes.get(forward.localPort) ?? null,
      ),
    );
  return [...own, ...others].slice(0, MAX_PORTS);
}

export function deriveMachine(i: MachineDeriveInput): {
  readonly view: DesktopSsmMachineView;
  readonly memo: Memo;
} {
  const nowIso = DateTime.formatIso(DateTime.makeUnsafe(i.now));
  const state = stateOf(i);
  const since = sinceOf(i, state, nowIso);
  const down = state === "down" || state === "failing";
  const idle = !i.jobAlive;
  const lastError = down ? errorOf(i, since, nowIso) : null;
  const view: DesktopSsmMachineView = {
    id: i.machine.id,
    label: i.machine.label,
    source: i.machine.source,
    port: i.machine.port,
    state,
    since,
    ports: portsOf(i),
    cloud: i.cloud === null ? null : { ...i.cloud.cloud },
    lastError,
    actions: {
      start: idle && state !== "up",
      stop: idle && i.machine.hasStop && state === "up",
      reconnect: idle && state !== "stopped",
      loginAndStart: idle && state !== "up" && i.cloud !== null && needsLogin(i.cloud, lastError),
    },
    job: i.job === null ? null : { ...i.job, steps: [...i.job.steps] },
    sourceUnreadable: i.machine.sourceUnreadable,
  };
  return { view, memo: { state, since } };
}
