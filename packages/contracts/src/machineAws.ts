import * as Schema from "effect/Schema";

import { EnvironmentId } from "./baseSchemas.ts";

/*
 * What a machine reports about its AWS SSO sessions, and the sign-in a client may run there. The
 * caps mirror `sanitizeAwsConnector` in `@t3tools/shared/machineAws`, so nothing it keeps can fail
 * a check here. A profile's account id and role name cross; no token, client secret or cache
 * content has a field, and a field not named below does not cross the wire.
 */

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const IsoInstant = Text(40);

/** The shape `SAFE_CLI_NAME` in `@t3tools/shared/machineAws` allows on the `aws` command line. */
export const MachineAwsSessionName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/),
);
export type MachineAwsSessionName = typeof MachineAwsSessionName.Type;

export const MachineAwsSessionState = Schema.Literals([
  "valid",
  "expiring",
  "expired",
  "never",
  "unknown",
]);
export type MachineAwsSessionState = typeof MachineAwsSessionState.Type;

export const MachineAwsConfigFileFailure = Schema.Literals([
  "unreadable",
  "invalid-section-header",
  "expected-key-value",
  "key-outside-section",
]);
export type MachineAwsConfigFileFailure = typeof MachineAwsConfigFileFailure.Type;

export const MachineAwsConnectorState = Schema.Literals([
  "missing-cli",
  "unsupported-cli",
  "not-configured",
  "valid",
  "expiring",
  "expired",
  "never",
  "unknown",
]);
export type MachineAwsConnectorState = typeof MachineAwsConnectorState.Type;

export const MachineAwsLoginState = Schema.Literals([
  "idle",
  "running",
  "succeeded",
  "failed",
  "timed-out",
  "canceled",
]);
export type MachineAwsLoginState = typeof MachineAwsLoginState.Type;

/** What the person types at the link: only these three fields of the CLI's output are kept. */
export const MachineAwsDeviceCode = Schema.Struct({
  verificationUri: Text(2048).check(Schema.isPattern(/^https:\/\//)),
  userCode: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/)),
  expiresAt: IsoInstant,
});
export type MachineAwsDeviceCode = typeof MachineAwsDeviceCode.Type;

/** A session's sign-in as the read-scoped `sessions` answer shows it: never with a code. */
export const MachineAwsSessionLogin = Schema.Struct({
  state: MachineAwsLoginState,
  mode: Schema.NullOr(Schema.Literal("device-code")),
  startedAt: Schema.NullOr(IsoInstant),
  endedAt: Schema.NullOr(IsoInstant),
  timeoutSeconds: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3600 }))),
  exitCode: Schema.NullOr(Schema.Int),
});
export type MachineAwsSessionLogin = typeof MachineAwsSessionLogin.Type;

/** A sign-in command's answer: the session's login plus the code, which needs `settings:write`. */
export const MachineAwsLogin = Schema.Struct({
  ...MachineAwsSessionLogin.fields,
  /** Present only while the sign-in runs; the client drops it unless its portal is the session's. */
  deviceCode: Schema.NullOr(MachineAwsDeviceCode),
});
export type MachineAwsLogin = typeof MachineAwsLogin.Type;

/** An AWS account id is twelve digits; the sanitizer keeps nothing else. */
export const MachineAwsAccountId = Schema.String.check(Schema.isPattern(/^[0-9]{12}$/));
export type MachineAwsAccountId = typeof MachineAwsAccountId.Type;

/** The role (permission set) name an `sso_role_name` holds; AWS names are at most 64 characters. */
export const MachineAwsRoleName = Text(64);
export type MachineAwsRoleName = typeof MachineAwsRoleName.Type;

export const MachineAwsProfile = Schema.Struct({
  name: Text(128),
  region: Schema.NullOr(Text(64)),
  /** Absent when the profile sets no `sso_account_id`, and on an older server's answer. */
  accountId: Schema.optionalKey(MachineAwsAccountId),
  /** Absent when the profile sets no `sso_role_name`, and on an older server's answer. */
  roleName: Schema.optionalKey(MachineAwsRoleName),
});
export type MachineAwsProfile = typeof MachineAwsProfile.Type;

