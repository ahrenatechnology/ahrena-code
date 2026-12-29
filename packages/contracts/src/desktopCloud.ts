import * as Schema from "effect/Schema";

export const DesktopAwsSessionId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
);
export const DesktopAwsStartUrl = Schema.String.check(
  Schema.isMaxLength(256),
  Schema.isPattern(/^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(:\d{1,5})?(\/[A-Za-z0-9._~\-/#]*)?$/),
);
export const DesktopAwsRegion = Schema.String.check(
  Schema.isPattern(/^[a-z]{2}(-[a-z]+)+-\d{1,2}$/),
  Schema.isMaxLength(32),
);
export const DesktopAwsAccountId = Schema.String.check(Schema.isPattern(/^\d{12}$/));
export const DesktopAwsRoleName = Schema.String.check(Schema.isPattern(/^[\w+=,.@-]{1,64}$/));

export const DesktopAwsSetup = Schema.Struct({
  startUrl: DesktopAwsStartUrl,
  region: DesktopAwsRegion,
});
export type DesktopAwsSetup = typeof DesktopAwsSetup.Type;

export const DesktopAwsProfile = Schema.Struct({
  name: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128)),
  accountId: DesktopAwsAccountId,
  roleName: DesktopAwsRoleName,
});
export type DesktopAwsProfile = typeof DesktopAwsProfile.Type;

export const DesktopAwsProblem = Schema.Literals([
  "busy",
  "unknown-session",
  "expired",
  "failed",
  "cancelled",
  "unreachable",
  "cli-missing",
  "cli-unsupported",
]);
export type DesktopAwsProblem = typeof DesktopAwsProblem.Type;

/**
 * One AWS CLI SSO session, read from the CLI's own configuration and probed through the CLI. It
 * carries no token and no credential. `profiles` lists the usable profiles, the first being the one
 * the app signs calls with.
 */
export const DesktopAwsSessionEntry = Schema.Struct({
  id: DesktopAwsSessionId,
  setup: DesktopAwsSetup,
  status: Schema.Literals(["signed-out", "signing-in", "valid", "expired"]),
  /** When the CLI's cached access token ends; the CLI renews it, so it is not the session's end. */
  expiresAt: Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))),
  /** The CLI can renew the token without a sign-in; absent on an older desktop's state. */
  refreshable: Schema.optionalKey(Schema.Boolean),
  profiles: Schema.Array(DesktopAwsProfile).check(Schema.isMaxLength(200)),
  activeProfile: Schema.NullOr(
    Schema.Struct({
      accountId: DesktopAwsAccountId,
      roleName: DesktopAwsRoleName,
    }),
  ),
  problem: Schema.NullOr(DesktopAwsProblem),
  /** When the CLI probe that found this sign-in working was run; present only beside `valid`. */
  verifiedAt: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(40))),
});
export type DesktopAwsSessionEntry = typeof DesktopAwsSessionEntry.Type;

/** The one sign-in in progress. The device user code is short-lived and typed in the browser. */
export const DesktopAwsFlow = Schema.Struct({
  sessionId: DesktopAwsSessionId,
  step: Schema.Literals(["working", "device-code"]),
  deviceCode: Schema.NullOr(
    Schema.Struct({
      userCode: Schema.String.check(Schema.isMaxLength(32)),
      /** AWS's `<region>.signin.aws` links carry a long `request_uri`, so the cap is generous. */
      verificationUri: Schema.String.check(Schema.isMaxLength(2048)),
      /** ISO instant AWS stops accepting the code, like a session's `expiresAt`. */
      expiresAt: Schema.String.check(Schema.isMaxLength(40)),
    }),
  ),
});
export type DesktopAwsFlow = typeof DesktopAwsFlow.Type;

export const DesktopAwsState = Schema.Struct({
  status: Schema.Literals(["disabled", "idle", "signing-in"]),
  sessions: Schema.Array(DesktopAwsSessionEntry).check(Schema.isMaxLength(32)),
  /** Names of the profiles the config holds that do not use SSO, so the app does not manage them. */
  outOfScope: Schema.Array(Schema.String.check(Schema.isMaxLength(128))).check(
    Schema.isMaxLength(200),
  ),
  flow: Schema.NullOr(DesktopAwsFlow),
  problem: Schema.NullOr(DesktopAwsProblem),
});
export type DesktopAwsState = typeof DesktopAwsState.Type;

export const DesktopAwsAction = Schema.Union([
  /** Reads the configuration and probes every session again, now. */
  Schema.Struct({ action: Schema.Literal("import") }),
  Schema.Struct({ action: Schema.Literal("sign-in"), sessionId: DesktopAwsSessionId }),
  Schema.Struct({ action: Schema.Literal("cancel"), sessionId: DesktopAwsSessionId }),
]);
export type DesktopAwsAction = typeof DesktopAwsAction.Type;
