import * as Schema from "effect/Schema";

import { ForwardCompatibleArray, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

/** Where a row's value comes from; which source wins is in docs/user/provider-settings.md. */
export const ProviderSettingSource = Schema.Literals([
  "providerFile",
  "hostEnv",
  "appSetting",
  "providerDefault",
  "notExposed",
]);
export type ProviderSettingSource = typeof ProviderSettingSource.Type;

/**
 * Rows come in this order. An app row's id is its app setting key; `autoCompaction` is edited
 * through the app setting `autoCompactWindow`.
 */
export const ProviderSettingRowId = Schema.Literals([
  "model",
  "reasoningEffort",
  "contextWindow",
  "autoCompaction",
  "permissionMode",
  "sandboxMode",
  "idleCompaction",
  "launchArgs",
  "binaryPath",
]);
export type ProviderSettingRowId = typeof ProviderSettingRowId.Type;

export const ProviderSettingRow = Schema.Struct({
  id: ProviderSettingRowId,
  /** The file key, environment variable or app setting the value is read from. */
  key: Schema.optionalKey(TrimmedNonEmptyString),
  /** Absent when nothing sets it, the provider does not expose it, or it could not be read. */
  value: Schema.optionalKey(Schema.String),
  source: ProviderSettingSource,
  /** Display path of the provider file, `~`-abbreviated under home. */
  sourcePath: Schema.optionalKey(Schema.String),
  editable: Schema.Boolean,
  /** The value exists in its source but could not be read. */
  unreadable: Schema.optionalKey(Schema.Literal(true)),
  /** The setting is set but its value is withheld because it is sensitive or a secret reference. */
  sensitive: Schema.optionalKey(Schema.Literal(true)),
  /** Auto-compaction is turned off, so there is no threshold to show. */
  disabled: Schema.optionalKey(Schema.Literal(true)),
});
export type ProviderSettingRow = typeof ProviderSettingRow.Type;

export const ProviderSettingsFileFailure = Schema.Literals([
  "permissionDenied",
  "invalidContent",
  "unavailable",
]);
export type ProviderSettingsFileFailure = typeof ProviderSettingsFileFailure.Type;

export const ProviderUnreadableFile = Schema.Struct({
  path: Schema.String,
  reason: ProviderSettingsFileFailure,
});
export type ProviderUnreadableFile = typeof ProviderUnreadableFile.Type;

export const ProviderEffectiveSettings = Schema.Struct({
  driver: ProviderDriverKind,
  rows: ForwardCompatibleArray(ProviderSettingRow),
  unreadableFiles: ForwardCompatibleArray(ProviderUnreadableFile),
  /** No provider file, host variable or app setting sets anything. */
  nothingConfigured: Schema.Boolean,
  /** The caller may not change settings, so every row is read-only. */
  limitedPermissions: Schema.Boolean,
});
export type ProviderEffectiveSettings = typeof ProviderEffectiveSettings.Type;

export const ProviderEffectiveSettingsInput = Schema.Struct({
  instanceId: ProviderInstanceId,
});
export type ProviderEffectiveSettingsInput = typeof ProviderEffectiveSettingsInput.Type;

/** The id names no provider instance on this environment, stored or default. */
export class ProviderSettingsInstanceNotFoundError extends Schema.TaggedError<ProviderSettingsInstanceNotFoundError>()(
  "ProviderSettingsInstanceNotFoundError",
  { instanceId: ProviderInstanceId },
) {
  override get message(): string {
    return `Provider instance '${this.instanceId}' does not exist.`;
  }
}
