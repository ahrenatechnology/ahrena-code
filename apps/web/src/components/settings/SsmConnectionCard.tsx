import { CircleAlertIcon, InfoIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { part, plural, T, useGT } from "gt-react";
import type { ReactElement, ReactNode } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MenuItem } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { AwsSignInPanel } from "./AwsSignInPanel";
import {
  awsSessionPhrase,
  awsSessionWord,
  ClosableAlert,
  DisabledReason,
  RowMenu,
} from "./ConnectionsParts";
import type {
  SsmConnectionView,
  SsmJobStep,
  SsmPortState,
  SsmReason,
  SsmSectionActions,
  SsmSessionCell,
  SsmState,
} from "./connectionsView";
import { isMacPlatform } from "../../lib/utils";
import { SettingsRow } from "./settingsLayout";

type Gt = ReturnType<typeof useGT>;
type BadgeVariant = "success" | "error" | "info" | "secondary" | "outline" | "warning";

const STATE_BADGE: Record<SsmState, BadgeVariant> = {
  up: "success",
  down: "error",
  failing: "error",
  starting: "info",
  stopping: "info",
  stopped: "outline",
};

const PORT_BADGE: Record<SsmPortState, BadgeVariant> = {
  responding: "success",
  "nothing-listening": "warning",
  busy: "error",
  "outside-tunnel": "outline",
};

function stateLabel(state: SsmState, gt: Gt): string {
  switch (state) {
    case "up":
      return gt({ context: "connection state badge, feminine" })`Connected`;
    case "down":
    case "failing":
      return gt`No connection`;
    case "starting":
      return gt`Starting the tunnel`;
    case "stopping":
      return gt`Stopping the tunnel`;
    case "stopped":
      return gt`Stopped by you`;
  }
}

function detailLine(connection: SsmConnectionView, gt: Gt): string {
  const count = connection.ports.length;
  switch (connection.state) {
    case "up":
      return connection.upSpan === null
        ? gt`tunnel up`
        : gt`${plural(
            { count },
            {
              one: part`tunnel up for ${{ time: connection.upSpan }} · ${{ count }} port`,
              other: part`tunnel up for ${{ time: connection.upSpan }} · ${{ count }} ports`,
            },
          )}`;
    case "down":
    case "failing":
      return connection.sinceTime === null
        ? gt`no connection`
        : gt`no connection since ${{ time: connection.sinceTime }}`;
    case "stopped":
      return gt`stopped by you`;
    case "starting":
      return connection.job?.step === "login" ? gt`signing in to AWS` : gt`starting the tunnel`;
    case "stopping":
      return gt`stopping the tunnel`;
  }
}

function Cell({
  label,
  value,
  detail,
}: {
  readonly label: string;
  readonly value: string;
  readonly detail: string | null;
}): ReactElement {
  return (
    <div className="min-w-0 space-y-0.5">
      <p className="text-3xs font-medium tracking-wide text-muted-foreground">{label}</p>
      <p className="text-sm font-medium">{value}</p>
      {detail === null ? null : <p className="truncate text-xs text-muted-foreground">{detail}</p>}
    </div>
  );
}

function tunnelCell(
  connection: SsmConnectionView,
  gt: Gt,
): { readonly value: string; readonly detail: string | null } {
  const count = connection.ports.length;
  const since = connection.sinceTime ?? "";
  const up = {
    value: gt`Up`,
    detail: gt`${plural(
      { count },
      {
        one: part`${{ since: connection.upSpan ?? "" }} ago · ${{ count }} port`,
        other: part`${{ since: connection.upSpan ?? "" }} ago · ${{ count }} ports`,
      },
    )}`,
  };
  switch (connection.state) {
    case "up":
      return up;
    case "down":
    case "failing":
      // "No tunnel process" is only true when the process is gone: a silent far side leaves it running.
      if (connection.tunnelEnded) {
        return { value: gt`Down`, detail: gt`since ${{ time: since }} · closing the tunnel` };
      }
      return connection.tunnelRunning
        ? up
        : { value: gt`Down`, detail: gt`since ${{ time: since }} · no tunnel process` };
    case "starting":
      return {
        value: gt({ context: "tunnel cell, the tunnel is coming up" })`Starting`,
        detail: gt`opening the SSM session`,
      };
    case "stopping":
      return { value: gt`Stopping`, detail: null };
    case "stopped":
      return {
        value: gt({ context: "tunnel cell, masculine" })`Stopped by you`,
        detail: gt`at ${{ time: since }} · drops do not warn`,
      };
  }
}

