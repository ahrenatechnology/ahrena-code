import type {
  DesktopAwsSessionEntry,
  DesktopAwsState,
  EnvironmentId,
  MachineAwsLogin,
  MachineAwsMachine,
  MachineAwsRow,
} from "@t3tools/contracts";
import { aggregateMachineAwsSessions } from "@t3tools/client-runtime/state/machine-aws";
import { acceptVerificationUri, type AwsConnectorView } from "@t3tools/shared/machineAws";

import { formatCountdown } from "./connectionsFormat.logic";
import type {
  MachineAwsAccount,
  MachineAwsEntry,
  MachineAwsSessionsView,
  MachineAwsSignInOutcome,
} from "./MachineAwsSessions";

/** What one environment's `sessions` query is doing, as the data seam reports it. */
export type MachineAwsRead =
  | { readonly status: "loading" }
  | { readonly status: "unreadable" }
  | { readonly status: "ready"; readonly connector: AwsConnectorView };

export interface MachineAwsEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** The server the desktop itself hosts: its sessions are the Mac's, so it has no entry of its own. */
  readonly isLocal: boolean;
  readonly read: MachineAwsRead;
}

/** A sign-in this screen started on an environment; `login` is null until the start answer is in. */
export interface MachineAwsRun {
  readonly login: MachineAwsLogin | null;
}

export interface MachineAwsViewInput {
  readonly local: DesktopAwsState | null;
  readonly environments: ReadonlyArray<MachineAwsEnvironment>;
  readonly runs: ReadonlyMap<string, MachineAwsRun>;
  readonly outcomes: ReadonlyMap<string, MachineAwsSignInOutcome>;
  /** The rows whose wait dropped: drawn as not running, whatever the last read says. */
  readonly dropped?: ReadonlySet<string>;
  readonly nowMs: number;
  /** Formats an ISO instant as the time of day the person reads (`22:02`). */
  readonly formatTime: (iso: string) => string;
}

type SessionEntry = Extract<MachineAwsEntry, { readonly kind: "session" }>;
const STATE_OF_ROW: Record<MachineAwsRow["state"], SessionEntry["state"]> = {
  valid: "valid",
  expiring: "expiring",
  expired: "expired",
  never: "none",
  unknown: "not-checked",
};

const timeOf = (row: MachineAwsRow, atTime: string): SessionEntry["time"] => {
  if (atTime === "") return null;
  if (row.state === "expired") return { phrase: "expired", atTime };
  return { phrase: row.signingIn || row.state === "unknown" ? "last-known" : "expires", atTime };
};
type MachineGroup = MachineAwsSessionsView["outOfScope"][number];

/** The one line a row is known by across renders: its machine and its session. */
export function machineAwsKey(machine: MachineAwsMachine, session: string): string {
  return `${machine.environmentId ?? "local"}/${session}`;
}

const LOCAL_MACHINE: MachineAwsMachine = { kind: "local", environmentId: null, label: null };

/** A desktop problem that reads as a sign-in that did not finish; the rest are told elsewhere. */
const MAC_OUTCOME: Partial<
  Record<NonNullable<DesktopAwsSessionEntry["problem"]>, MachineAwsSignInOutcome>
> = {
  failed: "failed",
  unreachable: "failed",
  expired: "timed-out",
};

const macOutcome = (entry: DesktopAwsSessionEntry | undefined): MachineAwsSignInOutcome | null =>
  entry === undefined || entry.problem === null || entry.status === "valid"
    ? null
    : (MAC_OUTCOME[entry.problem] ?? null);

const hasCliProblem = (state: DesktopAwsState): boolean =>
  state.problem === "cli-missing" || state.problem === "cli-unsupported";

const remainingOf = (code: MachineAwsRow["deviceCode"], nowMs: number): string => {
  if (code === null) return "";
  const expiresAtMs = Date.parse(code.expiresAt);
  // An expiry that cannot be read counts as run out: the person is told to sign in again.
  return formatCountdown(Number.isNaN(expiresAtMs) ? 0 : (expiresAtMs - nowMs) / 1000);
};

/** The login with its code dropped unless the link is an AWS https one. */
const withAcceptedCode = (login: MachineAwsLogin): MachineAwsLogin =>
  login.deviceCode !== null && acceptVerificationUri(login.deviceCode.verificationUri) === null
    ? { ...login, deviceCode: null }
    : login;

