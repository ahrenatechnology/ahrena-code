import * as Schema from "effect/Schema";

export const DesktopAwsProfileName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
);
export const DesktopAwsProfile = Schema.Struct({
  name: DesktopAwsProfileName,
  state: Schema.Literals([
    "unchecked",
    "checking",
    "signing-in",
    "cancelling",
    "ready",
    "cancelled",
    "failed",
  ]),
  accountId: Schema.NullOr(Schema.String.check(Schema.isPattern(/^\d{12}$/))),
});
export const DesktopAwsState = Schema.Struct({
  status: Schema.Literals(["disabled", "unchecked", "available", "unavailable", "unsupported-cli"]),
  profiles: Schema.Array(DesktopAwsProfile).check(Schema.isMaxLength(128)),
  activeProfile: Schema.NullOr(DesktopAwsProfileName),
  problem: Schema.NullOr(
    Schema.Literals(["busy", "unknown-profile", "not-sso", "failed", "cancelled"]),
  ),
});
export type DesktopAwsState = typeof DesktopAwsState.Type;
export const DesktopAwsAction = Schema.Struct({
  profileName: DesktopAwsProfileName,
  action: Schema.Literals(["sign-in", "verify", "cancel"]),
});
export type DesktopAwsAction = typeof DesktopAwsAction.Type;