function sessionCell(
  cell: SsmSessionCell,
  gt: Gt,
): { readonly value: string; readonly detail: string | null } {
  const value = awsSessionWord(cell.state, gt);
  if (cell.state === "removed" || cell.name === "") return { value, detail: null };
  return {
    value,
    detail: cell.time === null ? cell.name : `${cell.name} · ${awsSessionPhrase(cell.time, gt)}`,
  };
}

function sessionLine(cell: SsmSessionCell, gt: Gt): string | null {
  if (cell.name === "") return null;
  const state = awsSessionWord(cell.state, gt);
  return cell.time === null
    ? gt`AWS session: ${{ state }}`
    : gt`AWS session: ${{ state }} · ${{ time: awsSessionPhrase(cell.time, gt) }}`;
}

function portsCell(
  connection: SsmConnectionView,
  gt: Gt,
): { readonly value: string; readonly detail: string | null } {
  const read = connection.portsRead;
  if (read === null) return { value: gt`No reading`, detail: null };
  return {
    value: gt`${{ responding: read.responding }} of ${{ total: read.total }} responding`,
    detail: null,
  };
}

function portStateLabel(state: SsmPortState, gt: Gt): string {
  switch (state) {
    case "responding":
      return gt`Responding`;
    case "nothing-listening":
      return gt`Nothing listens there`;
    case "busy":
      return gt`Busy on this Mac`;
    case "outside-tunnel":
      return gt`Outside the tunnel`;
  }
}

/** Why Stop is disabled when the machine's source cannot be read; null when it can. */
function stopBlockedReason(blockedBy: SsmConnectionView["stopBlockedBy"], gt: Gt): string | null {
  switch (blockedBy) {
    case null:
      return null;
    case "machines-json":
      return gt`~/.ahrena-console/machines.json is invalid. Fix it to stop this tunnel from here.`;
    case "ssh-config":
      return gt`Could not read ~/.ssh/config. Fix it to stop this tunnel from here.`;
  }
}

function startBlockedReason(blockedBy: SsmConnectionView["stopBlockedBy"], gt: Gt): string | null {
  switch (blockedBy) {
    case null:
      return null;
    case "machines-json":
      return gt`~/.ahrena-console/machines.json is invalid. Fix it to start this tunnel from here.`;
    case "ssh-config":
      return gt`Could not read ~/.ssh/config. Fix it to start this tunnel from here.`;
  }
}

