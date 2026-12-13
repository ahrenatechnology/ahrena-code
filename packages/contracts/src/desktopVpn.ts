import * as Schema from "effect/Schema";
import { EnvironmentId } from "./baseSchemas.ts";

export const DesktopVpnProfileName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
);
export const DesktopVpnBinding = Schema.Struct({
  environmentId: EnvironmentId,
  profileName: DesktopVpnProfileName,
});
export const DesktopVpnBindings = Schema.Array(DesktopVpnBinding).check(Schema.isMaxLength(256));
export const DesktopVpnAction = Schema.Struct({
  profileName: DesktopVpnProfileName,
  action: Schema.Literals(["connect", "disconnect"]),
});
export type DesktopVpnAction = typeof DesktopVpnAction.Type;
export const DesktopVpnProblem = Schema.Literals([
  "busy",
  "unavailable",
  "missing-profile",
  "missing-environment",
  "other-vpn-active",
  "command-failed",
  "not-confirmed",
]);
export type DesktopVpnProblem = typeof DesktopVpnProblem.Type;
export const DesktopVpnProfile = Schema.Struct({
  name: DesktopVpnProfileName,
  state: Schema.Literals(["connected", "disconnected", "connecting", "unknown"]),
});
export const DesktopVpnState = Schema.Struct({
  status: Schema.Literals([
    "disabled",
    "unsupported",
    "unchecked",
    "not-installed",
    "not-running",
    "available",
    "unavailable",
  ]),
  profiles: Schema.Array(DesktopVpnProfile).check(Schema.isMaxLength(256)),
  checkedAt: Schema.NullOr(Schema.String),
  operation: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        ...DesktopVpnAction.fields,
        phase: Schema.Literals(["running", "unconfirmed"]),
      }),
    ),
  ),
  problem: Schema.optionalKey(Schema.NullOr(DesktopVpnProblem)),
  environments: Schema.optionalKey(
    Schema.Array(Schema.Struct({ environmentId: EnvironmentId, label: Schema.String })),
  ),
  bindings: Schema.optionalKey(DesktopVpnBindings),
});
export type DesktopVpnState = typeof DesktopVpnState.Type;
