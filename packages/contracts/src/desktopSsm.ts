import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { PortSchema } from "./baseSchemas.ts";
import { DesktopAwsRegion, DesktopAwsSessionId } from "./desktopCloud.ts";

/** The longest machine id; `DesktopSsmConnectionId`'s pattern is built from it. */
export const DESKTOP_SSM_MACHINE_ID_MAX_LENGTH = 63;
/** The longest machine label the list shows; `DesktopSsmLabel` accepts more on the wire. */
export const DESKTOP_SSM_MACHINE_LABEL_MAX_LENGTH = 40;

export const DesktopSsmConnectionId = Schema.String.check(
  Schema.isPattern(new RegExp(`^[a-z0-9][a-z0-9-]{0,${DESKTOP_SSM_MACHINE_ID_MAX_LENGTH - 1}}$`)),
);
/** A managed node: an EC2 instance (`i-`) or a hybrid-activated machine (`mi-`). */
export const DesktopSsmTargetId = Schema.String.check(Schema.isPattern(/^m?i-[0-9a-f]{8,17}$/));
export const DesktopSsmLabel = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
  Schema.isPattern(/^[^\p{Cc}]+$/u),
);
/** A login name; never starts with a dash, so it can never read as an `ssh` option. */
export const DesktopSsmSshUser = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/),
);
export const DesktopSsmIdentityFile = Schema.String.check(
  Schema.isMaxLength(1024),
  Schema.isPattern(/^\/[^\0\n\r]*$/),
);

export const DesktopSsmForward = Schema.Struct({
  localPort: PortSchema,
  remotePort: PortSchema,
  label: Schema.optionalKey(DesktopSsmLabel),
});
export type DesktopSsmForward = typeof DesktopSsmForward.Type;

const ConnectionBase = {
  id: DesktopSsmConnectionId,
  label: DesktopSsmLabel,
  /** The AWS session whose credentials open the connection. */
  sessionId: DesktopAwsSessionId,
  region: DesktopAwsRegion,
  targetId: DesktopSsmTargetId,
};

/**
 * What the person configures. A `port-forward` has one port on the node; the Mac side takes a
 * free port each time it opens. An `ssh-over-ssm` is an `ssh` session over `AWS-StartSSHSession`
 * that holds the listed local-to-remote forwards.
 */
export const DesktopSsmConnectionConfig = Schema.Union([
  Schema.Struct({
    ...ConnectionBase,
    kind: Schema.Literal("port-forward"),
    remotePort: PortSchema,
  }),
  Schema.Struct({
    ...ConnectionBase,
    kind: Schema.Literal("ssh-over-ssm"),
    sshUser: DesktopSsmSshUser,
    identityFile: Schema.optionalKey(DesktopSsmIdentityFile),
    forwards: Schema.Array(DesktopSsmForward).check(Schema.isMaxLength(64)),
  }),
]);
export type DesktopSsmConnectionConfig = typeof DesktopSsmConnectionConfig.Type;

/** The Console's closed list of reasons, in its order of precedence. */
export const DesktopSsmReason = Schema.Literals([
  "sso-expired",
  "port-busy",
  "core-not-answering",
  "ssm-agent-offline",
  "host-unknown",
  "key-refused",
  "proxy-command-failed",
  "exit-code",
]);
export type DesktopSsmReason = typeof DesktopSsmReason.Type;

export const DesktopSsmConnectionState = Schema.Literals([
  "up",
  "down",
  "starting",
  "stopping",
  "failing",
  "stopped",
]);
export type DesktopSsmConnectionState = typeof DesktopSsmConnectionState.Type;

/**
 * What a probe of one local port found: `responding` (the tunnel holds it and the far side
 * answers), `unanswered` (the tunnel holds it and the far side closes at once), `busy` (another
 * process holds it) and `outside` (nothing listens on it).
 */
export const DesktopSsmPortProbe = Schema.Literals(["responding", "unanswered", "busy", "outside"]);
export type DesktopSsmPortProbe = typeof DesktopSsmPortProbe.Type;

export const DesktopSsmPortView = Schema.Struct({
  localPort: Schema.NullOr(PortSchema),
  remotePort: PortSchema,
  label: Schema.NullOr(DesktopSsmLabel),
  probe: DesktopSsmPortProbe,
  /** The name of the process holding the port, for `busy`. */
  holder: Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))),
});
export type DesktopSsmPortView = typeof DesktopSsmPortView.Type;

