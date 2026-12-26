import {
  DESKTOP_SSM_MACHINE_ID_MAX_LENGTH,
  DESKTOP_SSM_MACHINE_LABEL_MAX_LENGTH,
  DesktopSsmConnectionConfig,
  type DesktopAwsSessionEntry,
  type DesktopAwsState,
  type DesktopSsmCloudLink,
  type DesktopSsmConnectionView,
  type DesktopSsmMachineView,
  type DesktopSsmPortView,
  type DesktopSsmSshConfigImport,
  type DesktopSsmMachineSearch,
  type DesktopSsmState,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { m, type MessageResolver } from "../../i18n/messages";
import { formatCountdown, formatSpan } from "./connectionsFormat.logic";
import type {
  AwsSectionView,
  SsmAwsSessionOption,
  SsmMachineSearchView,
  SsmConnectionDraft,
  SsmConnectionView,
  SsmImportHost,
  SsmImportPanel,
  SsmJobView,
  SsmPortState,
  SsmReason,
  SsmSectionView,
  SsmSessionCell,
} from "./connectionsView";
import { parsePort } from "./SsmSettingsSection.logic";

export interface SsmViewContext {
  readonly nowMs: number;
  /** Formats an ISO instant as the time of day the person reads (`22:02`). */
  readonly formatTime: (iso: string) => string;
  readonly aws: DesktopAwsState | null;
  readonly awsView: AwsSectionView | null;
  /** The ProxyCommand line asked for each connection, by id. */
  readonly proxyLines: Readonly<Record<string, string>>;
  readonly importPanel: SsmImportPanel;
  /** The first read of the saved connections failed. */
  readonly readFailed: boolean;
  /** The desktop build answers machine searches. */
  readonly canSearchMachines: boolean;
  readonly resolve?: MessageResolver;
}

const MS_PER_MINUTE = 60_000;
const LOGIN_NEEDED = new Set(["expired", "expiring", "never", "unknown"]);
const isConfig = Schema.is(DesktopSsmConnectionConfig);

const PORT_STATE: Record<DesktopSsmPortView["probe"], SsmPortState> = {
  responding: "responding",
  unanswered: "nothing-listening",
  busy: "busy",
  outside: "outside-tunnel",
};

/** What a saved connection and a machine share: the card is drawn from this alone. */
interface RunView {
  readonly state: DesktopSsmConnectionView["state"];
  readonly since: string | null;
  readonly ports: readonly DesktopSsmPortView[];
  /** `null` for a machine no AWS session of the app is linked to. */
  readonly cloud: DesktopSsmCloudLink | null;
  readonly lastError: DesktopSsmConnectionView["lastError"];
  readonly actions: DesktopSsmConnectionView["actions"];
  readonly job: DesktopSsmConnectionView["job"];
}

const minutesBetween = (fromMs: number, toMs: number): number =>
  Math.max(0, Math.floor((toMs - fromMs) / MS_PER_MINUTE));

const instantOf = (iso: string | null): number | null => {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};

function sessionCell(
  view: RunView,
  entry: DesktopAwsSessionEntry | undefined,
  context: SsmViewContext,
): SsmSessionCell {
  const { cloud } = view;
  if (cloud === null) return { state: "none", name: "" };
  const name = cloud.sessionId;
  const resolve = context.resolve ?? m;
  const expiresAtMs = instantOf(cloud.expiresAt);
  switch (cloud.state) {
    case "valid":
      return {
        state: "valid",
        name,
        expiresAtTime: cloud.expiresAt === null ? "" : context.formatTime(cloud.expiresAt),
      };
    case "expiring":
      return {
        state: "expiring",
        name,
        span: formatSpan(minutesBetween(context.nowMs, expiresAtMs ?? context.nowMs), resolve),
      };
    case "expired": {
      const expiredAtMs = instantOf(entry?.expiresAt ?? null);
      return {
        state: "expired",
        name,
        expired:
          entry?.expiresAt == null || expiredAtMs === null
            ? null
            : {
                atTime: context.formatTime(entry.expiresAt),
                span: formatSpan(minutesBetween(expiredAtMs, context.nowMs), resolve),
              },
      };
    }
    case "never":
    case "unknown":
      return { state: "none", name };
    case "unavailable":
      return { state: "error", name };
    case "not-found":
      return { state: "removed", name };
  }
}

function reasonOf(
  view: RunView,
  entry: DesktopAwsSessionEntry | undefined,
  context: SsmViewContext,
): SsmReason | null {
  const error = view.lastError;
  if (error === null) return null;
  const resolve = context.resolve ?? m;
  switch (error.reason) {
    case "sso-expired": {
      // The desktop's own drop names the session and when it ended, so the card owes no record.
      const dropped = error.session;
      if (dropped !== null) {
        const droppedAtMs = instantOf(dropped.expiredAt);
        return {
          kind: "sso-expired",
          times:
            dropped.expiredAt === null || droppedAtMs === null
              ? null
              : {
                  session: dropped.sessionId,
                  expiredAtTime: context.formatTime(dropped.expiredAt),
                  expiredSpan: formatSpan(minutesBetween(droppedAtMs, context.nowMs), resolve),
                  droppedAtTime: context.formatTime(error.at),
                },
          fromRecord: false,
        };
      }
      const fromRecord = view.cloud?.state !== "expired";
      const expiredAtMs = instantOf(entry?.expiresAt ?? null);
      if (fromRecord || entry?.expiresAt == null || expiredAtMs === null) {
        return { kind: "sso-expired", times: null, fromRecord };
      }
      return {
        kind: "sso-expired",
        times: {
          session: view.cloud?.sessionId ?? "",
          expiredAtTime: context.formatTime(entry.expiresAt),
          expiredSpan: formatSpan(minutesBetween(expiredAtMs, context.nowMs), resolve),
          droppedAtTime: context.formatTime(error.at),
        },
        fromRecord: false,
      };
    }
    case "port-busy": {
      const busy = view.ports.find((port) => port.probe === "busy" && port.localPort !== null);
      return busy?.localPort != null && error.holder !== null
        ? { kind: "port-busy", port: busy.localPort, process: error.holder }
        : { kind: "port-busy-record" };
    }
    case "ssm-agent-offline":
      return { kind: "agent-offline" };
    case "host-unknown":
      return { kind: "host-unknown" };
    case "key-refused":
      return { kind: "key-refused" };
    case "core-not-answering":
      return { kind: "core-not-answering" };
    case "proxy-command-failed":
    case "exit-code":
      return { kind: "exit-code", code: error.exitCode };
  }
}

function jobOf(view: RunView, context: SsmViewContext): SsmJobView | null {
  const job = view.job;
  if (job === null || job.state !== "running") return null;
  const startedMs = instantOf(job.stepStartedAt) ?? context.nowMs;
  return {
    step: job.step,
    elapsed: formatCountdown((context.nowMs - startedMs) / 1000),
    limit: job.stepTimeoutSeconds === null ? null : formatCountdown(job.stepTimeoutSeconds),
    thenStart: job.kind === "login-and-start",
  };
}

function signInNotFinished(view: RunView): boolean {
  const job = view.job;
  return (
    job !== null &&
    view.cloud !== null &&
    job.kind === "login-and-start" &&
    job.step === "login" &&
    job.state !== "running" &&
    job.state !== "succeeded" &&
    LOGIN_NEEDED.has(view.cloud.state)
  );
}

/** The fields of a card that come from the run itself, whichever source the card has. */
function runFields(view: RunView, context: SsmViewContext) {
  const entry = context.aws?.sessions.find((candidate) => candidate.id === view.cloud?.sessionId);
  const job = jobOf(view, context);
  const signIn =
    job?.step === "login"
      ? context.awsView?.sessions.find((session) => session.name === view.cloud?.sessionId)
      : undefined;
  const missing = view.cloud?.state === "not-found";
  const responding = view.ports.filter((port) => port.probe === "responding").length;
  return {
    state: view.state,
    sinceTime: view.since === null || view.state === "up" ? null : context.formatTime(view.since),
    session: sessionCell(view, entry, context),
    ports: view.ports.map((port) => ({
      localPort: port.localPort,
      remotePort: port.remotePort,
      label: port.label,
      state: PORT_STATE[port.probe],
    })),
    portsRead:
      view.state === "up" && view.ports.length > 0
        ? { responding, total: view.ports.length }
        : null,
    reason: reasonOf(view, entry, context),
    job,
    signIn:
      signIn === undefined || view.cloud === null
        ? null
        : { sessionName: signIn.name, state: signIn.state },
    signInNotFinished: signInNotFinished(view),
    actions: {
      start: view.actions.start && !view.actions.loginAndStart && !missing,
      stop: view.actions.stop,
      reconnect: view.actions.reconnect && !missing,
      loginAndStart: view.actions.loginAndStart && !missing,
    },
  };
}

const spanSince = (fromMs: number | null, context: SsmViewContext): string | null =>
  fromMs === null ? null : formatSpan(minutesBetween(fromMs, context.nowMs), context.resolve ?? m);

function connectionView(
  view: DesktopSsmConnectionView,
  context: SsmViewContext,
): SsmConnectionView {
  const { config } = view;
  const sinceMs = instantOf(view.since);
  // How long the process has lived: an up tunnel reads it from `since`, a down one that still has a process from the process itself.
  const upSinceMs =
    view.state === "up"
      ? sinceMs
      : view.state === "down" || view.state === "failing"
        ? instantOf(view.tunnel?.since ?? null)
        : null;
  return {
    ...runFields(view, context),
    id: config.id,
    origin: "saved",
    name: config.label,
    kind: config.kind,
    upSpan: spanSince(upSinceMs, context),
    tunnelRunning: view.tunnel !== null,
    tunnelEnded: view.tunnel?.ended === true,
    stopNotFinished: view.tunnel?.stopFailed === true,
    stopBlockedBy: null,
    saved:
      config.kind === "ssh-over-ssm"
        ? {
            forwards: config.forwards.map((forward) => ({
              localPort: forward.localPort,
              remotePort: forward.remotePort,
              label: forward.label ?? null,
            })),
            remotePort: null,
          }
        : { forwards: [], remotePort: config.remotePort },
    proxyCommandLine: context.proxyLines[config.id] ?? null,
    machine: config.targetId,
    region: config.region,
    user: config.kind === "ssh-over-ssm" ? config.sshUser : null,
    identityFile: config.kind === "ssh-over-ssm" ? (config.identityFile ?? null) : null,
  };
}

/**
 * A machine from machines.json or `~/.ssh/config`, drawn with the connection card. Its commands
 * stay in the desktop, so the card owes no target, region or user, and nothing of it is saved here.
 */
function machineView(view: DesktopSsmMachineView, context: SsmViewContext): SsmConnectionView {
  // A tunnel holds the port while the far side answers or stays silent, whatever the state says.
  const holdsPort = view.ports.some(
    (port) =>
      port.localPort === view.port && (port.probe === "responding" || port.probe === "unanswered"),
  );
  const sinceMs = instantOf(view.since);
  return {
    ...runFields(view, context),
    id: view.id,
    origin: "machine",
    name: view.label,
    kind: "ssh-over-ssm",
    upSpan: spanSince(view.state === "up" || holdsPort ? sinceMs : null, context),
    tunnelRunning: view.state === "up" || holdsPort,
    tunnelEnded: false,
    stopNotFinished: false,
    stopBlockedBy: view.sourceUnreadable ? view.source : null,
    saved: { forwards: [], remotePort: null },
    proxyCommandLine: null,
    machine: "",
    region: "",
    user: null,
    identityFile: null,
  };
}

const sessionOptions = (aws: DesktopAwsState | null): readonly SsmAwsSessionOption[] =>
  (aws?.sessions ?? []).map((entry) => ({
    name: entry.id,
    region: entry.setup.region,
    expired: entry.status === "expired",
    live: entry.status === "valid",
  }));

/** What the person is shown of a search: the machines, or one reason from a closed list. */
export function machineSearchViewOf(result: DesktopSsmMachineSearch): SsmMachineSearchView {
  switch (result.status) {
    case "ok":
      return result.machines.length === 0
        ? { status: "none" }
        : {
            status: "found",
            machines: result.machines.map(({ id, name, platform }) => ({ id, name, platform })),
            truncated: result.truncated,
          };
    case "error":
      return { status: "failed", reason: result.reason };
    case "disabled":
      return { status: "failed", reason: "failed" };
  }
}

/** The id the desktop gives the machine it detects for a Host: `sc-` and the alias, slugged. */
const sshConfigMachineId = (alias: string): string =>
  `sc-${alias
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")}`.slice(0, DESKTOP_SSM_MACHINE_ID_MAX_LENGTH);

/**
 * The import list leaves out a Host the section already shows: as a machine (by the id the desktop
 * gives it, or by its label) or as a saved connection (by its machine or its name). When that
 * leaves nothing, the panel is `all-shown`: the file had Hosts, so it is not "no usable Host".
 */
function withoutShown(panel: SsmImportPanel, state: DesktopSsmState | null): SsmImportPanel {
  if (panel.status !== "hosts") return panel;
  const machines = state?.machines ?? [];
  const connections = state?.connections ?? [];
  const hosts = panel.hosts.filter((host) => {
    const alias = host.alias.toLowerCase();
    const asMachine = machines.some(
      (machine) =>
        machine.id === sshConfigMachineId(host.alias) ||
        machine.label.toLowerCase() === alias.slice(0, DESKTOP_SSM_MACHINE_LABEL_MAX_LENGTH),
    );
    const asSaved = connections.some(
      ({ config }) => config.targetId === host.hostname || config.label.toLowerCase() === alias,
    );
    return !asMachine && !asSaved;
  });
  return hosts.length === 0 ? { status: "all-shown" } : { status: "hosts", hosts };
}

/** The regions the SSM form offers; a session in another region adds its own. */
const AWS_REGIONS: readonly string[] = [
  "af-south-1",
  "ap-east-1",
  "ap-northeast-1",
  "ap-northeast-2",
  "ap-northeast-3",
  "ap-south-1",
  "ap-south-2",
  "ap-southeast-1",
  "ap-southeast-2",
  "ap-southeast-3",
  "ap-southeast-4",
  "ca-central-1",
  "ca-west-1",
  "eu-central-1",
  "eu-central-2",
  "eu-north-1",
  "eu-south-1",
  "eu-south-2",
  "eu-west-1",
  "eu-west-2",
  "eu-west-3",
  "il-central-1",
  "me-central-1",
  "me-south-1",
  "sa-east-1",
  "us-east-1",
  "us-east-2",
  "us-west-1",
  "us-west-2",
];

/** Maps what the desktop publishes into what the SSM section draws; `null` while its module is disabled. */
export function mapSsmState(
  state: DesktopSsmState | null,
  context: SsmViewContext,
): SsmSectionView | null {
  if (state?.status === "disabled") return null;
  const connections = state?.connections ?? [];
  return {
    connections: connections.map((view) => connectionView(view, context)),
    machines: (state?.machines ?? []).map((view) => machineView(view, context)),
    awsSessions: sessionOptions(context.aws),
    regions: [
      ...new Set([
        ...AWS_REGIONS,
        ...(context.aws?.sessions ?? []).map((entry) => entry.setup.region),
      ]),
    ].toSorted(),
    canSearchMachines: context.canSearchMachines,
    importPanel: withoutShown(context.importPanel, state),
    // A first save the desktop refused is a problem with an empty list, not an unreadable file.
    unreadable: state === null ? context.readFailed : state.storeUnreadable,
  };
}

/** A connection id the contract accepts, made from the name and unique among `taken`. */
export function idFromName(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const slug =
    name
      .toLowerCase()
      .replaceAll(/[^a-z0-9-]+/g, "-")
      .replace(/^-+/, "")
      .slice(0, DESKTOP_SSM_MACHINE_ID_MAX_LENGTH)
      .replace(/-+$/, "") || "connection";
  if (!used.has(slug)) return slug;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${slug.slice(0, DESKTOP_SSM_MACHINE_ID_MAX_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** The config the draft stands for, or `null` when the contract would reject it. */
export function configFromDraft(
  draft: SsmConnectionDraft,
  id: string,
): DesktopSsmConnectionConfig | null {
  const base = {
    id,
    label: draft.name.trim(),
    sessionId: draft.session,
    region: draft.region,
    targetId: draft.machine.trim(),
  };
  if (draft.kind === "port-forward") {
    const remotePort = parsePort(draft.remotePort);
    if (remotePort === null) return null;
    const config = { ...base, kind: "port-forward" as const, remotePort };
    return isConfig(config) ? config : null;
  }
  const forwards = [];
  for (const forward of draft.forwards) {
    const localPort = parsePort(forward.localPort);
    const remotePort = parsePort(forward.remotePort);
    if (localPort === null || remotePort === null) return null;
    const label = forward.label.trim();
    forwards.push(label === "" ? { localPort, remotePort } : { localPort, remotePort, label });
  }
  const config = {
    ...base,
    kind: "ssh-over-ssm" as const,
    sshUser: draft.user.trim(),
    ...(draft.identityFile === null ? {} : { identityFile: draft.identityFile }),
    forwards,
  };
  return isConfig(config) ? config : null;
}

const SKIPPED_FORWARD_REASONS = new Set(["invalid-forward", "forward-not-local"]);

/** What the import panel draws for the desktop's read of `~/.ssh/config`. */
export function importPanelFrom(result: DesktopSsmSshConfigImport): SsmImportPanel {
  if (result.status === "missing") return { status: "no-file" };
  if (result.status !== "ok") return { status: "unreadable" };
  const hosts: SsmImportHost[] = [];
  for (const host of result.hosts) {
    if (host.config.kind !== "ssh-over-ssm") continue;
    hosts.push({
      alias: host.alias,
      hostname: host.config.targetId,
      user: host.config.sshUser,
      forwards: host.config.forwards.map(({ localPort, remotePort }) => ({
        localPort,
        remotePort,
      })),
      skippedForwards: result.issues.filter(
        (issue) => issue.alias === host.alias && SKIPPED_FORWARD_REASONS.has(issue.reason),
      ).length,
      identityFile: host.config.identityFile ?? null,
    });
  }
  return hosts.length === 0 ? { status: "no-usable-host" } : { status: "hosts", hosts };
}