function sessionEntry(
  input: MachineAwsViewInput,
  row: MachineAwsRow,
  extra: {
    readonly profiles: ReadonlyArray<MachineAwsAccount>;
    readonly outcome: MachineAwsSignInOutcome | null;
  },
): SessionEntry {
  const key = machineAwsKey(row.machine, row.name);
  const run = input.runs.get(key);
  const code = run?.login?.deviceCode ?? null;
  const shown: MachineAwsRow =
    run === undefined
      ? row
      : {
          ...row,
          signingIn: true,
          signInAvailable: false,
          deviceCode:
            row.deviceCode ??
            (code !== null && acceptVerificationUri(code.verificationUri) !== null ? code : null),
        };
  const time = shown.expiresAt === null ? "" : input.formatTime(shown.expiresAt);
  return {
    kind: "session",
    key,
    row: shown,
    state: shown.signingIn ? "signing-in" : STATE_OF_ROW[shown.state],
    time: timeOf(shown, time),
    profiles: extra.profiles,
    codeRemaining: remainingOf(shown.deviceCode, input.nowMs),
    outcome: shown.signingIn ? null : extra.outcome,
  };
}

function macEntries(input: MachineAwsViewInput, state: DesktopAwsState): MachineAwsEntry[] {
  const rows = aggregateMachineAwsSessions({ local: state, environments: [] });
  if (rows.length === 0) {
    return hasCliProblem(state)
      ? [
          {
            kind: "no-sessions",
            key: "local/band",
            machine: LOCAL_MACHINE,
            reason: "missing-cli",
          },
        ]
      : [];
  }
  return rows.map((row) => {
    const entry = state.sessions.find((candidate) => candidate.id === row.name);
    return sessionEntry(input, row, {
      profiles: entry?.activeProfile == null ? [] : [entry.activeProfile],
      outcome: macOutcome(entry),
    });
  });
}

function environmentEntries(
  input: MachineAwsViewInput,
  environment: MachineAwsEnvironment,
): MachineAwsEntry[] {
  if (environment.isLocal) return [];
  const machine: MachineAwsMachine = {
    kind: "environment",
    environmentId: environment.environmentId,
    label: environment.label.slice(0, 128),
  };
  const band = environment.environmentId;
  const { read } = environment;
  if (read.status !== "ready") {
    return [{ kind: read.status, key: `${band}/band`, machine }];
  }
  const connector: AwsConnectorView = {
    ...read.connector,
    sessions: read.connector.sessions.map((session) =>
      input.dropped?.has(machineAwsKey(machine, session.name))
        ? { ...session, login: { ...session.login, state: "failed" } }
        : session,
    ),
  };
  const noCli =
    !connector.cli.found ||
    connector.state === "missing-cli" ||
    connector.state === "unsupported-cli";
  if (noCli || connector.sessions.length === 0) {
    return [
      {
        kind: "no-sessions",
        key: `${band}/band`,
        machine,
        reason: noCli ? "missing-cli" : "not-configured",
      },
    ];
  }
  const signIns = new Map<string, MachineAwsLogin>();
  for (const session of connector.sessions) {
    const login = input.runs.get(machineAwsKey(machine, session.name))?.login;
    // The seam judges a login already; the layer judges every code it draws all the same.
    if (login != null) signIns.set(session.name, withAcceptedCode(login));
  }
  const rows = aggregateMachineAwsSessions({
    local: null,
    environments: [
      {
        environmentId: environment.environmentId,
        label: environment.label,
        isLocal: false,
        connector,
        signIns,
      },
    ],
  });
  return rows.map((row) => {
    const session = connector.sessions.find((candidate) => candidate.name === row.name);
    return sessionEntry(input, row, {
      profiles: (session?.profiles ?? []).map(({ accountId, roleName }) => ({
        accountId,
        roleName,
      })),
      outcome: input.outcomes.get(machineAwsKey(machine, row.name)) ?? null,
    });
  });
}

function outOfScopeGroups(input: MachineAwsViewInput): ReadonlyArray<MachineGroup> {
  const groups: MachineGroup[] = [];
  if (input.local !== null && input.local.outOfScope.length > 0) {
    groups.push({ machine: LOCAL_MACHINE, names: input.local.outOfScope });
  }
  for (const environment of input.environments) {
    if (environment.isLocal || environment.read.status !== "ready") continue;
    const names = environment.read.connector.outOfScope.map((profile) => profile.name);
    if (names.length === 0) continue;
    groups.push({
      machine: {
        kind: "environment",
        environmentId: environment.environmentId,
        label: environment.label.slice(0, 128),
      },
      names,
    });
  }
  return groups;
}

/**
 * The view `MachineAwsSessions` draws: the Mac's entries first, then each environment's in the
 * order given. Each machine is read on its own, so one that is loading or unreadable is a band of
 * its own and never takes the others' rows with it.
 */
export function buildMachineAwsView(input: MachineAwsViewInput): MachineAwsSessionsView {
  return {
    entries: [
      ...(input.local === null ? [] : macEntries(input, input.local)),
      ...input.environments.flatMap((environment) => environmentEntries(input, environment)),
    ],
    outOfScope: outOfScopeGroups(input),
  };
}
