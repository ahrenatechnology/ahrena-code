import {
  DESKTOP_VPN_MAX_PROFILES,
  isSignInNotFinished,
  type DesktopVpnConnection,
  type DesktopVpnImportRefusal,
  type DesktopVpnProfileEntry,
  type DesktopVpnReason,
  type DesktopVpnState,
  type EnvironmentId,
} from "@t3tools/contracts";

import { m, type MessageResolver } from "../../i18n/messages";
import { formatSpan } from "./connectionsFormat.logic";
import type {
  VpnErrorCause,
  VpnInvalidReason,
  VpnProfilePhase,
  VpnProfileView,
  VpnSectionView,
} from "./connectionsView";

export interface VpnViewContext {
  readonly nowMs: number;
  /** Formats an ISO instant as the time of day the person reads (`14:02`). */
  readonly formatTime: (iso: string) => string;
  /** Formats an ISO instant as the date the person reads. */
  readonly formatDate: (iso: string) => string;
  /** The environments this client knows; the desktop's list narrows them. */
  readonly environments: readonly {
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }[];
  readonly bindings: readonly {
    readonly environmentId: EnvironmentId;
    readonly profileName: string;
  }[];
  /** The file picker of an import is open. */
  readonly importing: boolean;
  /** Ids of the profiles with an answer on its way to the desktop. */
  readonly answering: readonly string[];
  /** The user name last answered per profile id, to refill after refused credentials. */
  readonly usernames: Readonly<Record<string, string>>;
  /** Ids of the profiles with a connect on its way to the desktop. */
  readonly connecting?: readonly string[];
  /** When each profile's connect was last pressed, as an ISO instant. */
  readonly attemptedAt?: Readonly<Record<string, string>>;
  readonly resolve?: MessageResolver;
}

const MS_PER_MINUTE = 60_000;

/** The cause an error shows. Exhaustive: a reason added to the contract fails to compile here. */
function errorCause(reason: DesktopVpnReason, dropped: boolean): VpnErrorCause {
  switch (reason) {
    case "auth_failed":
      return "credentials-refused";
    case "invalid_profile":
      return dropped ? "connection-lost" : "invalid-profile";
    case "helper_replaced":
      return "helper-replaced";
    case "engine_fatal":
    case "engine_exited":
    case "management_timeout":
    case "management_unavailable":
    case "unauthorized":
    case "busy":
    case "not_running":
    case "no_prompt":
    case "invalid_answer":
    case "engine_unavailable":
    case "too_many_connections":
    case "internal":
    case "helper_unreachable":
    case "federated_unavailable":
    case "sign_in_port_busy":
    case "sign_in_timed_out":
    case "sign_in_refused":
    case "unknown":
      return dropped ? "connection-lost" : "engine-failed";
  }
}

function invalidReason(refusal: DesktopVpnImportRefusal): VpnInvalidReason {
  const { subject } = refusal;
  switch (refusal.reason) {
    case "no-server":
      return { kind: "no-server" };
    case "not-a-profile":
      return { kind: "not-a-profile" };
    case "too-large":
      return { kind: "too-large" };
    case "external-files":
      return { kind: "external-files", directive: subject };
    case "runs-commands":
      return { kind: "runs-commands", directive: subject };
    case "unsupported-directive":
      return { kind: "unsupported-directive", directive: subject };
    case "duplicate":
      return { kind: "duplicate", name: subject };
    case "too-many-profiles":
      return { kind: "too-many-profiles", max: DESKTOP_VPN_MAX_PROFILES };
    case "storage-unavailable":
      return { kind: "storage-unavailable" };
  }
}

function spanSince(iso: string, context: VpnViewContext): string {
  const sinceMs = Date.parse(iso);
  const minutes = Number.isNaN(sinceMs)
    ? 0
    : Math.max(0, Math.floor((context.nowMs - sinceMs) / MS_PER_MINUTE));
  return formatSpan(minutes, context.resolve ?? m);
}

interface Row {
  readonly phase: VpnProfilePhase;
  readonly rest: Partial<VpnProfileView>;
}

