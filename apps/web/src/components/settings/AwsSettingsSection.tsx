import {
  CircleAlertIcon,
  CloudIcon,
  InfoIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { plural, part, T, useGT } from "gt-react";
import { useId, useState, type ReactElement } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { MenuItem } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { AwsSignInPanel } from "./AwsSignInPanel";
import { isValidStartUrl } from "./AwsSettingsSection.logic";
import { ConfirmConnectionDialog, RowMenu } from "./ConnectionsParts";
import type {
  AwsSectionActions,
  AwsSectionView,
  AwsSessionState,
  AwsSessionView,
  AwsSignInErrorCause,
} from "./connectionsView";
import { SettingsSection } from "./settingsLayout";

const COLUMN_COUNT = 5;

type BadgeVariant = "success" | "warning" | "outline" | "info" | "error";

const STATE_BADGE: Record<AwsSessionState["kind"], BadgeVariant> = {
  valid: "outline",
  "not-saved": "outline",
  expired: "error",
  "no-session": "outline",
  "signing-in": "info",
  choosing: "info",
  error: "error",
};

function SessionStateCell({ state }: { readonly state: AwsSessionState }): ReactElement {
  const gt = useGT();
  const labels: Record<AwsSessionState["kind"], string> = {
    valid: gt`Valid`,
    "not-saved": gt({ context: "AWS session state, feminine" })`Not saved`,
    expired: gt({ context: "AWS session state, feminine" })`Expired`,
    "no-session": gt`No session`,
    "signing-in": gt`Waiting for you`,
    choosing: gt`Choose account`,
    error: gt`Error`,
  };
  return (
    <div className="space-y-0.5">
      <Badge variant={STATE_BADGE[state.kind]} size="sm">
        {labels[state.kind]}
      </Badge>
      {state.kind === "valid" || state.kind === "not-saved" ? (
        <p className="text-xs text-muted-foreground">
          {gt`expires at ${{ time: state.expiresAtTime }} (in ${{ duration: state.expiresIn }})`}
        </p>
      ) : null}
      {state.kind === "expired" ? (
        <p className="text-xs text-muted-foreground">
          {gt`expired at ${{ time: state.expiredAtTime }}`}
        </p>
      ) : null}
    </div>
  );
}

function errorCopy(
  cause: AwsSignInErrorCause,
  gt: ReturnType<typeof useGT>,
): { readonly title: string; readonly description: string } {
  switch (cause) {
    case "code-expired":
      return {
        title: gt`The code expired`,
        description: gt`The AWS page was not confirmed in time. Generate a new code and try again.`,
      };
    case "denied":
      return {
        title: gt`Access was denied in the browser`,
        description: gt`Sign-in was cancelled or refused on the AWS page. Try again.`,
      };
    case "network":
      return {
        title: gt`Could not reach AWS`,
        description: gt`Check your internet connection and try again.`,
      };
    case "url-or-region-refused":
      return {
        title: gt`AWS did not recognize this start URL or region`,
        description: gt`Check both with whoever manages your AWS access.`,
      };
    case "failed":
      return {
        title: gt`The sign-in did not finish`,
        description: gt`AWS could not complete the request. Try signing in again.`,
      };
  }
}

function SessionAlert({
  session,
  actions,
}: {
  readonly session: AwsSessionView;
  readonly actions: AwsSectionActions;
}): ReactElement | null {
  const gt = useGT();
  const state = session.state;
  if (state.kind === "expired") {
    return (
      <Alert variant="warning">
        <TriangleAlertIcon />
        <AlertTitle>
          <T>Your AWS session expired</T>
        </AlertTitle>
        <AlertDescription>
          <T>
            SSM tunnels that use this session drop with it. To bring them up again, sign in again.
          </T>
        </AlertDescription>
      </Alert>
    );
  }
  if (state.kind === "not-saved") {
    return (
      <Alert variant="warning">
        <TriangleAlertIcon />
        <AlertTitle>
          <T>Could not store the session securely on this Mac</T>
        </AlertTitle>
        <AlertDescription>
          <T>The sign-in lasts until you quit the app and will not be kept afterwards.</T>
        </AlertDescription>
      </Alert>
    );
  }
  if (state.kind === "error") {
    const copy = errorCopy(state.cause, gt);
    return (
      <Alert variant="error">
        <CircleAlertIcon />
        <AlertTitle>{copy.title}</AlertTitle>
        <AlertDescription>{copy.description}</AlertDescription>
        <AlertAction>
          <Button size="sm" variant="outline" onClick={() => actions.onSignIn(session.name)}>
            <T>Generate new code</T>
          </Button>
        </AlertAction>
      </Alert>
    );
  }
  if (state.kind === "signing-in" || state.kind === "choosing") {
    return (
      <AwsSignInPanel
        sessionName={session.name}
        state={state}
        actions={actions}
        onCancel={() => actions.onCancelSignIn(session.name)}
      />
    );
  }
  return null;
}

function SessionRow({
  session,
  actions,
  onAskSignOut,
}: {
  readonly session: AwsSessionView;
  readonly actions: AwsSectionActions;
  readonly onAskSignOut: (session: AwsSessionView) => void;
}): ReactElement {
  const state = session.state;
  const needsPrimarySignIn =
    state.kind === "expired" || state.kind === "no-session" || state.kind === "error";
  const hasAlertRow =
    state.kind === "expired" ||
    state.kind === "not-saved" ||
    state.kind === "error" ||
    state.kind === "signing-in" ||
    state.kind === "choosing";
  const signedIn = state.kind === "valid" || state.kind === "not-saved";
  return (
    <>
      <TableRow>
        <TableCell className="whitespace-normal">
          <span className="inline-flex items-center gap-1.5">
            <CloudIcon className="size-4 text-muted-foreground" aria-hidden />
            AWS
          </span>
        </TableCell>
        <TableCell className="whitespace-normal">
          <p className="font-mono font-medium">{session.name}</p>
          <p className="text-xs text-muted-foreground">{session.region}</p>
        </TableCell>
        <TableCell className="whitespace-normal">
          {session.account ? `${session.account.name} · ${session.account.role}` : "-"}
        </TableCell>
        <TableCell className="whitespace-normal">
          <SessionStateCell state={state} />
        </TableCell>
        <TableCell className="whitespace-normal">
          <div className="flex items-center justify-end gap-2">
            {needsPrimarySignIn ? (
              <Button size="sm" onClick={() => actions.onSignIn(session.name)}>
                <T context="AWS sign-in button">Sign in</T>
              </Button>
            ) : null}
            {signedIn ? (
              <Button size="sm" variant="outline" onClick={() => actions.onSignIn(session.name)}>
                <RefreshCwIcon />
                <T context="AWS sign-in button">Sign in again</T>
              </Button>
            ) : null}
            <RowMenu>
              {signedIn ? (
                <>
                  <MenuItem onClick={() => actions.onChangeAccountOrRole(session.name)}>
                    <T>Change account or role</T>
                  </MenuItem>
                  <MenuItem variant="destructive" onClick={() => onAskSignOut(session)}>
                    <T>Sign out</T>
                  </MenuItem>
                </>
              ) : null}
              <MenuItem variant="destructive" onClick={() => actions.onRemoveSession(session.name)}>
                <T>Remove session</T>
              </MenuItem>
            </RowMenu>
          </div>
        </TableCell>
      </TableRow>
      {hasAlertRow ? (
        <TableRow>
          <TableCell colSpan={COLUMN_COUNT} className="whitespace-normal">
            <SessionAlert session={session} actions={actions} />
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

function ImportableSessions({
  importable,
  onImport,
}: {
  readonly importable: AwsSectionView["importable"];
  readonly onImport: () => void;
}): ReactElement {
  return (
    <div className="space-y-2 border-b px-3 py-3 sm:px-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">
          <T>Sessions found in ~/.aws/config</T>
        </p>
        <Button size="sm" variant="outline" onClick={onImport}>
          <T>Import from AWS config</T>
        </Button>
      </div>
      <ul className="space-y-0.5 text-xs text-muted-foreground">
        {importable.map((session) => (
          <li key={session.name} className="flex items-center gap-1.5">
            <span className="font-mono">{session.name}</span>
            <span aria-hidden>·</span>
            <span>{session.region}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AddSessionForm({
  regions,
  canCancel,
  onSubmit,
  onCancel,
}: {
  readonly regions: readonly string[];
  readonly canCancel: boolean;
  readonly onSubmit: (input: { readonly startUrl: string; readonly region: string }) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const gt = useGT();
  const urlId = useId();
  const regionId = useId();
  const hintId = useId();
  const errorId = useId();
  const [startUrl, setStartUrl] = useState("");
  const [region, setRegion] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const urlValid = isValidStartUrl(startUrl);
  const showError = touched && !urlValid;
  return (
    <form
      className="space-y-3 px-3 py-3 sm:px-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!urlValid || region === null) return;
        onSubmit({ startUrl: startUrl.trim(), region });
      }}
    >
      <div className="space-y-1">
        <Label htmlFor={urlId}>
          <T>Start URL</T>
        </Label>
        <Input
          id={urlId}
          type="url"
          autoComplete="off"
          placeholder={gt`https://my-org.awsapps.com/start`}
          value={startUrl}
          aria-invalid={showError}
          aria-describedby={showError ? `${hintId} ${errorId}` : hintId}
          onChange={(event) => setStartUrl(event.target.value)}
          onBlur={() => setTouched(true)}
        />
        <p id={hintId} className="text-xs text-muted-foreground">
          <T>The address of your organization's access portal. The session name comes from it.</T>
        </p>
        {showError ? (
          <p id={errorId} className="text-xs text-destructive-foreground">
            <T>Enter an https address, like https://my-org.awsapps.com/start</T>
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={regionId}>
          <T>Region</T>
        </Label>
        <Select
          value={region ?? ""}
          onValueChange={(value) => {
            if (value !== null && value !== "") setRegion(value);
          }}
        >
          <SelectTrigger id={regionId} size="sm" aria-label={gt`Region`}>
            <SelectValue>{region ?? gt`Choose the region`}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {regions.map((name) => (
              <SelectItem key={name} value={name}>
                {name}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!urlValid || region === null}>
          <T context="AWS sign-in button">Sign in</T>
        </Button>
        {canCancel ? (
          <Button type="button" size="sm" variant="ghost-muted" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
        ) : null}
      </div>
    </form>
  );
}

export function AwsSettingsSection({
  view,
  actions,
}: {
  readonly view: AwsSectionView;
  readonly actions: AwsSectionActions;
}): ReactElement {
  const gt = useGT();
  const [adding, setAdding] = useState(false);
  const [signingOut, setSigningOut] = useState<AwsSessionView | null>(null);
  const empty = view.sessions.length === 0;
  const askSignOut = (session: AwsSessionView) => {
    if (session.openTunnels === 0) {
      actions.onSignOut(session.name);
      return;
    }
    setSigningOut(session);
  };
  return (
    <SettingsSection
      id="connections-aws"
      title={gt`AWS`}
      description={gt`Sign in through your organization's IAM Identity Center. You do not need the AWS CLI installed.`}
      headerAction={
        <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
          <T>Add session</T>
        </Button>
      }
    >
      {view.importable.length > 0 ? (
        <ImportableSessions
          importable={view.importable}
          onImport={() => actions.onImportFromConfig()}
        />
      ) : null}
      {empty ? (
        <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">
          <T>No AWS session. Use Add session to enter the start URL and region.</T>
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="whitespace-normal">
                <T>CLOUD</T>
              </TableHead>
              <TableHead className="whitespace-normal">
                <T>SESSION</T>
              </TableHead>
              <TableHead className="whitespace-normal">
                <T>ACCOUNT AND ROLE</T>
              </TableHead>
              <TableHead className="whitespace-normal">
                <T>STATE</T>
              </TableHead>
              <TableHead className="whitespace-normal">
                <span className="sr-only">
                  <T>Actions</T>
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.sessions.map((session) => (
              <SessionRow
                key={session.name}
                session={session}
                actions={actions}
                onAskSignOut={askSignOut}
              />
            ))}
          </TableBody>
        </Table>
      )}
      {empty || adding ? (
        <AddSessionForm
          regions={view.regions}
          canCancel={!empty}
          onCancel={() => setAdding(false)}
          onSubmit={(input) => {
            setAdding(false);
            actions.onAddSession(input);
          }}
        />
      ) : null}
      <p className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground sm:px-4">
        <InfoIcon className="size-3.5 shrink-0" />
        <T>
          Sign in opens this Mac's browser and completes the login through the AWS SDK, without the
          AWS CLI.
        </T>
      </p>
      <ConfirmConnectionDialog
        open={signingOut !== null}
        onOpenChange={(open) => {
          if (!open) setSigningOut(null);
        }}
        title={gt`Sign out of AWS?`}
        description={gt`${plural(
          { count: signingOut?.openTunnels ?? 0 },
          {
            one: part`Signing out ends the session on this computer and closes the ${{ count: signingOut?.openTunnels ?? 0 }} open SSM tunnel of session ${{ session: signingOut?.name ?? "" }}. The servers on the nodes keep running.`,
            other: part`Signing out ends the session on this computer and closes the ${{ count: signingOut?.openTunnels ?? 0 }} open SSM tunnels of session ${{ session: signingOut?.name ?? "" }}. The servers on the nodes keep running.`,
          },
        )}`}
        cancelLabel={gt`Cancel`}
        confirmLabel={gt`Sign out and close tunnels`}
        onConfirm={() => {
          if (signingOut !== null) actions.onSignOut(signingOut.name);
        }}
      />
    </SettingsSection>
  );
}
