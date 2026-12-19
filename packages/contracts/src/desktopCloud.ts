import * as Schema from "effect/Schema";

export const DesktopAwsSessionName = Schema.String.check(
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

export const DesktopAwsImportableSession = Schema.Struct({
  name: DesktopAwsSessionName,
  startUrl: DesktopAwsStartUrl,
  region: DesktopAwsRegion,
});
export type DesktopAwsImportableSession = typeof DesktopAwsImportableSession.Type;

export const DesktopAwsAccount = Schema.Struct({
  accountId: DesktopAwsAccountId,
  accountName: Schema.String.check(Schema.isMaxLength(256)),
});
export type DesktopAwsAccount = typeof DesktopAwsAccount.Type;

export const DesktopAwsSession = Schema.Struct({
  accountId: DesktopAwsAccountId,
  roleName: DesktopAwsRoleName,
  expiresAt: Schema.String.check(Schema.isMaxLength(40)),
});
export type DesktopAwsSession = typeof DesktopAwsSession.Type;

/**
 * What the renderer may see. The device user code is a short-lived code the person types in their
 * browser; no token, secret or credential is part of this shape.
 */
export const DesktopAwsState = Schema.Struct({
  status: Schema.Literals([
    "disabled",
    "needs-setup",
    "signed-out",
    "signing-in",
    "choosing-account",
    "choosing-role",
    "ready",
  ]),
  setup: Schema.NullOr(DesktopAwsSetup),
  importable: Schema.Array(DesktopAwsImportableSession).check(Schema.isMaxLength(32)),
  deviceCode: Schema.NullOr(
    Schema.Struct({
      userCode: Schema.String.check(Schema.isMaxLength(32)),
      verificationUri: Schema.String.check(Schema.isMaxLength(512)),
    }),
  ),
  accounts: Schema.Array(DesktopAwsAccount).check(Schema.isMaxLength(500)),
  selectedAccountId: Schema.NullOr(DesktopAwsAccountId),
  roles: Schema.Array(DesktopAwsRoleName).check(Schema.isMaxLength(200)),
  session: Schema.NullOr(DesktopAwsSession),
  problem: Schema.NullOr(
    Schema.Literals([
      "busy",
      "needs-setup",
      "unknown-selection",
      "denied",
      "expired",
      "failed",
      "cancelled",
      "storage-unavailable",
    ]),
  ),
});
export type DesktopAwsState = typeof DesktopAwsState.Type;

export const DesktopAwsAction = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("configure"),
    startUrl: DesktopAwsStartUrl,
    region: DesktopAwsRegion,
  }),
  Schema.Struct({ action: Schema.Literal("import"), sessionName: DesktopAwsSessionName }),
  Schema.Struct({ action: Schema.Literal("sign-in") }),
  Schema.Struct({ action: Schema.Literal("cancel") }),
  Schema.Struct({ action: Schema.Literal("select-account"), accountId: DesktopAwsAccountId }),
  Schema.Struct({
    action: Schema.Literal("select-role"),
    accountId: DesktopAwsAccountId,
    roleName: DesktopAwsRoleName,
  }),
  Schema.Struct({ action: Schema.Literal("verify") }),
  Schema.Struct({ action: Schema.Literal("sign-out") }),
]);
export type DesktopAwsAction = typeof DesktopAwsAction.Type;
