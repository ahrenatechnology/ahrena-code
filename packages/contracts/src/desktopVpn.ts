import * as Schema from "effect/Schema";
import { EnvironmentId } from "./baseSchemas.ts";

/** The name a person sees. Environment bindings in the client settings refer to it. */
export const DesktopVpnProfileName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
);
export const DesktopVpnBinding = Schema.Struct({
  environmentId: EnvironmentId,
  profileName: DesktopVpnProfileName,
});
export const DesktopVpnBindings = Schema.Array(DesktopVpnBinding).check(Schema.isMaxLength(256));

/** Stable key of an imported profile. Every profile action carries one, as the AWS ones carry a session id. */
export const DesktopVpnProfileId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
);
export type DesktopVpnProfileId = typeof DesktopVpnProfileId.Type;

/** Largest .ovpn accepted. The helper refuses a larger one too. */
export const DESKTOP_VPN_MAX_PROFILE_BYTES = 512 * 1024;
export const DESKTOP_VPN_MAX_PROFILES = 64;

/** How a profile's username, password and verification code are kept: asked each time, or stored encrypted. */
export const DesktopVpnCredentialMode = Schema.Literals(["ask", "stored"]);
export type DesktopVpnCredentialMode = typeof DesktopVpnCredentialMode.Type;

/** Why an import was refused. The engine's own message is never part of it: it can carry paths. */
export const DesktopVpnImportReason = Schema.Literals([
  "not-a-profile",
  "too-large",
  "no-server",
  "external-files",
  "runs-commands",
  "unsupported-directive",
  "duplicate",
  "too-many-profiles",
  "storage-unavailable",
]);
export type DesktopVpnImportReason = typeof DesktopVpnImportReason.Type;

export const DesktopVpnImportRefusal = Schema.Struct({
  fileName: Schema.String.check(Schema.isMaxLength(256)),
  reason: DesktopVpnImportReason,
  /** The directive (or profile name, for a duplicate) the reason is about. */
  subject: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
});
export type DesktopVpnImportRefusal = typeof DesktopVpnImportRefusal.Type;

/**
 * Stable codes the screen maps to its own text. The first five are the helper's failure codes,
 * the next the helper's error codes; the rest are the app's, among them the three ways a browser sign-in ends without a tunnel. `unknown` stands for a value a newer
 * helper sends that this build has no text for. A helper message or detail never appears here.
 */
export const DesktopVpnReason = Schema.Literals([
  "auth_failed",
  "engine_fatal",
  "engine_exited",
  "management_timeout",
  "management_unavailable",
  "unauthorized",
  "invalid_profile",
  "busy",
  "not_running",
  "no_prompt",
  "invalid_answer",
  "engine_unavailable",
  "helper_replaced",
  "too_many_connections",
  "internal",
  "helper_unreachable",
  "federated_unavailable",
  "sign_in_port_busy",
  "sign_in_timed_out",
  "sign_in_refused",
  "unknown",
]);
export type DesktopVpnReason = typeof DesktopVpnReason.Type;

/**
 * A browser sign-in that ended without a tunnel is not a failure of the connection: the screen and
 * the tray show the profile as disconnected, the screen with a warning. Every other reason is an error.
 */
export function isSignInNotFinished(reason: DesktopVpnReason): boolean {
  switch (reason) {
    case "federated_unavailable":
    case "sign_in_port_busy":
    case "sign_in_timed_out":
    case "sign_in_refused":
      return true;
    case "auth_failed":
    case "engine_fatal":
    case "engine_exited":
    case "management_timeout":
    case "management_unavailable":
    case "unauthorized":
    case "invalid_profile":
    case "busy":
    case "not_running":
    case "no_prompt":
    case "invalid_answer":
    case "engine_unavailable":
    case "helper_replaced":
    case "too_many_connections":
    case "internal":
    case "helper_unreachable":
    case "unknown":
      return false;
  }
}

/** What the engine is waiting for. `challenge` is the text the VPN server sent, a prompt and never a secret. */
export const DesktopVpnPrompt = Schema.Struct({
  kind: Schema.Literals(["auth", "private_key", "dynamic_challenge"]),
  challenge: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
  echo: Schema.Boolean,
});
export type DesktopVpnPrompt = typeof DesktopVpnPrompt.Type;

const Timestamp = Schema.String.check(Schema.isMaxLength(40));

