import { CopyIcon, ExternalLinkIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useId, useState, type ReactElement } from "react";

import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import type { AwsSessionState, AwsSignInPanelActions } from "./connectionsView";

type PanelState = Extract<AwsSessionState, { readonly kind: "signing-in" | "choosing" }>;

/** The device-code step and the account and role pick, shared by the AWS row and the SSM card. */
export function AwsSignInPanel({
  sessionName,
  state,
  actions,
  onCancel,
}: {
  readonly sessionName: string;
  readonly state: PanelState;
  readonly actions: AwsSignInPanelActions;
  readonly onCancel?: () => void;
}): ReactElement {
  return state.kind === "signing-in" ? (
    <DeviceCodeStep
      sessionName={sessionName}
      userCode={state.userCode}
      codeRemaining={state.codeRemaining}
      actions={actions}
      onCancel={onCancel}
    />
  ) : (
    <AccountAndRoleStep
      sessionName={sessionName}
      state={state}
      actions={actions}
      onCancel={onCancel}
    />
  );
}

function DeviceCodeStep({
  sessionName,
  userCode,
  codeRemaining,
  actions,
  onCancel,
}: {
  readonly sessionName: string;
  readonly userCode: string;
  readonly codeRemaining: string;
  readonly actions: AwsSignInPanelActions;
  readonly onCancel: (() => void) | undefined;
}): ReactElement {
  const gt = useGT();
  return (
    <div className="space-y-2 py-1">
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <Spinner size="sm" tone="muted" className="mt-0.5 shrink-0" />
        {gt`Open the browser, sign in and check that the code on the page is this one. The code is valid for ${{ time: codeRemaining }} more.`}
      </p>
      <p className="text-lg font-semibold">
        <span className="font-mono tabular-nums">{userCode}</span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => actions.onCopyCode(userCode)}>
          <CopyIcon />
          <T>Copy code</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => actions.onOpenBrowser(sessionName)}>
          <ExternalLinkIcon />
          <T>Open browser</T>
        </Button>
        {onCancel ? (
          <Button size="sm" variant="ghost-muted" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function AccountAndRoleStep({
  sessionName,
  state,
  actions,
  onCancel,
}: {
  readonly sessionName: string;
  readonly state: Extract<AwsSessionState, { readonly kind: "choosing" }>;
  readonly actions: AwsSignInPanelActions;
  readonly onCancel: (() => void) | undefined;
}): ReactElement {
  const gt = useGT();
  const accountFieldId = useId();
  const roleFieldId = useId();
  const [pickedAccount, setPickedAccount] = useState<string | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const accountId = pickedAccount ?? state.selectedAccountId;
  const accountName = state.accounts?.find((account) => account.id === accountId)?.name;
  const roleReady = role !== null && state.roles !== null && state.roles.includes(role);
  return (
    <div className="space-y-3 py-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <Label htmlFor={accountFieldId}>
            <T>Account</T>
          </Label>
          <p className="text-xs text-muted-foreground">
            <T>Accounts you can use in this portal.</T>
          </p>
        </div>
        {state.accounts === null ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner />
            <T>Fetching accounts…</T>
          </p>
        ) : (
          <Select
            value={accountId ?? ""}
            onValueChange={(value) => {
              if (value === null || value === "") return;
              setPickedAccount(value);
              setRole(null);
              actions.onSelectAccount(sessionName, value);
            }}
          >
            <SelectTrigger id={accountFieldId} size="sm" aria-label={gt`Account`}>
              <SelectValue>{accountName ?? ""}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {state.accounts.map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  {account.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <Label htmlFor={roleFieldId}>
            <T>Role</T>
          </Label>
          <p className="text-xs text-muted-foreground">
            <T>What Ahrena Code can do in that account.</T>
          </p>
        </div>
        {state.roles === null ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner />
            <T>Fetching roles…</T>
          </p>
        ) : (
          <Select
            value={role ?? ""}
            onValueChange={(value) => {
              if (value !== null) setRole(value);
            }}
          >
            <SelectTrigger id={roleFieldId} size="sm" aria-label={gt`Role`}>
              <SelectValue>{role ?? ""}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {state.roles.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        <T>You can change the account or role later without signing in again.</T>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={accountId === null || !roleReady}
          onClick={() => {
            if (accountId === null || role === null || !roleReady) return;
            actions.onChooseAccountAndRole({ sessionName, accountId, role });
          }}
        >
          <T>Continue</T>
        </Button>
        {onCancel ? (
          <Button size="sm" variant="ghost-muted" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
