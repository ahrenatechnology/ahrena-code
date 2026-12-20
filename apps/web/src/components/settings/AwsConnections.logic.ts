import type {
  DesktopAwsFlow,
  DesktopAwsProfile,
  DesktopAwsProblem,
  DesktopAwsSessionEntry,
  DesktopAwsState,
} from "@t3tools/contracts";

import { m, type MessageResolver } from "../../i18n/messages";
import { formatCountdown, formatSpan } from "./connectionsFormat.logic";
import type {
  AwsAccountOption,
  AwsSectionView,
  AwsSessionState,
  AwsSessionView,
  AwsSignInErrorCause,
} from "./connectionsView";

/** The regions IAM Identity Center runs in. A session already stored in another one is kept. */
export const AWS_REGIONS: readonly string[] = [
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

export interface AwsViewContext {
  readonly nowMs: number;
  /** Formats an ISO instant as the time of day the person reads (`22:02`). */
  readonly formatTime: (iso: string) => string;
  /** The session whose account or role is being changed without signing in again. */
  readonly changing: {
    readonly sessionId: string;
    readonly accountId: string | null;
  } | null;
  readonly resolve?: MessageResolver;
}

const MS_PER_MINUTE = 60_000;

/** The problems of a signed-out session that read as a failed sign-in; the rest are not shown on the row. */
const ERROR_CAUSE: Partial<Record<DesktopAwsProblem, AwsSignInErrorCause>> = {
  denied: "denied",
  expired: "code-expired",
  failed: "failed",
  "unknown-selection": "failed",
};

const accountLabel = (accountId: string, name: string | undefined): string =>
  name === undefined || name === "" ? accountId : name;

const PROFILE_NAME_SEPARATOR = " / ";

/**
 * The account part of a profile name. The desktop names a profile `account / role`, so the part before
 * the last separator is the account; an imported profile has a free name, which stands for the account.
 * Empty when the name says nothing beyond the account id.
 */
function accountPartOfProfile(profile: DesktopAwsProfile): string {
  const role = `${PROFILE_NAME_SEPARATOR}${profile.roleName}`;
  const cut = profile.name.endsWith(role)
    ? profile.name.length - role.length
    : profile.name.lastIndexOf(PROFILE_NAME_SEPARATOR);
  const part = (cut < 0 ? profile.name : profile.name.slice(0, cut)).trim();
  return part === profile.accountId ? "" : part;
}

function expiryOf(
  entry: DesktopAwsSessionEntry,
  context: AwsViewContext,
): { readonly expiresAtTime: string; readonly expiresIn: string } | null {
  if (entry.expiresAt === null) return null;
  const expiresAtMs = Date.parse(entry.expiresAt);
  if (Number.isNaN(expiresAtMs)) return null;
  const minutes = Math.max(0, Math.floor((expiresAtMs - context.nowMs) / MS_PER_MINUTE));
  return {
    expiresAtTime: context.formatTime(entry.expiresAt),
    expiresIn: formatSpan(minutes, context.resolve ?? m),
  };
}

function flowState(
  flow: DesktopAwsFlow | null,
  sessionId: string,
  context: AwsViewContext,
): AwsSessionState {
  const loading: AwsSessionState = {
    kind: "choosing",
    accounts: null,
    roles: null,
    selectedAccountId: null,
  };
  if (flow === null || flow.sessionId !== sessionId) return loading;
  switch (flow.step) {
    case "working":
      return loading;
    case "device-code": {
      if (flow.deviceCode === null) return loading;
      // An expiry that cannot be read is treated as already past: the person is told to sign in again.
      const expiresAtMs = Date.parse(flow.deviceCode.expiresAt);
      const remainingSeconds = Number.isNaN(expiresAtMs)
        ? 0
        : Math.floor((expiresAtMs - context.nowMs) / 1000);
      return {
        kind: "signing-in",
        userCode: flow.deviceCode.userCode,
        codeRemaining: formatCountdown(remainingSeconds),
      };
    }
    case "choosing-account":
    case "choosing-role":
      return {
        kind: "choosing",
        accounts: flow.accounts.map((account): AwsAccountOption => ({
          id: account.accountId,
          name: accountLabel(account.accountId, account.accountName),
        })),
        roles: flow.step === "choosing-role" ? flow.roles : [],
        selectedAccountId: flow.selectedAccountId,
      };
  }
}

/** The accounts and roles a signed-in session already knows, for changing without signing in. */
function knownPairsState(entry: DesktopAwsSessionEntry, accountId: string | null): AwsSessionState {
  const accounts: AwsAccountOption[] = [];
  for (const profile of entry.profiles) {
    if (accounts.some((account) => account.id === profile.accountId)) continue;
    const active = entry.activeProfile;
    const listed = active?.accountId === profile.accountId ? active.accountName : undefined;
    const named = entry.profiles
      .filter((candidate) => candidate.accountId === profile.accountId)
      .map(accountPartOfProfile)
      .find((part) => part !== "");
    accounts.push({
      id: profile.accountId,
      name: accountLabel(profile.accountId, listed === undefined || listed === "" ? named : listed),
    });
  }
  return {
    kind: "choosing",
    accounts,
    roles:
      accountId === null
        ? []
        : entry.profiles
            .filter((profile) => profile.accountId === accountId)
            .map((profile) => profile.roleName),
    selectedAccountId: accountId,
  };
}

function stateOf(
  entry: DesktopAwsSessionEntry,
  flow: DesktopAwsFlow | null,
  context: AwsViewContext,
): AwsSessionState {
  switch (entry.status) {
    case "signing-in":
      return flowState(flow, entry.id, context);
    case "valid":
    case "storage-unavailable": {
      const expiry = expiryOf(entry, context);
      if (expiry === null) return { kind: "no-session" };
      if (context.changing?.sessionId === entry.id) {
        return knownPairsState(entry, context.changing.accountId);
      }
      return entry.status === "valid"
        ? { kind: "valid", ...expiry }
        : { kind: "not-saved", ...expiry };
    }
    case "expired": {
      const expiry = expiryOf(entry, context);
      return { kind: "expired", expiredAtTime: expiry?.expiresAtTime ?? "" };
    }
    case "signed-out": {
      const cause = entry.problem === null ? undefined : ERROR_CAUSE[entry.problem];
      return cause === undefined ? { kind: "no-session" } : { kind: "error", cause };
    }
  }
}

function sessionView(
  entry: DesktopAwsSessionEntry,
  flow: DesktopAwsFlow | null,
  context: AwsViewContext,
): AwsSessionView {
  const active = entry.activeProfile;
  return {
    name: entry.id,
    startUrl: entry.setup.startUrl,
    region: entry.setup.region,
    state: stateOf(entry, flow, context),
    account:
      active === null
        ? null
        : { name: accountLabel(active.accountId, active.accountName), role: active.roleName },
    openTunnels: 0,
  };
}

/** Maps what the desktop publishes into what the AWS section draws; `null` while it is disabled. */
export function mapAwsState(
  state: DesktopAwsState,
  context: AwsViewContext,
): AwsSectionView | null {
  if (state.status === "disabled") return null;
  const regions = new Set<string>(AWS_REGIONS);
  for (const entry of state.sessions) regions.add(entry.setup.region);
  return {
    sessions: state.sessions.map((entry) => sessionView(entry, state.flow, context)),
    regions: [...regions].toSorted(),
    importable: state.importable.map(({ name, region }) => ({ name, region })),
  };
}

/**
 * Follows which sessions were last seen signed in, to tell a sign-out from the state alone.
 * A sign-out only starts when the person asks; its end, from the screen or the tray, is the
 * session turning up signed out. A signed-out session with a problem is a sign-in that failed
 * and dropped its token, not a sign-out, and the first state seen (`previous` null) confirms nothing.
 */
export function followSignedInSessions(
  previous: ReadonlySet<string> | null,
  state: DesktopAwsState,
): { readonly signedIn: ReadonlySet<string>; readonly signedOut: boolean } {
  const signedIn = new Set<string>();
  let signedOut = false;
  for (const entry of state.sessions) {
    switch (entry.status) {
      case "valid":
      case "storage-unavailable":
      case "expired":
        signedIn.add(entry.id);
        break;
      case "signing-in":
        if (previous?.has(entry.id) === true) signedIn.add(entry.id);
        break;
      case "signed-out":
        if (previous?.has(entry.id) === true && entry.problem === null && state.problem === null) {
          signedOut = true;
        }
        break;
    }
  }
  return { signedIn, signedOut };
}
