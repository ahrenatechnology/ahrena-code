import type {
  ProviderEffectiveSettings,
  ProviderSettingRowId,
  ProviderUnreadableFile,
} from "@t3tools/contracts";
import { select, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { ReactElement, ReactNode, RefObject } from "react";

import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Separator } from "../ui/separator";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Skeleton } from "../ui/skeleton";
import {
  ProviderEffectiveSettingRow,
  type RowEdit,
  type RowHandlers,
} from "./ProviderEffectiveSettingRow";
import { SettingsSection } from "./settingsLayout";

export type { RowEdit } from "./ProviderEffectiveSettingRow";

/** Why the environment could not be reached, as a closed set; the provider's own error never reaches the screen. */
export type UnreachableReason = "timeout" | "refused" | "failed";

export type ProviderEffectiveSettingsView =
  | { readonly status: "loading" }
  | { readonly status: "unreachable"; readonly reason: UnreachableReason }
  | {
      readonly status: "ready";
      readonly settings: ProviderEffectiveSettings;
      /** The time of day of the last read, already formatted for the person. */
      readonly readAtLabel: string;
      /** The connection dropped after this read: the values stay, marked outdated. */
      readonly connectionLost: boolean;
      /** A re-read is in flight; the last values stay on screen. */
      readonly refreshing: boolean;
    };

export interface ProviderEffectiveSettingsSheetProps extends RowHandlers {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly driver: string;
  readonly providerLabel: string;
  /** The environment the sheet was opened from. There is no switcher. */
  readonly environmentLabel: string;
  readonly view: ProviderEffectiveSettingsView;
  /** Launch arguments carry no value from the backend; the client's own settings value goes here. */
  readonly launchArgsValue: string;
  readonly edit?: RowEdit | undefined;
  /** The row whose last save succeeded. */
  readonly savedRowId?: ProviderSettingRowId | undefined;
  readonly onRefresh: () => void;
  /** Where focus goes when the sheet closes: the control that opened it. */
  readonly returnFocusTo?: RefObject<HTMLElement | null> | undefined;
}

const LOADING_ROW_COUNT = 4;

function EnvironmentLine({
  environmentLabel,
  connectionLost,
}: {
  readonly environmentLabel: string;
  readonly connectionLost: boolean;
}) {
  const gt = useGT();
  return (
    <SheetDescription>
      <span className="flex flex-wrap items-center gap-2">
        <span>{gt`Environment`}</span>
        <Badge variant="outline" size="sm">
          {environmentLabel}
        </Badge>
        {connectionLost ? (
          <Badge variant="warning" size="sm">
            {gt`no connection`}
          </Badge>
        ) : null}
      </span>
    </SheetDescription>
  );
}