function reasonCopy(
  reason: SsmReason,
  gt: Gt,
): {
  readonly title: string;
  readonly description: string | null;
  readonly source: string | null;
  readonly outputTail?: readonly string[] | undefined;
} {
  const record = gt`from a known pattern in this run's record`;
  switch (reason.kind) {
    case "sso-expired":
      return {
        title:
          reason.expiredAtTime === null
            ? gt`AWS login expired`
            : gt`AWS login expired at ${{ time: reason.expiredAtTime }}`,
        description:
          reason.session === null
            ? null
            : gt`The session ${{ session: reason.session }} can no longer get credentials for this connection. Sign in again and the tunnel comes back.`,
        source: null,
      };
    case "port-busy":
      return {
        title: gt`Port ${{ port: reason.port }} busy on this Mac by ${{ process: reason.process }}.`,
        description: gt`${{ process: reason.process }} on this Mac holds a port the tunnel uses; forwarding does not come up.`,
        source: gt`from the port probe`,
      };
    case "port-busy-record":
      return {
        title: gt`Port busy on this Mac.`,
        description: gt`Another process on this Mac holds a port the tunnel uses. Close it and try again.`,
        source: record,
      };
    case "agent-offline":
      return {
        title: gt`The machine's SSM agent is offline.`,
        description: gt`AWS says the machine is not connected to SSM: it may be off, stopped or without network. Turn it on in the AWS console and try again.`,
        source: record,
      };
    case "host-unknown":
      return {
        title: gt`Tunnel down · host unknown in ~/.ssh/config.`,
        description: null,
        source: null,
      };
    case "key-refused":
      return { title: gt`Tunnel down · SSH key refused.`, description: null, source: null };
    case "core-not-answering":
      return {
        title: gt`Tunnel up, the far side is not answering.`,
        description: null,
        source: null,
      };
    case "proxy-command-failed":
      return {
        title: gt`Tunnel down · the SSH ProxyCommand failed.`,
        description: gt`The command that opens the way through AWS (ProxyCommand) ended with an error before the SSH connection started. Check the lines below and try again. If it repeats, run the start command in a terminal.`,
        source: null,
        outputTail: reason.outputTail,
      };
    case "exit-code":
      return {
        title:
          reason.code === null
            ? gt`The start command did not finish.`
            : gt`The command exited with code ${{ code: reason.code }}.`,
        description: gt`No known reason showed up. The details are in Diagnostics.`,
        source: gt`no pattern recognized the output`,
        outputTail: reason.outputTail,
      };
  }
}

function ReasonAlert({
  reason,
  canLoginAndStart,
  canReconnect,
  startBlockedReason: blockedReason,
  connectionId,
  actions,
}: {
  readonly reason: SsmReason;
  readonly canLoginAndStart: boolean;
  readonly canReconnect: boolean;
  readonly startBlockedReason: string | null;
  readonly connectionId: string;
  readonly actions: SsmSectionActions;
}): ReactElement {
  const gt = useGT();
  const copy = reasonCopy(reason, gt);
  const outputTail = copy.outputTail ?? [];
  const signInAction = reason.kind === "sso-expired" && canLoginAndStart;
  return (
    <ClosableAlert variant="error">
      <CircleAlertIcon />
      <AlertTitle>{copy.title}</AlertTitle>
      {copy.description === null && copy.source === null && outputTail.length === 0 ? null : (
        <AlertDescription>
          {copy.description === null ? null : <span className="block">{copy.description}</span>}
          {outputTail.length === 0 ? null : (
            <span className="block">
              <span className="block text-xs font-medium">
                <T>Last lines of the output</T>
              </span>
              <code className="block whitespace-pre-wrap break-all font-mono text-xs">
                {outputTail.join("\n")}
              </code>
            </span>
          )}
          {copy.source === null ? null : (
            <span className="block text-xs text-muted-foreground">{copy.source}</span>
          )}
        </AlertDescription>
      )}
      {signInAction || canReconnect ? (
        <AlertAction>
          {signInAction ? (
            <DisabledReason reason={blockedReason}>
              <Button
                size="sm"
                disabled={blockedReason !== null}
                onClick={() => actions.onLoginAndStart(connectionId)}
              >
                <T>Sign in and reconnect</T>
              </Button>
            </DisabledReason>
          ) : (
            <Button size="sm" variant="outline" onClick={() => actions.onReconnect(connectionId)}>
              <T>Try again</T>
            </Button>
          )}
        </AlertAction>
      ) : null}
    </ClosableAlert>
  );
}

const STEP_ORDER: readonly SsmJobStep[] = ["login", "start", "read"];

