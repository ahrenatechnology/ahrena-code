import type {
  DesktopSsmCloudState,
  DesktopSsmConnectionState,
  DesktopSsmError,
  DesktopSsmJob,
  DesktopSsmMachineSource,
  DesktopSsmMachineView,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type { CloudLookup, Failure, Memo } from "./SsmConnectionState.ts";
import type { SsmPortOutcome } from "./SsmPortProbe.ts";

export interface MachineDeriveInput {
  readonly machine: {
    readonly id: string;
    readonly label: string;
    readonly source: DesktopSsmMachineSource;
    readonly port: number | null;
    readonly hasStop: boolean;
    readonly sourceUnreadable: boolean;
  };
  readonly job: DesktopSsmJob | null;
  readonly jobAlive: boolean;
  readonly stoppedAt: string | null;
  readonly failure: Failure | null;
  /** What a probe of the machine's port found, or null when it has no port or was not probed. */
  readonly probe: SsmPortOutcome | null;
  /** A machine without a port is believed up after a successful start, until a stop or a failure. */
  readonly assumedUp: boolean;
  readonly cloud: CloudLookup | null;
  readonly now: number;
  readonly memo: Memo | null;
}

const RELOGIN_STATES: ReadonlyArray<DesktopSsmCloudState> = [
  "expired",
  "expiring",
  "never",
  "unknown",
];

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
  if (i.failure === null) return null;
  return {
    reason: i.failure.reason,
    at: i.failure.at,
    exitCode: i.failure.exitCode,
    holder: null,
    session: null,
  };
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
  const { port } = i.machine;
  const view: DesktopSsmMachineView = {
    id: i.machine.id,
    label: i.machine.label,
    source: i.machine.source,
    port,
    state,
    since,
    ports:
      port === null
        ? []
        : [
            {
              localPort: port,
              remotePort: port,
              label: null,
              probe: i.probe?.probe ?? "outside",
              holder: i.probe?.holder ?? null,
            },
          ],
    cloud: i.cloud === null ? null : { ...i.cloud.cloud },
    lastError: down ? errorOf(i, since, nowIso) : null,
    actions: {
      start: idle && state !== "up",
      stop: idle && i.machine.hasStop && state === "up",
      reconnect: idle && state !== "stopped",
      loginAndStart:
        idle &&
        state !== "up" &&
        i.cloud !== null &&
        i.cloud.loginPossible &&
        RELOGIN_STATES.includes(i.cloud.cloud.state),
    },
    job: i.job === null ? null : { ...i.job, steps: [...i.job.steps] },
    sourceUnreadable: i.machine.sourceUnreadable,
  };
  return { view, memo: { state, since } };
}
