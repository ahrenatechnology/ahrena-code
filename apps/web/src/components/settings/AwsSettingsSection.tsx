import {
  CircleAlertIcon,
  CloudIcon,
  InfoIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { T, useGT } from "gt-react";
import type { ReactElement } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { AwsSignInPanel } from "./AwsSignInPanel";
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
  expired: "error",
  "no-session": "outline",
  "signing-in": "info",
  error: "error",
};

function SessionStateCell({ state }: { readonly state: AwsSessionState }): ReactElement {
  const gt = useGT();
  const labels: Record<AwsSessionState["kind"], string> = {
    valid: gt`Valid`,
    expired: gt({ context: "AWS session state, feminine" })`Expired`,
    "no-session": gt`No session`,
    "signing-in": gt`Waiting for you`,
    error: gt`Error`,
  };
  return (
    <div className="space-y-0.5">
      <Badge variant={STATE_BADGE[state.kind]} size="sm">
        {labels[state.kind]}
      </Badge>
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
    case "network":
      return {
        title: gt`Could not reach AWS`,
        description: gt`Check your internet connection and try again.`,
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
  if (state.kind === "signing-in") {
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
}: {
  readonly session: AwsSessionView;
  readonly actions: AwsSectionActions;
}): ReactElement {
  const state = session.state;
  const needsPrimarySignIn =
    state.kind === "expired" || state.kind === "no-session" || state.kind === "error";
  const hasAlertRow =
    state.kind === "expired" || state.kind === "error" || state.kind === "signing-in";
  const signedIn = state.kind === "valid";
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

export function AwsSettingsSection({
  view,
  actions,
}: {
  readonly view: AwsSectionView;
  readonly actions: AwsSectionActions;
}): ReactElement {
  const gt = useGT();
  const empty = view.sessions.length === 0;
  return (
    <SettingsSection
      id="connections-aws"
      title={gt`AWS`}
      description={gt`Sessions of IAM Identity Center found in your AWS config. They use the AWS CLI, so the sign-in is shared with your terminal.`}
      headerAction={
        <Button size="sm" variant="outline" onClick={() => actions.onImportFromConfig()}>
          <T>Import from AWS config</T>
        </Button>
      }
    >
      {empty ? (
        <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">
          <T>No IAM Identity Center session in your AWS config.</T>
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
              <SessionRow key={session.name} session={session} actions={actions} />
            ))}
          </TableBody>
        </Table>
      )}
      {view.outOfScope.length > 0 ? (
        <div className="space-y-1 border-t px-3 py-3 sm:px-4">
          <p className="text-sm font-medium">
            <T>Profiles without IAM Identity Center</T>
          </p>
          <p className="text-xs text-muted-foreground">
            <T>They are not managed here.</T>
          </p>
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {view.outOfScope.map((name) => (
              <li key={name} className="font-mono">
                {name}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground sm:px-4">
        <InfoIcon className="size-3.5 shrink-0" />
        <T>Sign in runs the AWS CLI login, and the session stays in the CLI's own cache.</T>
      </p>
    </SettingsSection>
  );
}