function JobBand({
  connection,
  actions,
}: {
  readonly connection: SsmConnectionView;
  readonly actions: SsmSectionActions;
}): ReactElement | null {
  const gt = useGT();
  const job = connection.job;
  if (job === null) return null;
  const stopping = connection.state === "stopping";
  const signingIn = job.step === "login";
  const title = stopping
    ? gt`Stopping the tunnel…`
    : signingIn
      ? gt`Signing in to AWS…`
      : gt`Starting the tunnel…`;
  const description = stopping
    ? gt`The ports stop forwarding to this Mac.`
    : signingIn
      ? gt`Waiting for you in the browser. When it ends, the tunnel comes up on its own.`
      : null;
  const session = stopping ? null : sessionLine(connection.session, gt);
  const steps = STEP_ORDER.filter((step) => step !== "login" || job.thenStart || signingIn);
  const stepLabels: Record<SsmJobStep, string> = {
    login: gt`signing in to AWS`,
    start: gt`starting the tunnel`,
    read: gt`checking the ports`,
    stop: "",
  };
  return (
    <div className="space-y-2 rounded-lg border border-border/60 bg-muted/30 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <Spinner />
        <div className="min-w-0 grow">
          <p className="text-sm font-medium">{title}</p>
          {session === null ? null : <p className="text-xs text-muted-foreground">{session}</p>}
          {description === null ? null : (
            <p className="text-xs text-muted-foreground">{description}</p>
          )}
        </div>
        <span className="text-xs tabular-nums text-muted-foreground">
          {job.limit === null
            ? job.elapsed
            : gt`${{ elapsed: job.elapsed }} of ${{ limit: job.limit }}`}
        </span>
        <Button size="sm" variant="outline" onClick={() => actions.onCancelJob(connection.id)}>
          <T>Cancel</T>
        </Button>
      </div>
      {stopping ? null : (
        <ol className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          {steps.map((step) => (
            <li key={step} aria-current={step === job.step ? "step" : undefined}>
              <span className={step === job.step ? "font-medium text-foreground" : undefined}>
                {stepLabels[step]}
              </span>
            </li>
          ))}
        </ol>
      )}
      {connection.signIn && connection.signIn.state.kind === "signing-in" ? (
        <AwsSignInPanel
          sessionName={connection.signIn.sessionName}
          state={connection.signIn.state}
          actions={actions.onSignInActions}
        />
      ) : null}
    </div>
  );
}

/** A tunnel that dropped on its own while the desktop waits to start it again: no job runs yet. */
function AutoRestartBand({
  connection,
  actions,
}: {
  readonly connection: SsmConnectionView;
  readonly actions: SsmSectionActions;
}): ReactElement | null {
  if (connection.state !== "starting" || connection.job !== null) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border/60 bg-muted/30 p-3">
      <Spinner />
      <p className="min-w-0 grow text-sm font-medium">
        <T>The tunnel dropped. Reconnecting on its own.</T>
      </p>
      <Button size="sm" variant="outline" onClick={() => actions.onCancelJob(connection.id)}>
        <T>Cancel</T>
      </Button>
    </div>
  );
}

