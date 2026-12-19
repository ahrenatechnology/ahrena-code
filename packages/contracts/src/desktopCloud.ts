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
export const DesktopAwsAccountName = Schema.String.check(Schema.isMaxLength(256));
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

/** An `sso-session` found in `~/.aws/config`, with the profiles that point at it. */
export const DesktopAwsImportableSession = Schema.Struct({
  name: DesktopAwsSessionId,
  startUrl: DesktopAwsStartUrl,
  region: DesktopAwsRegion,
  profiles: Schema.Array(DesktopAwsProfile).check(Schema.isMaxLength(200)),
});
export type DesktopAwsImportableSession = typeof DesktopAwsImportableSession.Type;

export const DesktopAwsAccount = Schema.Struct({
  accountId: DesktopAwsAccountId,
  accountName: DesktopAwsAccountName,
});
export type DesktopAwsAccount = typeof DesktopAwsAccount.Type;

export const DesktopAwsProblem = Schema.Literals([
  "busy",
  "unknown-selection",
  "unknown-session",
  "session-exists",
  "too-many-sessions",
  "denied",
  "expired",
  "failed",
  "cancelled",
  "storage-unavailable",
]);
export type DesktopAwsProblem = typeof DesktopAwsProblem.Type;

/** One IAM Identity Center session. It carries no token and no credential. */
export const DesktopAwsSessionEntry = Schema.Struct({
  id: DesktopAwsSessionId,
  setup: DesktopAwsSetup,
  status: Schema.Literals(["signed-out", "signing-in", "valid", "expired", "storage-unavailable"]),
  expiresAt: Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))),
  profiles: Schema.Array(DesktopAwsProfile).check(Schema.isMaxLength(200)),
  /** The account name is what AWS listed when the role was chosen; absent when it listed none. */
  activeProfile: Schema.NullOr(
    Schema.Struct({
      accountId: DesktopAwsAccountId,
      roleName: DesktopAwsRoleName,
      accountName: Schema.optionalKey(DesktopAwsAccountName),
    }),
  ),
  problem: Schema.NullOr(DesktopAwsProblem),
});
export type DesktopAwsSessionEntry = typeof DesktopAwsSessionEntry.Type;

/** The one sign-in in progress. The device user code is short-lived and typed in the browser. */
export const DesktopAwsFlow = Schema.Struct({
  sessionId: DesktopAwsSessionId,
  step: Schema.Literals(["working", "device-code", "choosing-account", "choosing-role"]),
  deviceCode: Schema.NullOr(
    Schema.Struct({
      userCode: Schema.String.check(Schema.isMaxLength(32)),
      verificationUri: Schema.String.check(Schema.isMaxLength(512)),
      /** ISO instant AWS stops accepting the code, like a session's `expiresAt`. */
      expiresAt: Schema.String.check(Schema.isMaxLength(40)),
    }),
  ),
  accounts: Schema.Array(DesktopAwsAccount).check(Schema.isMaxLength(500)),
  selectedAccountId: Schema.NullOr(DesktopAwsAccountId),
  roles: Schema.Array(DesktopAwsRoleName).check(Schema.isMaxLength(200)),
});
export type DesktopAwsFlow = typeof DesktopAwsFlow.Type;

export const DesktopAwsState = Schema.Struct({
  status: Schema.Literals(["disabled", "idle", "signing-in"]),
  sessions: Schema.Array(DesktopAwsSessionEntry).check(Schema.isMaxLength(32)),
  importable: Schema.Array(DesktopAwsImportableSession).check(Schema.isMaxLength(32)),
  flow: Schema.NullOr(DesktopAwsFlow),
  problem: Schema.NullOr(DesktopAwsProblem),
});
export type DesktopAwsState = typeof DesktopAwsState.Type;

export const DesktopAwsAction = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("add-session"),
    sessionId: DesktopAwsSessionId,
    startUrl: DesktopAwsStartUrl,
    region: DesktopAwsRegion,
  }),
  Schema.Struct({ action: Schema.Literal("remove-session"), sessionId: DesktopAwsSessionId }),
  Schema.Struct({ action: Schema.Literal("import") }),
  Schema.Struct({ action: Schema.Literal("sign-in"), sessionId: DesktopAwsSessionId }),
  Schema.Struct({ action: Schema.Literal("cancel"), sessionId: DesktopAwsSessionId }),
  Schema.Struct({
    action: Schema.Literal("select-account"),
    sessionId: DesktopAwsSessionId,
    accountId: DesktopAwsAccountId,
  }),
  Schema.Struct({
    action: Schema.Literal("select-role"),
    sessionId: DesktopAwsSessionId,
    accountId: DesktopAwsAccountId,
    roleName: DesktopAwsRoleName,
  }),
  Schema.Struct({ action: Schema.Literal("verify"), sessionId: DesktopAwsSessionId }),
  Schema.Struct({ action: Schema.Literal("sign-out"), sessionId: DesktopAwsSessionId }),
]);
export type DesktopAwsAction = typeof DesktopAwsAction.Type;