function ReadLine({
  view,
  environmentLabel,
  onRefresh,
}: {
  readonly view: ProviderEffectiveSettingsView;
  readonly environmentLabel: string;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  if (view.status === "unreachable") return null;
  const lost = view.status === "ready" && view.connectionLost;
  const busy = view.status === "loading" || view.refreshing;
  const text =
    view.status === "loading"
      ? gt`Reading the configuration of ${{ environment: environmentLabel }}...`
      : lost
        ? gt`Last read at ${{ time: view.readAtLabel }}`
        : gt`Read at ${{ time: view.readAtLabel }}`;
  return (
    <div className="flex items-center justify-between gap-2">
      <p aria-live="polite" className="text-xs text-muted-foreground">
        {text}
      </p>
      {view.status === "ready" ? (
        <Button size="xs" variant="outline" disabled={busy} onClick={onRefresh}>
          {lost ? gt`Try again` : gt`Refresh`}
        </Button>
      ) : null}
    </div>
  );
}

function LoadingRows() {
  return (
    <div aria-hidden className="space-y-4 py-2">
      {Array.from({ length: LOADING_ROW_COUNT }, (_, index) => (
        <div key={index} className="space-y-2">
          <div className="flex items-center justify-between gap-4">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-4 w-20" />
          </div>
          <Skeleton className="h-3 w-48" />
        </div>
      ))}
    </div>
  );
}

function UnreachableBody({
  reason,
  environmentLabel,
  onRefresh,
  onClose,
}: {
  readonly reason: UnreachableReason;
  readonly environmentLabel: string;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const detail = gt`${select(
    { reason },
    {
      timeout: "Timed out while connecting.",
      refused: "The connection was refused.",
      failed: "The connection failed.",
    },
  )}`;
  return (
    <div className="space-y-3 text-sm">
      <p>{gt`Could not connect to ${{ environment: environmentLabel }}.`}</p>
      <p className="text-muted-foreground">
        {gt`The configuration is read on the environment, so no value is shown.`}
      </p>
      <Collapsible>
        <CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground">
          <ChevronRightIcon className="size-3.5 transition-transform group-data-panel-open:rotate-90" />
          {gt`Details`}
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <p className="pt-1 ps-4.5 text-xs text-muted-foreground">{detail}</p>
        </CollapsiblePanel>
      </Collapsible>
      <div className="flex gap-2">
        <Button size="sm" onClick={onRefresh}>
          {gt`Try again`}
        </Button>
        <Button size="sm" variant="outline" onClick={onClose}>
          {gt({ context: "button, closes the panel" })`Close`}
        </Button>
      </div>
    </div>
  );
}

function UnreadableFileNotice({
  file,
  environmentLabel,
  onRefresh,
}: {
  readonly file: ProviderUnreadableFile;
  readonly environmentLabel: string;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  return (
    <Alert variant="warning" size="compact" role="status">
      <AlertDescription>
        {gt`Could not read ${{ path: file.path }} on ${{ environment: environmentLabel }}: ${select(
          { reason: file.reason },
          {
            permissionDenied: "permission denied",
            invalidContent: "invalid content",
            unavailable: "unavailable",
          },
        )}.`}
      </AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" onClick={onRefresh}>
          {gt`Try again`}
        </Button>
      </AlertAction>
    </Alert>
  );
}

function Notices({
  settings,
  environmentLabel,
  onRefresh,
}: {
  readonly settings: ProviderEffectiveSettings;
  readonly environmentLabel: string;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  return (
    <>
      {settings.limitedPermissions ? (
        <Alert variant="info" size="compact" role="status">
          <AlertDescription>
            {gt`Limited permissions: this session can see the settings of ${{ environment: environmentLabel }}, but not change them.`}
          </AlertDescription>
        </Alert>
      ) : null}
      {settings.unreadableFiles.map((file) => (
        <UnreadableFileNotice
          key={file.path}
          file={file}
          environmentLabel={environmentLabel}
          onRefresh={onRefresh}
        />
      ))}
      {settings.nothingConfigured ? (
        <Alert variant="info" size="compact" role="status">
          <AlertDescription>
            {gt`Nothing is configured on this environment. The values below are the provider's defaults.`}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

function ReadyBody({
  props,
  view,
}: {
  readonly props: ProviderEffectiveSettingsSheetProps;
  readonly view: Extract<ProviderEffectiveSettingsView, { status: "ready" }>;
}) {
  const gt = useGT();
  const { settings, connectionLost } = view;
  const gate = { limitedPermissions: settings.limitedPermissions, connectionLost };
  return (
    <div className="space-y-3">
      <Notices
        settings={settings}
        environmentLabel={props.environmentLabel}
        onRefresh={props.onRefresh}
      />
      <SettingsSection title={gt`Settings`} hideTitle>
        {settings.rows.map((row) => (
          <ProviderEffectiveSettingRow
            key={row.id}
            row={row}
            driver={props.driver}
            gate={gate}
            launchArgsValue={props.launchArgsValue}
            environmentLabel={props.environmentLabel}
            edit={props.edit}
            saved={props.savedRowId === row.id}
            handlers={props}
          />
        ))}
      </SettingsSection>
    </div>
  );
}

function Footer({ connectionLost }: { readonly connectionLost: boolean }) {
  const gt = useGT();
  return (
    <>
      <Separator />
      <p className="px-6 py-3 text-xs text-muted-foreground">
        {connectionLost
          ? gt`No connection: values from the last read, editing disabled.`
          : gt`An app setting takes precedence over an environment variable and a file.`}
      </p>
    </>
  );
}

function SheetBody(props: ProviderEffectiveSettingsSheetProps): ReactNode {
  const { view } = props;
  if (view.status === "loading") return <LoadingRows />;
  if (view.status === "unreachable") {
    return (
      <UnreachableBody
        reason={view.reason}
        environmentLabel={props.environmentLabel}
        onRefresh={props.onRefresh}
        onClose={() => props.onOpenChange(false)}
      />
    );
  }
  return <ReadyBody props={props} view={view} />;
}

export function ProviderEffectiveSettingsSheet(
  props: ProviderEffectiveSettingsSheetProps,
): ReactElement {
  const gt = useGT();
  const { view } = props;
  const lost = view.status === "unreachable" || (view.status === "ready" && view.connectionLost);
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetPopup side="right" layer="dialog" finalFocus={props.returnFocusTo}>
        <SheetHeader>
          <SheetTitle>{gt`Settings of ${{ provider: props.providerLabel }}`}</SheetTitle>
          <EnvironmentLine environmentLabel={props.environmentLabel} connectionLost={lost} />
          <ReadLine
            view={view}
            environmentLabel={props.environmentLabel}
            onRefresh={props.onRefresh}
          />
        </SheetHeader>
        <div
          data-slot="sheet-panel"
          aria-busy={view.status === "loading"}
          className="min-h-0 flex-1 overflow-y-auto px-6 pb-4"
        >
          <SheetBody {...props} />
        </div>
        {view.status === "ready" || view.status === "loading" ? (
          <Footer connectionLost={lost} />
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}