function PortsTable({ connection }: { readonly connection: SsmConnectionView }): ReactElement {
  const gt = useGT();
  const faded = connection.state !== "up";
  return (
    <div className={faded ? "opacity-60" : undefined}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="whitespace-normal">
              {isMacPlatform(navigator.platform) ? <T>ON THIS MAC</T> : <T>ON THIS MACHINE</T>}
            </TableHead>
            <TableHead className="whitespace-normal">
              <T>ON THE MACHINE</T>
            </TableHead>
            <TableHead className="whitespace-normal">
              <T>STATE</T>
            </TableHead>
            <TableHead className="whitespace-normal">
              <T>WHAT IT IS</T>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {connection.ports.map((port) => (
            <TableRow key={`${port.localPort ?? "-"}:${port.remotePort}`}>
              <TableCell>
                <span className="tabular-nums">{port.localPort ?? "-"}</span>
              </TableCell>
              <TableCell>
                <span className="tabular-nums">{port.remotePort}</span>
              </TableCell>
              <TableCell className="whitespace-normal">
                <Badge variant={PORT_BADGE[port.state]} size="sm">
                  {portStateLabel(port.state, gt)}
                </Badge>
              </TableCell>
              <TableCell className="whitespace-normal">{port.label ?? ""}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function SsmConnectionCard({
  connection,
  actions,
  onAskStop,
  onAskRemove,
  onEdit,
}: {
  readonly connection: SsmConnectionView;
  readonly actions: SsmSectionActions;
  readonly onAskStop: () => void;
  readonly onAskRemove: () => void;
  readonly onEdit: () => void;
}): ReactElement {
  const gt = useGT();
  const readOnly = connection.origin === "machine";
  // A machine is not edited here, so a removed session leaves nothing to choose.
  const sessionRemoved = connection.session.state === "removed" && !readOnly;
  const available = connection.actions;
  const running = connection.state === "starting" || connection.state === "stopping";
  const signInPending = connection.state === "starting" && connection.job?.step === "login";
  const reasonAlertHoldsSignIn =
    connection.reason?.kind === "sso-expired" && available.loginAndStart && !running;
  const tunnel = tunnelCell(connection, gt);
  const session = sessionCell(connection.session, gt);
  const ports = portsCell(connection, gt);
  const controls: ReactNode = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {connection.state === "up" ? (
        <>
          {available.reconnect ? (
            <Button size="sm" variant="outline" onClick={() => actions.onReconnect(connection.id)}>
              <T>Reconnect</T>
            </Button>
          ) : null}
          {available.stop ? (
            <DisabledReason reason={stopBlockedReason(connection.stopBlockedBy, gt)}>
              <Button
                size="sm"
                variant="outline"
                disabled={connection.stopBlockedBy !== null}
                onClick={onAskStop}
              >
                <T>Stop the tunnel</T>
              </Button>
            </DisabledReason>
          ) : null}
        </>
      ) : null}
      {!reasonAlertHoldsSignIn && !running && connection.state !== "up" ? (
        available.loginAndStart ? (
          <DisabledReason reason={startBlockedReason(connection.stopBlockedBy, gt)}>
            <Button
              size="sm"
              disabled={connection.stopBlockedBy !== null}
              onClick={() => actions.onLoginAndStart(connection.id)}
            >
              <T>Sign in to AWS and start the tunnel</T>
            </Button>
          </DisabledReason>
        ) : available.start ? (
          <DisabledReason reason={startBlockedReason(connection.stopBlockedBy, gt)}>
            <Button
              size="sm"
              disabled={connection.stopBlockedBy !== null}
              onClick={() => actions.onStart(connection.id)}
            >
              <T>Start the tunnel</T>
            </Button>
          </DisabledReason>
        ) : null
      ) : null}
      {readOnly ? null : (
        <DisabledReason reason={running ? gt`Wait for the tunnel to finish.` : null}>
          <RowMenu disabled={running}>
            <MenuItem onClick={onEdit}>
              <T>Edit connection</T>
            </MenuItem>
            {connection.kind === "ssh-over-ssm" ? (
              <MenuItem onClick={() => actions.onCopyProxyCommand(connection.id)}>
                <T>Copy ProxyCommand line</T>
              </MenuItem>
            ) : null}
            <MenuItem variant="destructive" onClick={onAskRemove}>
              <T>Remove connection</T>
            </MenuItem>
          </RowMenu>
        </DisabledReason>
      )}
    </div>
  );
  return (
    <SettingsRow
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span>{connection.name}</span>
          <Badge variant={STATE_BADGE[connection.state]} size="sm">
            {stateLabel(connection.state, gt)}
          </Badge>
          {readOnly ? null : (
            <Badge variant="outline" size="sm">
              {connection.kind === "ssh-over-ssm" ? gt`SSH over SSM` : gt`Forwarded port`}
            </Badge>
          )}
        </span>
      }
      description={detailLine(connection, gt)}
      control={controls}
    >
      <div className="space-y-3 pt-2">
        {connection.state === "up" && connection.session.state === "expiring" ? (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>
              {gt`Your AWS session expires in ${{ span: connection.session.span }}`}
            </AlertTitle>
            <AlertDescription>
              <T>The tunnel drops with it. Sign in now and it stays up.</T>
            </AlertDescription>
            <AlertAction>
              <Button
                size="sm"
                variant="outline"
                onClick={() => actions.onSignInOnly(connection.session.name)}
              >
                <T>Sign in to AWS</T>
              </Button>
            </AlertAction>
          </Alert>
        ) : null}
        {connection.signInNotFinished && !signInPending ? (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>
              <T>The AWS sign-in did not finish</T>
            </AlertTitle>
            <AlertDescription>
              <T>The tunnel was not started. Try signing in again.</T>
            </AlertDescription>
          </Alert>
        ) : null}
        {connection.reason !== null && !running ? (
          <ReasonAlert
            key={connection.reason.kind}
            reason={connection.reason}
            canLoginAndStart={available.loginAndStart}
            canReconnect={available.reconnect}
            startBlockedReason={startBlockedReason(connection.stopBlockedBy, gt)}
            connectionId={connection.id}
            actions={actions}
          />
        ) : null}
        {connection.stopNotFinished && !running ? (
          <ClosableAlert variant="error">
            <CircleAlertIcon />
            <AlertTitle>
              <T>The tunnel did not stop.</T>
            </AlertTitle>
            <AlertDescription>
              <T>
                The stop command did not finish in time, so the tunnel is still running. Try again.
              </T>
            </AlertDescription>
            {available.stop ? (
              <AlertAction>
                <Button size="sm" variant="outline" onClick={onAskStop}>
                  <T>Try again</T>
                </Button>
              </AlertAction>
            ) : null}
          </ClosableAlert>
        ) : null}
        {connection.state === "stopped" ? (
          <Alert variant="info">
            <InfoIcon />
            <AlertTitle>
              {gt`Tunnel stopped by you at ${{ time: connection.sinceTime ?? "" }}.`}
            </AlertTitle>
            <AlertDescription>
              <T>
                The connection does not go away: the last reading stays below, and nothing warns
                about a drop until you start the tunnel again.
              </T>
            </AlertDescription>
          </Alert>
        ) : null}
        {connection.serverPortMove === null ? null : (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>
              {gt`The server moved from port ${{ from: String(connection.serverPortMove.from) }} to ${{ to: String(connection.serverPortMove.to) }}`}
            </AlertTitle>
            <AlertDescription>
              {gt`Point the forward at port ${{ to: String(connection.serverPortMove.to) }}.`}
            </AlertDescription>
          </Alert>
        )}
        {sessionRemoved ? (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>
              {gt`The AWS session ${{ session: connection.session.name }} was removed. Pick another one to use this connection.`}
            </AlertTitle>
            <AlertAction>
              <Button size="sm" onClick={onEdit}>
                <T>Choose session</T>
              </Button>
            </AlertAction>
          </Alert>
        ) : null}
        <JobBand connection={connection} actions={actions} />
        <AutoRestartBand connection={connection} actions={actions} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Cell label={gt`TUNNEL`} value={tunnel.value} detail={tunnel.detail} />
          <Cell label={gt`AWS SESSION`} value={session.value} detail={session.detail} />
          <Cell label={gt`PORTS`} value={ports.value} detail={ports.detail} />
        </div>
        {connection.ports.length > 0 ? <PortsTable connection={connection} /> : null}
        {connection.proxyCommandLine === null ? null : (
          <div className="space-y-1 rounded-lg border border-border/60 p-3">
            <div className="flex items-start justify-between gap-2">
              <p className="text-sm font-medium">
                <T>Add this line to the Host in your ~/.ssh/config</T>
              </p>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Dismiss`}
                disabled={running}
                onClick={() => actions.onDismissProxyCommand(connection.id)}
              >
                <XIcon />
              </Button>
            </div>
            <code className="block break-all font-mono text-xs">{connection.proxyCommandLine}</code>
            <p className="text-xs text-muted-foreground">
              <T>
                With it, ssh and your editor open this machine without the AWS CLI. Ahrena Code does
                not edit the file.
              </T>
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={running}
              onClick={() => actions.onCopyProxyCommand(connection.id)}
            >
              <T>Copy line</T>
            </Button>
          </div>
        )}
      </div>
    </SettingsRow>
  );
}