export const DesktopSsmCloudState = Schema.Literals([
  "valid",
  "expiring",
  "expired",
  "never",
  "unknown",
  "not-found",
  "unavailable",
]);
export type DesktopSsmCloudState = typeof DesktopSsmCloudState.Type;

/** How close to the cached `expiresAt` a session that still works reads as `expiring`. */
const AWS_SESSION_EXPIRING_MS = 15 * 60_000;

/** The one rule of `expiring`, for the SSM link and the IAM Identity Center row alike. */
export const isAwsSessionExpiring = (expiresAt: string | null, nowMs: number): boolean => {
  if (expiresAt === null) return false;
  const left = Date.parse(expiresAt) - nowMs;
  return left > 0 && left <= AWS_SESSION_EXPIRING_MS;
};

export const DesktopSsmCloudLink = Schema.Struct({
  sessionId: DesktopAwsSessionId,
  state: DesktopSsmCloudState,
  expiresAt: Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))),
});
export type DesktopSsmCloudLink = typeof DesktopSsmCloudLink.Type;

/**
 * The AWS session whose credentials ended, and when. Only the desktop's own reading of the session
 * fills it: a reason found in a run's record names no session.
 */
export const DesktopSsmExpiredSession = Schema.Struct({
  sessionId: DesktopAwsSessionId,
  expiredAt: Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))),
});
export type DesktopSsmExpiredSession = typeof DesktopSsmExpiredSession.Type;

/** The most lines, and characters per line, of an unmatched run's output that leave the desktop. */
export const DESKTOP_SSM_OUTPUT_TAIL_LINES = 8;
export const DESKTOP_SSM_OUTPUT_LINE_LENGTH = 200;

/**
 * Codes only, but for `outputTail`: the last lines of an `exit-code` or `proxy-command-failed` run
 * (the latter may rest on a heuristic), bounded, with control sequences, identifiers, addresses,
 * tokens, dotted host-like names, environment values and the known or announced host and AWS
 * profile names redacted by the desktop.
 */
export const DesktopSsmError = Schema.Struct({
  reason: DesktopSsmReason,
  at: Schema.String.check(Schema.isMaxLength(40)),
  exitCode: Schema.NullOr(Schema.Int),
  holder: Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))),
  /** For `sso-expired` read by the desktop itself; null when the reason came from a run's record. */
  session: Schema.NullOr(DesktopSsmExpiredSession).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /** Present only for `exit-code` and `proxy-command-failed` from a run that wrote something. */
  outputTail: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(DESKTOP_SSM_OUTPUT_LINE_LENGTH))).check(
      Schema.isMaxLength(DESKTOP_SSM_OUTPUT_TAIL_LINES),
    ),
  ),
});
export type DesktopSsmError = typeof DesktopSsmError.Type;

export const DesktopSsmJobKind = Schema.Literals(["start", "stop", "reconnect", "login-and-start"]);
export type DesktopSsmJobKind = typeof DesktopSsmJobKind.Type;
export const DesktopSsmStep = Schema.Literals(["login", "stop", "start", "read"]);
export type DesktopSsmStep = typeof DesktopSsmStep.Type;

export const DesktopSsmJob = Schema.Struct({
  kind: DesktopSsmJobKind,
  steps: Schema.Array(DesktopSsmStep).check(Schema.isMaxLength(4)),
  step: DesktopSsmStep,
  state: Schema.Literals(["running", "succeeded", "failed", "timed-out", "canceled"]),
  startedAt: Schema.String.check(Schema.isMaxLength(40)),
  endedAt: Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))),
  stepStartedAt: Schema.String.check(Schema.isMaxLength(40)),
  stepTimeoutSeconds: Schema.NullOr(Schema.Int),
});
export type DesktopSsmJob = typeof DesktopSsmJob.Type;

export const DesktopSsmActions = Schema.Struct({
  start: Schema.Boolean,
  stop: Schema.Boolean,
  reconnect: Schema.Boolean,
  loginAndStart: Schema.Boolean,
});
export type DesktopSsmActions = typeof DesktopSsmActions.Type;

/**
 * The tunnel process this app owns for a connection. `sessionId` is the AWS session it started
 * with, which an edit saved meanwhile does not change; `since` is when the process started.
 */
