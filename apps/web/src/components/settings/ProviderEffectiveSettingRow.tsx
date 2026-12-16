import type { ProviderSettingRow, ProviderSettingRowId } from "@t3tools/contracts";
import { idleCompactionModeLabel } from "@t3tools/client-runtime/contract-labels";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import type { ReactElement } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  IDLE_COMPACTION_CHOICES,
  isValidCompactionDraft,
  rowAction,
  rowStatus,
  rowValue,
  type RowGate,
  type RowValue,
} from "./ProviderEffectiveSettingsSheet.logic";
import { SettingsRow } from "./settingsLayout";

const ROW_LABELS: Readonly<Record<ProviderSettingRowId, string | Msg>> = {
  model: msg("Model"),
  reasoningEffort: msg("Reasoning effort"),
  contextWindow: msg("Context window"),
  autoCompaction: msg("Automatic compaction after"),
  permissionMode: msg("Permission mode"),
  sandboxMode: msg("Sandbox mode"),
  idleCompaction: msg("Compact idle conversations"),
  launchArgs: msg("Launch arguments"),
  binaryPath: msg("Binary path"),
};

/** Codex names two of these settings differently from Claude. */
const CODEX_ROW_LABELS: Readonly<Partial<Record<ProviderSettingRowId, string | Msg>>> = {
  autoCompaction: msg("Automatic compaction limit"),
  permissionMode: msg("Approval policy"),
};

/** A row the provider does not expose has no value to qualify, so its label drops "after". */
const NOT_EXPOSED_ROW_LABELS: Readonly<Partial<Record<ProviderSettingRowId, string | Msg>>> = {
  autoCompaction: msg("Automatic compaction"),
};

export interface RowEdit {
  readonly rowId: ProviderSettingRowId;
  readonly draft: string;
  readonly phase: "editing" | "saving" | "failed";
}

export interface RowHandlers {
  readonly onEdit: (rowId: ProviderSettingRowId) => void;
  readonly onDraftChange: (draft: string) => void;
  readonly onSave: () => void;
  readonly onCancelEdit: () => void;
  readonly onRestoreDefault: () => void;
}

function useRowLabel(driver: string, row: ProviderSettingRow): string {
  const m = useMessages();
  const notExposed = row.source === "notExposed" ? NOT_EXPOSED_ROW_LABELS[row.id] : undefined;
  return m(
    notExposed ?? (driver === "codex" ? CODEX_ROW_LABELS[row.id] : undefined) ?? ROW_LABELS[row.id],
  );
}

function SourceText({ row }: { readonly row: ProviderSettingRow }) {
  const gt = useGT();
  switch (row.source) {
    case "providerFile":
      return gt`File · ${{ path: row.sourcePath ?? "" }}`;
    case "hostEnv":
      return gt`Host environment variable`;
    case "appSetting":
      return gt`App setting`;
    case "providerDefault":
      return gt`Provider default`;
    case "notExposed":
      return gt`Unknown source`;
  }
}

function useValueLabel(value: RowValue): string {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  switch (value.kind) {
    case "tokens": {
      const amount = value.compact
        ? formatContextWindowTokens(value.amount, locale)
        : new Intl.NumberFormat(locale).format(value.amount);
      return gt`${{ amount }} tokens`;
    }
    case "idleMode":
      return idleCompactionModeLabel(value.mode, m);
    case "text":
      return value.text;
    case "hidden":
      return gt`set, value hidden`;
    case "notExposed":
      return gt`not exposed by the provider`;
    case "unreadable":
      return "--";
    case "providerDefault":
      return gt`provider default`;
    case "none":
      return gt`none`;
    case "off":
      return gt`off`;
  }
}

function RowValueView({ value }: { readonly value: RowValue }) {
  const text = useValueLabel(value);
  if (value.kind !== "text") {
    return <span className="min-w-0 text-sm text-foreground [overflow-wrap:anywhere]">{text}</span>;
  }
  // A long value truncates; its full text is the tooltip.
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="max-w-56 truncate font-mono text-sm text-foreground" />}
      >
        {text}
      </TooltipTrigger>
      <TooltipPopup side="top">{value.text}</TooltipPopup>
    </Tooltip>
  );
}

