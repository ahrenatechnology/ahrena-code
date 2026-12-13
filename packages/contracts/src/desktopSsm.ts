import * as Schema from "effect/Schema";
import { DesktopAwsProfileName } from "./desktopCloud.ts";
import { EnvironmentId } from "./baseSchemas.ts";

export const DesktopSsmContext = Schema.Struct({
  profileName: DesktopAwsProfileName,
  accountId: Schema.String.check(Schema.isPattern(/^\d{12}$/)),
  region: Schema.String.check(Schema.isPattern(/^[a-z]{2}(?:-[a-z]+)+-\d+$/)),
});
export type DesktopSsmContext = typeof DesktopSsmContext.Type;
export const DesktopSsmNode = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^(?:i-[a-f0-9]{8,17}|mi-[a-f0-9]{17})$/)),
  status: Schema.Literals(["Online", "ConnectionLost", "Inactive"]),
  platform: Schema.Literals(["Linux", "Windows", "MacOS"]),
});
export const DesktopSsmState = Schema.Struct({
  phase: Schema.Literals([
    "idle",
    "discovering",
    "available",
    "connecting",
    "ready",
    "stopping",
    "failed",
  ]),
  context: Schema.NullOr(DesktopSsmContext),
  nodes: Schema.Array(DesktopSsmNode).check(Schema.isMaxLength(250)),
  truncated: Schema.Boolean,
  tunnel: Schema.NullOr(
    Schema.Struct({
      instanceId: DesktopSsmNode.fields.id,
      httpBaseUrl: Schema.String,
      environmentId: EnvironmentId,
      label: Schema.String,
    }),
  ),
  problem: Schema.NullOr(
    Schema.Literals([
      "disabled",
      "busy",
      "identity-mismatch",
      "unavailable",
      "no-server",
      "unsupported",
      "stopped",
    ]),
  ),
});
export type DesktopSsmState = typeof DesktopSsmState.Type;
export const DesktopSsmAction = Schema.Union([
  Schema.Struct({ action: Schema.Literal("discover"), context: DesktopSsmContext }),
  Schema.Struct({
    action: Schema.Literal("connect"),
    context: DesktopSsmContext,
    instanceId: DesktopSsmNode.fields.id,
    remotePort: Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 })),
    expectedEnvironmentId: Schema.optionalKey(EnvironmentId),
  }),
  Schema.Struct({ action: Schema.Literal("disconnect") }),
]);
export type DesktopSsmAction = typeof DesktopSsmAction.Type;
