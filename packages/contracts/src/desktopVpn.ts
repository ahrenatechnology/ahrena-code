import * as Schema from "effect/Schema";

export const DesktopVpnProfile = Schema.Struct({
  name: Schema.String.check(Schema.isMaxLength(256)),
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
});
export type DesktopVpnState = typeof DesktopVpnState.Type;