function RowStatusText({ status }: { readonly status: ReturnType<typeof rowStatus> }) {
  const gt = useGT();
  if (status === "readOnly") return gt`read-only`;
  if (status === "outdated") return gt`outdated`;
  if (status === "notRead") return gt`not read`;
  return null;
}

function RowDescription({
  row,
  driver,
}: {
  readonly row: ProviderSettingRow;
  readonly driver: string;
}) {
  const gt = useGT();
  const kiroWindow = driver === "kiro" && row.id === "contextWindow" && row.source === "notExposed";
  return (
    <>
      <span className="block">
        <SourceText row={row} />
      </span>
      {row.key ? (
        <code className="block text-2xs text-muted-foreground">{gt`key: ${{ key: row.key }}`}</code>
      ) : null}
      {kiroWindow ? (
        <span className="block">{gt`Kiro reports only the usage percentage, not the size.`}</span>
      ) : null}
    </>
  );
}

function IdleCompactionSelect({
  label,
  draft,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly draft: string;
  readonly disabled: boolean;
  readonly onChange: (draft: string) => void;
}) {
  const m = useMessages();
  const current = IDLE_COMPACTION_CHOICES.find((choice) => choice === draft) ?? "default";
  return (
    <Select
      value={current}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next);
      }}
    >
      <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={label}>
        <SelectValue>{idleCompactionModeLabel(current, m)}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        {IDLE_COMPACTION_CHOICES.map((choice) => (
          <SelectItem key={choice} value={choice}>
            {idleCompactionModeLabel(choice, m)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function EditHint({
  rowId,
  invalid,
  hintId,
}: {
  readonly rowId: ProviderSettingRowId;
  readonly invalid: boolean;
  readonly hintId: string;
}) {
  const gt = useGT();
  if (rowId !== "autoCompaction") return null;
  return (
    <p
      id={hintId}
      className={invalid ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
    >
      {invalid
        ? gt`Use a number between 100,000 and 1,000,000.`
        : gt`Between 100,000 and 1,000,000. Empty uses Claude's default.`}
    </p>
  );
}

function EditStatus({
  phase,
  environmentLabel,
  previous,
}: {
  readonly phase: RowEdit["phase"];
  readonly environmentLabel: string;
  readonly previous: string | null;
}) {
  const gt = useGT();
  if (phase === "saving") {
    return (
      <p
        role="status"
        className="text-xs text-muted-foreground"
      >{gt`Saving on ${{ environment: environmentLabel }}...`}</p>
    );
  }
  if (phase !== "failed") return null;
  return (
    <p role="alert" className="text-xs text-destructive">
      {previous === null
        ? gt`Could not save on ${{ environment: environmentLabel }}. The previous value is still in effect.`
        : gt`Could not save on ${{ environment: environmentLabel }}. The previous value (${{ previous: previous }}) is still in effect.`}
    </p>
  );
}

function EditActions({
  edit,
  canSave,
  canRestore,
  handlers,
}: {
  readonly edit: RowEdit;
  readonly canSave: boolean;
  readonly canRestore: boolean;
  readonly handlers: RowHandlers;
}) {
  const gt = useGT();
  const saving = edit.phase === "saving";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="xs" disabled={!canSave || saving} onClick={handlers.onSave}>
        {edit.phase === "failed" ? gt`Try again` : gt`Save`}
      </Button>
      <Button size="xs" variant="outline" disabled={saving} onClick={handlers.onCancelEdit}>
        {gt`Cancel`}
      </Button>
      {canRestore ? (
        <Button
          size="xs"
          variant="ghost-muted"
          className="ms-auto"
          disabled={saving}
          onClick={handlers.onRestoreDefault}
        >
          {gt`Restore default`}
        </Button>
      ) : null}
    </div>
  );
}

function RowEditor({
  row,
  label,
  edit,
  environmentLabel,
  previous,
  handlers,
}: {
  readonly row: ProviderSettingRow;
  readonly label: string;
  readonly edit: RowEdit;
  readonly environmentLabel: string;
  readonly previous: string | null;
  readonly handlers: RowHandlers;
}) {
  const gt = useGT();
  const saving = edit.phase === "saving";
  const compaction = row.id === "autoCompaction";
  const invalid = compaction && !isValidCompactionDraft(edit.draft);
  const hintId = `provider-setting-${row.id}-hint`;
  return (
    <div className="mt-2 space-y-2 pb-2">
      {row.id === "idleCompaction" ? (
        <IdleCompactionSelect
          label={label}
          draft={edit.draft}
          disabled={saving}
          onChange={handlers.onDraftChange}
        />
      ) : (
        <div className="flex items-center gap-2">
          <Input
            size="sm"
            font={compaction ? "mono" : "default"}
            className="max-w-56"
            aria-label={label}
            aria-invalid={invalid || undefined}
            aria-describedby={compaction ? hintId : undefined}
            inputMode={compaction ? "numeric" : undefined}
            spellCheck={false}
            value={edit.draft}
            disabled={saving}
            onChange={(event) => handlers.onDraftChange(event.target.value)}
          />
          {compaction ? <span className="text-xs text-muted-foreground">{gt`tokens`}</span> : null}
        </div>
      )}
      <EditHint rowId={row.id} invalid={invalid} hintId={hintId} />
      <EditStatus phase={edit.phase} environmentLabel={environmentLabel} previous={previous} />
      <EditActions
        edit={edit}
        canSave={!invalid}
        canRestore={row.source === "appSetting"}
        handlers={handlers}
      />
    </div>
  );
}

function RowControl({
  action,
  value,
  onEdit,
}: {
  readonly action: ReturnType<typeof rowAction>;
  readonly value: RowValue;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  return (
    <>
      <RowValueView value={value} />
      {action === "edit" || action === "set" || action === "editDisabled" ? (
        <Button size="xs" variant="outline" disabled={action === "editDisabled"} onClick={onEdit}>
          {action === "set"
            ? gt({ context: "button, sets a setting" })`Set`
            : gt({ context: "button, edits a setting" })`Edit`}
        </Button>
      ) : null}
    </>
  );
}

export function ProviderEffectiveSettingRow({
  row,
  driver,
  gate,
  launchArgsValue,
  environmentLabel,
  edit,
  saved,
  handlers,
}: {
  readonly row: ProviderSettingRow;
  readonly driver: string;
  readonly gate: RowGate;
  readonly launchArgsValue: string;
  readonly environmentLabel: string;
  readonly edit: RowEdit | undefined;
  readonly saved: boolean;
  readonly handlers: RowHandlers;
}): ReactElement {
  const gt = useGT();
  const label = useRowLabel(driver, row);
  const value = rowValue(row, launchArgsValue);
  const action = rowAction(row, gate, launchArgsValue);
  const editing = edit !== undefined && edit.rowId === row.id;
  const valueLabel = useValueLabel(value);
  const previous = value.kind === "text" || value.kind === "tokens" ? valueLabel : null;
  return (
    <SettingsRow
      title={label}
      description={<RowDescription row={row} driver={driver} />}
      status={<RowStatusText status={rowStatus(row, action, gate)} />}
      control={
        editing ? undefined : (
          <RowControl action={action} value={value} onEdit={() => handlers.onEdit(row.id)} />
        )
      }
    >
      {editing ? (
        <RowEditor
          row={row}
          label={label}
          edit={edit}
          environmentLabel={environmentLabel}
          previous={previous}
          handlers={handlers}
        />
      ) : null}
      {saved && !editing ? (
        <p role="status" className="pb-2 text-xs text-muted-foreground">
          {gt`Saved. Applies to new conversations on ${{ environment: environmentLabel }}.`}
        </p>
      ) : null}
    </SettingsRow>
  );
}