export const DesktopSsmTunnel = Schema.Struct({
  sessionId: DesktopAwsSessionId,
  since: Schema.String.check(Schema.isMaxLength(40)),
  /** The session it started with has expired: the process still lives and is being stopped. */
  ended: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** A stop of this process did not finish in its time limit, and the process still lives. */
  stopFailed: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type DesktopSsmTunnel = typeof DesktopSsmTunnel.Type;

/**
 * The server port a connection still forwards to and the one the host now serves on, as the
 * desktop found it (3773 and 3780 since 0.15). The view carries it only while a move is recorded.
 */
export const DesktopSsmServerPortMove = Schema.Struct({
  from: PortSchema,
  to: PortSchema,
});
export type DesktopSsmServerPortMove = typeof DesktopSsmServerPortMove.Type;

export const DesktopSsmConnectionView = Schema.Struct({
  config: DesktopSsmConnectionConfig,
  state: DesktopSsmConnectionState,
  since: Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))),
  ports: Schema.Array(DesktopSsmPortView).check(Schema.isMaxLength(64)),
  cloud: DesktopSsmCloudLink,
  lastError: Schema.NullOr(DesktopSsmError),
  actions: DesktopSsmActions,
  job: Schema.NullOr(DesktopSsmJob),
  /** Null when no tunnel process lives, which is not the same as a state other than `up`. */
  tunnel: Schema.NullOr(DesktopSsmTunnel).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** Absent when no move is recorded, and from a desktop that predates it. */
  serverPortMove: Schema.optionalKey(DesktopSsmServerPortMove),
});
export type DesktopSsmConnectionView = typeof DesktopSsmConnectionView.Type;

export const DesktopSsmMachineSource = Schema.Literals(["machines-json", "ssh-config"]);
export type DesktopSsmMachineSource = typeof DesktopSsmMachineSource.Type;

/**
 * A machine the desktop found in `~/.ahrena-console/machines.json` or `~/.ssh/config`. Its commands
 * stay in the desktop: the view carries the state and the actions, never an argv or a path. `cloud`
 * is null when no AWS session of the app is linked to it.
 */
export const DesktopSsmMachineView = Schema.Struct({
  id: DesktopSsmConnectionId,
  label: DesktopSsmLabel,
  source: DesktopSsmMachineSource,
  port: Schema.NullOr(PortSchema),
  state: DesktopSsmConnectionState,
  since: Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))),
  /** The machine's own `port` first, then every other one its tunnel forwards, which only report. */
  ports: Schema.Array(DesktopSsmPortView).check(Schema.isMaxLength(64)),
  cloud: Schema.NullOr(DesktopSsmCloudLink),
  lastError: Schema.NullOr(DesktopSsmError),
  actions: DesktopSsmActions,
  job: Schema.NullOr(DesktopSsmJob),
  /** The machine's source cannot be read now (invalid machines.json, unreadable ssh config): no run can start or stop it. */
  sourceUnreadable: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type DesktopSsmMachineView = typeof DesktopSsmMachineView.Type;

export const DesktopSsmProblem = Schema.Literals([
  "unknown-connection",
  "connection-exists",
  "too-many-connections",
  "port-conflict",
  "unknown-session",
  "busy",
  "not-allowed",
  "storage-unavailable",
]);
export type DesktopSsmProblem = typeof DesktopSsmProblem.Type;