export const DesktopVpnConnection = Schema.Union([
  Schema.Struct({ phase: Schema.Literal("disconnected") }),
  Schema.Struct({ phase: Schema.Literal("connecting") }),
  Schema.Struct({ phase: Schema.Literal("awaiting-input"), prompt: DesktopVpnPrompt }),
  /** A federated (AWS Client VPN SAML) profile is waiting for the sign-in in the browser. */
  Schema.Struct({ phase: Schema.Literal("awaiting-browser") }),
  Schema.Struct({
    phase: Schema.Literal("connected"),
    /** The address the VPN assigned to this computer, when it could be read. */
    ip: Schema.NullOr(Schema.String.check(Schema.isMaxLength(64))),
    since: Timestamp,
  }),
  /** The link dropped after being up; `since` is when it dropped. */
  Schema.Struct({ phase: Schema.Literal("reconnecting"), since: Timestamp }),
  Schema.Struct({ phase: Schema.Literal("disconnecting") }),
  Schema.Struct({
    phase: Schema.Literal("error"),
    reason: DesktopVpnReason,
    /** True when the error ended a link that was up or reconnecting; absent in older states. */
    dropped: Schema.optionalKey(Schema.Boolean),
    /** True while an engine may still run, so Disconnect is offered to stop it; absent in older states. */
    engineRunning: Schema.optionalKey(Schema.Boolean),
  }),
]);
export type DesktopVpnConnection = typeof DesktopVpnConnection.Type;

/** One imported profile. It carries no profile text, no username, no password and no code. */
export const DesktopVpnProfileEntry = Schema.Struct({
  id: DesktopVpnProfileId,
  name: DesktopVpnProfileName,
  fileName: Schema.String.check(Schema.isMaxLength(256)),
  importedAt: Timestamp,
  /** AWS Client VPN with SAML (`auth-federate`): the sign-in is in the browser, not a dialog. */
  federated: Schema.Boolean,
  /** The profile asks for a username and password (`auth-user-pass`). */
  needsCredentials: Schema.Boolean,
  credentials: DesktopVpnCredentialMode,
  /** Whether a username and password are stored for this profile. */
  credentialsStored: Schema.Boolean,
  connection: DesktopVpnConnection,
});
export type DesktopVpnProfileEntry = typeof DesktopVpnProfileEntry.Type;

export const DesktopVpnProblem = Schema.Literals([
  "busy",
  "unknown-profile",
  "other-vpn-active",
  "not-connected",
  "helper-not-approved",
  "storage-unavailable",
  "invalid-answer",
]);
export type DesktopVpnProblem = typeof DesktopVpnProblem.Type;

/** `outside-applications`: this copy does not run from /Applications, so it neither registers the helper nor connects. */
export const DesktopVpnHelperStatus = Schema.Literals([
  "unknown",
  "approved",
  "approval-pending",
  "not-installed",
  "outside-applications",
]);
export type DesktopVpnHelperStatus = typeof DesktopVpnHelperStatus.Type;

export const DesktopVpnState = Schema.Struct({
  status: Schema.Literals(["disabled", "unsupported", "ready"]),
  /** Whether macOS has approved the privileged helper (System Settings > Login Items). */
  helper: DesktopVpnHelperStatus,
  /** The version of the app copy the running helper belongs to, once it has answered. */
  helperVersion: Schema.optionalKey(Schema.String),
  profiles: Schema.Array(DesktopVpnProfileEntry).check(
    Schema.isMaxLength(DESKTOP_VPN_MAX_PROFILES),
  ),
  /** The last import that was refused, until the next import. */
  importRefusal: Schema.NullOr(DesktopVpnImportRefusal),
  problem: Schema.NullOr(DesktopVpnProblem),
  environments: Schema.Array(
    Schema.Struct({ environmentId: EnvironmentId, label: Schema.String }),
  ).check(Schema.isMaxLength(256)),
  bindings: DesktopVpnBindings,
});
export type DesktopVpnState = typeof DesktopVpnState.Type;

const Secret = Schema.String.check(Schema.isMaxLength(1024));

export const DesktopVpnAction = Schema.Union([
  /**
   * Asks the main process to import a profile. It carries no file name and no text: the main
   * process opens the file picker, reads the file itself and asks the person to confirm the servers.
   */
  Schema.Struct({ action: Schema.Literal("import") }),
  Schema.Struct({ action: Schema.Literal("remove"), profileId: DesktopVpnProfileId }),
  Schema.Struct({ action: Schema.Literal("connect"), profileId: DesktopVpnProfileId }),
  /** Also cancels a connection that has not finished. */
  Schema.Struct({ action: Schema.Literal("disconnect"), profileId: DesktopVpnProfileId }),
  /** Answers the prompt in the profile's `awaiting-input` phase. Held in memory unless `remember`. */
  Schema.Struct({
    action: Schema.Literal("answer"),
    profileId: DesktopVpnProfileId,
    username: Schema.optionalKey(Secret),
    password: Schema.optionalKey(Secret),
    challengeResponse: Schema.optionalKey(Secret),
    remember: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("set-credential-mode"),
    profileId: DesktopVpnProfileId,
    mode: DesktopVpnCredentialMode,
  }),
  Schema.Struct({ action: Schema.Literal("forget-credentials"), profileId: DesktopVpnProfileId }),
  /** Reads the helper's approval again. */
  Schema.Struct({ action: Schema.Literal("check-helper") }),
  Schema.Struct({ action: Schema.Literal("open-helper-settings") }),
]);
export type DesktopVpnAction = typeof DesktopVpnAction.Type;