function rowOf(connection: DesktopVpnConnection, context: VpnViewContext): Row {
  switch (connection.phase) {
    case "disconnected":
      return { phase: "idle", rest: {} };
    case "connecting":
      return { phase: "connecting", rest: {} };
    case "awaiting-input":
      return { phase: "connecting", rest: { prompt: connection.prompt } };
    case "awaiting-browser":
      return { phase: "waiting-for-browser", rest: {} };
    case "connected":
      return {
        phase: "connected",
        rest: {
          connected: {
            ip: connection.ip,
            sinceTime: context.formatTime(connection.since),
            sinceSpan: spanSince(connection.since, context),
          },
        },
      };
    case "reconnecting":
      return {
        phase: "reconnecting",
        rest: { reconnecting: { droppedAtTime: context.formatTime(connection.since) } },
      };
    case "disconnecting":
      return { phase: "disconnecting", rest: {} };
    case "error":
      // A sign-in in the browser that did not finish leaves the row idle with a warning, never an error.
      if (isSignInNotFinished(connection.reason)) {
        return { phase: "idle", rest: { browserSignInNotFinished: true } };
      }
      return {
        phase: "error",
        rest: {
          error: errorCause(connection.reason, connection.dropped === true),
          engineRunning: connection.engineRunning === true,
        },
      };
  }
}

function profileView(entry: DesktopVpnProfileEntry, context: VpnViewContext): VpnProfileView {
  const { phase, rest } = rowOf(entry.connection, context);
  const attemptedAt = context.attemptedAt?.[entry.id];
  return {
    id: entry.id,
    name: entry.name,
    file: entry.fileName,
    importedOn: context.formatDate(entry.importedAt),
    phase,
    prompt: null,
    answering: context.answering.includes(entry.id),
    connected: null,
    reconnecting: null,
    error: null,
    browserSignInNotFinished: false,
    engineRunning: false,
    previousUsername: context.usernames[entry.id] ?? null,
    connectPending: context.connecting?.includes(entry.id) ?? false,
    lastAttemptTime:
      phase === "error" && attemptedAt !== undefined ? context.formatTime(attemptedAt) : null,
    ...rest,
  };
}

/**
 * The user names worth refilling after a state arrives: only while a profile is still on its way to
 * a new prompt (a reconnect included, which can end in a refused sign-in), or refused for its
 * credentials. Connected, idle, failed otherwise or gone forgets them.
 */
export function refillableUsernames(
  usernames: Readonly<Record<string, string>>,
  state: DesktopVpnState,
): Readonly<Record<string, string>> {
  const kept = Object.entries(usernames).filter(([id]) => {
    const connection = state.profiles.find((profile) => profile.id === id)?.connection;
    if (connection === undefined) return false;
    switch (connection.phase) {
      case "connecting":
      case "awaiting-input":
      case "awaiting-browser":
      case "reconnecting":
        return true;
      case "error":
        return connection.reason === "auth_failed";
      case "disconnected":
      case "connected":
      case "disconnecting":
        return false;
    }
  });
  return kept.length === Object.keys(usernames).length ? usernames : Object.fromEntries(kept);
}

/** What the section draws when the first read of the desktop failed. */
export const UNREADABLE_VPN_VIEW: VpnSectionView = {
  platform: "supported",
  helper: "approved",
  profiles: [],
  environments: [],
  importing: false,
  invalidImport: null,
  unreadable: true,
};

/** Maps what the desktop publishes into what the VPN section draws; `null` while it is disabled or unanswered. */
export function mapVpnState(
  state: DesktopVpnState | null,
  context: VpnViewContext,
): VpnSectionView | null {
  if (state === null || state.status === "disabled") return null;
  // The desktop reports `storage-unavailable` with no profiles only when it could not read them.
  if (
    state.status === "ready" &&
    state.problem === "storage-unavailable" &&
    state.profiles.length === 0
  )
    return UNREADABLE_VPN_VIEW;
  const known = new Set(state.environments.map((environment) => environment.environmentId));
  const names = new Set(state.profiles.map((profile) => profile.name));
  return {
    platform: state.status === "unsupported" ? "unsupported" : "supported",
    helper:
      state.helper === "approval-pending"
        ? "pending"
        : state.helper === "outside-applications"
          ? "outside-applications"
          : "approved",
    profiles: state.profiles.map((entry) => profileView(entry, context)),
    environments: context.environments
      .filter((environment) => known.has(environment.environmentId))
      .map((environment) => {
        const bound = context.bindings.find(
          (binding) => binding.environmentId === environment.environmentId,
        )?.profileName;
        return {
          environmentId: environment.environmentId,
          label: environment.label,
          profileName: bound !== undefined && names.has(bound) ? bound : null,
        };
      }),
    importing: context.importing,
    invalidImport:
      state.importRefusal === null
        ? null
        : { file: state.importRefusal.fileName, reason: invalidReason(state.importRefusal) },
    unreadable: false,
  };
}