export const DesktopSsmState = Schema.Struct({
  status: Schema.Literals(["disabled", "idle"]),
  connections: Schema.Array(DesktopSsmConnectionView).check(Schema.isMaxLength(64)),
  problem: Schema.NullOr(DesktopSsmProblem),
  /** Optional so a reader built before machines existed still decodes and compiles. */
  machines: Schema.optionalKey(Schema.Array(DesktopSsmMachineView).check(Schema.isMaxLength(64))),
  /** The saved connections could not be read; nothing is written over that file. */
  storeUnreadable: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type DesktopSsmState = typeof DesktopSsmState.Type;

export const DesktopSsmAction = Schema.Union([
  Schema.Struct({ action: Schema.Literal("save-connection"), config: DesktopSsmConnectionConfig }),
  Schema.Struct({
    action: Schema.Literal("update-connection"),
    config: DesktopSsmConnectionConfig,
  }),
  Schema.Struct({ action: Schema.Literal("remove-connection"), id: DesktopSsmConnectionId }),
  Schema.Struct({ action: Schema.Literal("start"), id: DesktopSsmConnectionId }),
  Schema.Struct({ action: Schema.Literal("stop"), id: DesktopSsmConnectionId }),
  Schema.Struct({ action: Schema.Literal("reconnect"), id: DesktopSsmConnectionId }),
  Schema.Struct({ action: Schema.Literal("login-and-start"), id: DesktopSsmConnectionId }),
  Schema.Struct({ action: Schema.Literal("cancel"), id: DesktopSsmConnectionId }),
]);
export type DesktopSsmAction = typeof DesktopSsmAction.Type;

/** What the person asks for when they import from `~/.ssh/config`: the session and region the hosts will use. */
export const DesktopSsmSshConfigRequest = Schema.Struct({
  sessionId: DesktopAwsSessionId,
  region: DesktopAwsRegion,
});
export type DesktopSsmSshConfigRequest = typeof DesktopSsmSshConfigRequest.Type;

/** Why a part of a `Host` entry was not imported; never the text of the file. */
export const DesktopSsmSshConfigIssueReason = Schema.Literals([
  "no-user",
  "bad-alias",
  "invalid-forward",
  "forward-not-local",
  "identity-not-absolute",
  "invalid",
]);
export type DesktopSsmSshConfigIssueReason = typeof DesktopSsmSshConfigIssueReason.Type;

export const DesktopSsmSshConfigIssue = Schema.Struct({
  alias: Schema.String.check(Schema.isMaxLength(256)),
  reason: DesktopSsmSshConfigIssueReason,
});
export type DesktopSsmSshConfigIssue = typeof DesktopSsmSshConfigIssue.Type;

/** A `Host` entry that can be saved as it is: the config is ready for `save-connection`. */
export const DesktopSsmSshConfigHost = Schema.Struct({
  alias: Schema.String.check(Schema.isMaxLength(256)),
  config: DesktopSsmConnectionConfig,
});
export type DesktopSsmSshConfigHost = typeof DesktopSsmSshConfigHost.Type;

/**
 * The read-only view of `~/.ssh/config`. `proxyCommand` is the single line to paste under a
 * `Host` entry so `ssh` reaches the node through the app; it is null where no launcher exists.
 */
export const DesktopSsmSshConfigImport = Schema.Struct({
  status: Schema.Literals(["ok", "missing", "unreadable", "disabled"]),
  hosts: Schema.Array(DesktopSsmSshConfigHost).check(Schema.isMaxLength(256)),
  issues: Schema.Array(DesktopSsmSshConfigIssue).check(Schema.isMaxLength(512)),
  /** Hosts that name no managed instance, or a name too long: counted, never listed. */
  skipped: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  proxyCommand: Schema.NullOr(Schema.String.check(Schema.isMaxLength(2048))),
});
export type DesktopSsmSshConfigImport = typeof DesktopSsmSshConfigImport.Type;

/** The session and region whose online managed machines the person asks to list. */
export const DesktopSsmMachineSearchRequest = Schema.Struct({
  sessionId: DesktopAwsSessionId,
  region: DesktopAwsRegion,
});
export type DesktopSsmMachineSearchRequest = typeof DesktopSsmMachineSearchRequest.Type;

/** One online managed machine. The name and platform are what SSM reports, cleaned and bounded. */
export const DesktopSsmMachine = Schema.Struct({
  id: DesktopSsmTargetId,
  name: Schema.NullOr(Schema.String.check(Schema.isMaxLength(64))),
  platform: Schema.NullOr(Schema.String.check(Schema.isMaxLength(32))),
});
export type DesktopSsmMachine = typeof DesktopSsmMachine.Type;

/** Why a search failed, as a closed list. Never a line of what AWS answered. */
export const DesktopSsmMachineSearchFailure = Schema.Literals([
  "expired",
  "denied",
  "timed-out",
  "failed",
]);
export type DesktopSsmMachineSearchFailure = typeof DesktopSsmMachineSearchFailure.Type;

/**
 * The outcome of a search: the machines found (`truncated` when the list was cut at its bound),
 * a reason it failed, or `disabled` while the Labs flag is off.
 */
export const DesktopSsmMachineSearch = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ok"),
    machines: Schema.Array(DesktopSsmMachine).check(Schema.isMaxLength(200)),
    truncated: Schema.Boolean,
  }),
  Schema.Struct({ status: Schema.Literal("error"), reason: DesktopSsmMachineSearchFailure }),
  Schema.Struct({ status: Schema.Literal("disabled") }),
]);
export type DesktopSsmMachineSearch = typeof DesktopSsmMachineSearch.Type;