export const MachineAwsSession = Schema.Struct({
  name: Text(128),
  kind: Schema.Literals(["sso-session", "legacy"]),
  startUrlHost: Schema.NullOr(Text(253)),
  region: Schema.NullOr(Text(64)),
  loginSupported: Schema.Boolean,
  state: MachineAwsSessionState,
  expiresAt: Schema.NullOr(IsoInstant),
  checkedAt: Schema.NullOr(IsoInstant),
  profiles: Schema.Array(MachineAwsProfile).check(Schema.isMaxLength(100)),
  login: MachineAwsSessionLogin,
  /**
   * `silent`: the machine renews before expiry from the CLI's refresh token, without a browser.
   * `needs-login`: a legacy profile, or a renewal that failed; absent on an older server's answer.
   */
  renewal: Schema.optionalKey(Schema.Literals(["silent", "needs-login"])),
  /** The CLI can renew the cached token without a sign-in; absent on an older server's answer. */
  refreshable: Schema.optionalKey(Schema.Boolean),
});
export type MachineAwsSession = typeof MachineAwsSession.Type;

export const MachineAwsConnector = Schema.Struct({
  state: MachineAwsConnectorState,
  cli: Schema.Struct({
    found: Schema.Boolean,
    version: Schema.NullOr(Schema.Int),
    deviceCodeSupported: Schema.Boolean,
  }),
  configFile: Schema.Struct({
    status: Schema.Literals(["ok", "missing", "error"]),
    error: Schema.optionalKey(
      Schema.Struct({ line: Schema.Int, reason: MachineAwsConfigFileFailure }),
    ),
  }),
  sessions: Schema.Array(MachineAwsSession).check(Schema.isMaxLength(100)),
  /** Profiles the machine's config holds that the app does not manage, by name only. */
  outOfScope: Schema.Array(
    Schema.Struct({
      name: Text(128),
      reason: Schema.Literals(["no-sso", "missing-sso-session"]),
    }),
  ).check(Schema.isMaxLength(100)),
});
export type MachineAwsConnector = typeof MachineAwsConnector.Type;

export const MachineAwsSignInInput = Schema.Struct({ session: MachineAwsSessionName });
export type MachineAwsSignInInput = typeof MachineAwsSignInInput.Type;

export const MachineAwsSignInStarted = Schema.Struct({
  status: Schema.Literals(["started", "already-running"]),
  login: MachineAwsLogin,
});
export type MachineAwsSignInStarted = typeof MachineAwsSignInStarted.Type;

/**
 * Sign-in to all, on one machine: `renewed` when every profile of the session renewed silently,
 * otherwise the device-code sign-in's own answer. The web calls it once per machine.
 */
export const MachineAwsSignInAllStarted = Schema.Struct({
  status: Schema.Literals(["renewed", "started", "already-running"]),
  login: MachineAwsLogin,
});
export type MachineAwsSignInAllStarted = typeof MachineAwsSignInAllStarted.Type;

export const MachineAwsSignInEnded = Schema.Struct({ login: MachineAwsLogin });
export type MachineAwsSignInEnded = typeof MachineAwsSignInEnded.Type;

export const MachineAwsSignInFailure = Schema.Literals([
  "unknown",
  "invalid-file",
  "cli-missing",
  "cli-unsupported",
  "device-code-unsupported",
  "name-not-supported",
  "not-running",
]);
export type MachineAwsSignInFailure = typeof MachineAwsSignInFailure.Type;

/** A refusal carries a reason code only, never the CLI's or the filesystem's own text. */
export class MachineAwsSignInError extends Schema.TaggedError<MachineAwsSignInError>()(
  "MachineAwsSignInError",
  {
    reason: MachineAwsSignInFailure,
  },
) {
  override get message(): string {
    return `The AWS sign-in was refused: ${this.reason}.`;
  }
}

export const MachineAwsMachine = Schema.Struct({
  kind: Schema.Literals(["local", "environment"]),
  environmentId: Schema.NullOr(EnvironmentId),
  /** The environment's name; null for the local machine, whose name the screen words itself. */
  label: Schema.NullOr(Text(128)),
});
export type MachineAwsMachine = typeof MachineAwsMachine.Type;

export const MachineAwsRow = Schema.Struct({
  machine: MachineAwsMachine,
  name: Text(128),
  state: MachineAwsSessionState,
  expiresAt: Schema.NullOr(IsoInstant),
  /** Absent where the machine did not say. */
  refreshable: Schema.optionalKey(Schema.Boolean),
  signingIn: Schema.Boolean,
  signInAvailable: Schema.Boolean,
  deviceCode: Schema.NullOr(MachineAwsDeviceCode),
});
export type MachineAwsRow = typeof MachineAwsRow.Type;
