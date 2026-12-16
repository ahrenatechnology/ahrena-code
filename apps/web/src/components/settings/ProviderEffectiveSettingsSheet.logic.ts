import { IDLE_COMPACTION_MODES, type ProviderSettingRow } from "@t3tools/contracts";

export const IDLE_COMPACTION_CHOICES = [
  "default",
  ...IDLE_COMPACTION_MODES.map((mode) => mode.value),
] as const;
export type IdleChoice = (typeof IDLE_COMPACTION_CHOICES)[number];

function isIdleChoice(value: string): value is IdleChoice {
  return IDLE_COMPACTION_CHOICES.some((choice) => choice === value);
}

export type RowAction = "edit" | "set" | "readOnly" | "editDisabled";

export interface RowGate {
  readonly limitedPermissions: boolean;
  readonly connectionLost: boolean;
}

export type RowValue =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "tokens"; readonly amount: number; readonly compact: boolean }
  | { readonly kind: "idleMode"; readonly mode: IdleChoice }
  | { readonly kind: "hidden" }
  | { readonly kind: "notExposed" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "providerDefault" }
  | { readonly kind: "none" }
  | { readonly kind: "off" };

export type RowStatus = "readOnly" | "outdated" | "notRead";

/** The contract's own pattern for `autoCompactWindow`: empty, or 100,000 to 1,000,000 tokens. */
const COMPACTION_DRAFT_PATTERN = /^(?:|[1-9]\d{5}|1000000)$/;

export function isValidCompactionDraft(draft: string): boolean {
  return COMPACTION_DRAFT_PATTERN.test(draft);
}

function tokenRowValue(row: ProviderSettingRow, value: string): RowValue {
  const amount = Number(value);
  if (!Number.isFinite(amount) || value.trim() === "") return { kind: "text", text: value };
  return { kind: "tokens", amount, compact: row.id === "contextWindow" };
}

function presentValue(row: ProviderSettingRow, value: string): RowValue {
  if (row.id === "contextWindow" || row.id === "autoCompaction") return tokenRowValue(row, value);
  if (row.id === "idleCompaction" && isIdleChoice(value)) return { kind: "idleMode", mode: value };
  return { kind: "text", text: value };
}

/** What a row shows in place of its value. A sensitive value is never read from the row. */
export function rowValue(row: ProviderSettingRow, launchArgsValue: string): RowValue {
  if (row.unreadable) return { kind: "unreadable" };
  if (row.sensitive) return { kind: "hidden" };
  if (row.source === "notExposed") return { kind: "notExposed" };
  if (row.disabled) return { kind: "off" };
  if (row.id === "launchArgs") {
    return launchArgsValue.trim() === ""
      ? { kind: "none" }
      : { kind: "text", text: launchArgsValue };
  }
  if (row.value === undefined || row.value === "") return { kind: "providerDefault" };
  return presentValue(row, row.value);
}

export function rowAction(
  row: ProviderSettingRow,
  gate: RowGate,
  launchArgsValue: string,
): RowAction {
  if (gate.limitedPermissions || !row.editable) return "readOnly";
  if (gate.connectionLost) return "editDisabled";
  const value = rowValue(row, launchArgsValue);
  return value.kind === "none" || value.kind === "providerDefault" ? "set" : "edit";
}

export function rowStatus(
  row: ProviderSettingRow,
  action: RowAction,
  gate: RowGate,
): RowStatus | undefined {
  if (row.unreadable) return "notRead";
  if (action === "editDisabled") return undefined;
  if (gate.connectionLost) return "outdated";
  return action === "readOnly" ? "readOnly" : undefined;
}
