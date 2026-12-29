import type { MachineAwsMachine, MachineAwsRow } from "@t3tools/contracts";
import { CircleAlertIcon, InfoIcon, LaptopIcon, ServerIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import type { ReactElement } from "react";

import { AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { AwsSignInPanel } from "./AwsSignInPanel";
import {
  awsSessionPhrase,
  awsSessionWord,
  ClosableAlert,
  DisabledReason,
} from "./ConnectionsParts";
import type { AwsSessionTime, AwsSessionWord } from "./connectionsView";
import { SettingsSection } from "./settingsLayout";

/** The account and role of a profile; a machine sends neither when the profile sets none. */
export interface MachineAwsAccount {
  readonly accountId?: string | undefined;
  readonly roleName?: string | undefined;
}

/** `not-checked` is what an environment that reports `unknown` can say; only this Mac knows why. */
export type AwsSessionState = AwsSessionWord | "not-checked";

/** How a sign-in ended without finishing; a canceled one is silent, so it has no value here. */
export type MachineAwsSignInOutcome = "failed" | "refused" | "timed-out";

export type MachineAwsEntry =
  | {
      readonly kind: "session";
      readonly key: string;
      readonly row: MachineAwsRow;
      readonly state: AwsSessionState;
      /** `null` when no time is known. */
      readonly time: AwsSessionTime | null;
      /** The profiles of the session that carry an account and role to show. */
      readonly profiles?: ReadonlyArray<MachineAwsAccount> | undefined;
      /** Remaining time of the device code as `m:ss`, from the state layer's clock. */
      readonly codeRemaining: string;
      readonly outcome: MachineAwsSignInOutcome | null;
      /** `offer`: this row signs the session in on every machine; `covered`: another row does. */
      readonly signInAll?: "offer" | "covered" | null;
    }
  | { readonly kind: "loading"; readonly key: string; readonly machine: MachineAwsMachine }
  | {
      readonly kind: "unreadable";
      readonly key: string;
      readonly machine: MachineAwsMachine;
      /** Read again from its retry, waiting for the machine's answer. */
      readonly retrying?: boolean;
      /** The last retry that failed, and why. */
      readonly lastAttempt?: {
        readonly atTime: string;
        readonly reason: "not-connected" | "no-answer";
      } | null;
    }
  | {
      readonly kind: "no-sessions";
      readonly key: string;
      readonly machine: MachineAwsMachine;
      readonly reason: "missing-cli" | "not-configured";
    };

export interface MachineAwsSessionsView {
  /** The Mac's entries first, then each environment's, in the order the screen lists them. */
  readonly entries: ReadonlyArray<MachineAwsEntry>;
  /** Profiles without IAM Identity Center, one line per machine that has some. */
  readonly outOfScope: ReadonlyArray<{
    readonly machine: MachineAwsMachine;
    readonly names: ReadonlyArray<string>;
  }>;
}

export interface MachineAwsSessionsActions {
  readonly onRefresh: () => void;
  readonly onSignIn: (row: MachineAwsRow) => void;
  readonly onCancelSignIn: (row: MachineAwsRow) => void;
  readonly onOpenBrowser: (row: MachineAwsRow) => void;
  readonly onCopyCode: (code: string) => void;
  readonly onRetryMachine: (machine: MachineAwsMachine) => void;
  /** Signs the session in on this Mac and on every connected environment that has it. */
  readonly onSignInAll: (session: string) => void;
}

const COLUMN_COUNT = 6;

type Translate = ReturnType<typeof useGT>;
type SessionEntry = Extract<MachineAwsEntry, { readonly kind: "session" }>;
type BadgeVariant = "warning" | "outline" | "info" | "error";

const STATE_BADGE: Record<AwsSessionState, BadgeVariant> = {
  valid: "outline",
  expiring: "warning",
  expired: "error",
  "check-failed": "outline",
  "signing-in": "info",
  none: "outline",
  unavailable: "outline",
  removed: "outline",
  "not-checked": "outline",
};

/** The Mac is worded by the screen; an environment carries its own name. */
function machineName(machine: MachineAwsMachine, gt: Translate): string {
  return machine.kind === "local" ? gt`This Mac` : (machine.label ?? "");
}

function MachineCell({ machine }: { readonly machine: MachineAwsMachine }): ReactElement {
  const gt = useGT();
  const Icon = machine.kind === "local" ? LaptopIcon : ServerIcon;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      {machineName(machine, gt)}
    </span>
  );
}

function StateBadge({ state }: { readonly state: AwsSessionState }): ReactElement {
  const gt = useGT();
  return (
    <Badge variant={STATE_BADGE[state]} size="sm">
      {awsSessionWord(state, gt)}
    </Badge>
  );
}

function AccountCell({
  profiles,
}: {
  readonly profiles: ReadonlyArray<MachineAwsAccount> | undefined;
}): ReactElement {
  const shown = (profiles ?? []).flatMap((profile) =>
    profile.accountId !== undefined && profile.roleName !== undefined
      ? [`${profile.accountId} · ${profile.roleName}`]
      : [],
  );
  // oxlint-disable-next-line t3code/no-em-dash-copy -- the design owner's mark for an empty account cell, as Ahrena Console writes it.
  if (shown.length === 0) return <>—</>;
  return (
    <>
      {shown.map((line, index) => (
        // The machine reports a profile once per name, so a repeated line is the same account twice.
        // oxlint-disable-next-line react/no-array-index-key -- lines can repeat; the list never reorders.
        <p key={`${line}:${index}`}>{line}</p>
      ))}
    </>
  );
}

function ExpiryCell({ time }: { readonly time: AwsSessionTime | null }): ReactElement {
  const gt = useGT();
  return <>{time === null ? "-" : awsSessionPhrase(time, gt)}</>;
}

function SignInButton({
  entry,
  actions,
}: {
  readonly entry: SessionEntry;
  readonly actions: MachineAwsSessionsActions;
}): ReactElement | null {
  const gt = useGT();
  const { row } = entry;
  if (row.signingIn) return null;
  const again = entry.state === "expired" || entry.state === "expiring";
  if (entry.signInAll === "offer") {
    return (
      <Button size="sm" onClick={() => actions.onSignInAll(row.name)}>
        <T context="AWS sign-in button, every machine of the session">Sign in to all</T>
      </Button>
    );
  }
  if (entry.signInAll === "covered" && again) return null;
  const primary = again || entry.state === "none";
  const reason = row.signInAvailable
    ? null
    : gt`This session cannot sign in from here. Sign in from the terminal of ${{ machine: machineName(row.machine, gt) }}.`;
  return (
    <DisabledReason reason={reason}>
      <Button
        size="sm"
        variant={primary ? "default" : "outline"}
        disabled={!row.signInAvailable}
        onClick={() => actions.onSignIn(row)}
      >
        {again ? (
          <T context="AWS sign-in button">Sign in again</T>
        ) : (
          <T context="AWS sign-in button">Sign in</T>
        )}
      </Button>
    </DisabledReason>
  );
}

function SignInProgress({
  entry,
  actions,
}: {
  readonly entry: SessionEntry;
  readonly actions: MachineAwsSessionsActions;
}): ReactElement {
  const gt = useGT();
  const { row } = entry;
  const name = machineName(row.machine, gt);
  const cancel = () => actions.onCancelSignIn(row);
  return (
    <div className="space-y-2">
      {row.machine.kind === "environment" ? (
        <p className="text-xs text-muted-foreground">
          {gt`The sign-in is running on ${{ machine: name }}, not on this Mac.`}
        </p>
      ) : null}
      {row.deviceCode === null ? (
        <div className="space-y-2 py-1">
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <Spinner size="sm" tone="muted" className="mt-0.5 shrink-0" />
            {gt`Waiting for the code from ${{ machine: name }}.`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost-muted" onClick={cancel}>
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : (
        <>
          <AwsSignInPanel
            sessionName={row.name}
            state={{
              kind: "signing-in",
              userCode: row.deviceCode.userCode,
              codeRemaining: entry.codeRemaining,
            }}
            actions={{
              onOpenBrowser: () => actions.onOpenBrowser(row),
              onCopyCode: actions.onCopyCode,
            }}
            onCancel={cancel}
          />
          <p className="break-all font-mono text-xs text-muted-foreground">
            {row.deviceCode.verificationUri}
          </p>
        </>
      )}
    </div>
  );
}

function OutcomeAlert({ entry }: { readonly entry: SessionEntry }): ReactElement | null {
  const gt = useGT();
  const outcome = entry.outcome;
  if (outcome === null) return null;
  const name = machineName(entry.row.machine, gt);
  const copy = {
    failed: {
      title: gt`The sign-in did not finish`,
      description: gt({
        context: "AWS sessions of a machine",
      })`AWS could not complete the request. Try signing in again.`,
    },
    refused: {
      title: gt`Could not start the sign-in on ${{ machine: name }}`,
      description: gt`The AWS CLI on that machine refused the request. Check its installation and try again.`,
    },
    "timed-out": {
      title: gt`The code expired`,
      description: gt`The AWS page was not confirmed in time. Sign in again to generate another code.`,
    },
  }[outcome];
  return (
    <ClosableAlert key={outcome} variant="error">
      <CircleAlertIcon />
      <AlertTitle>{copy.title}</AlertTitle>
      <AlertDescription>{copy.description}</AlertDescription>
    </ClosableAlert>
  );
}

function SessionRows({
  entry,
  actions,
}: {
  readonly entry: SessionEntry;
  readonly actions: MachineAwsSessionsActions;
}): ReactElement {
  const { row } = entry;
  const below = row.signingIn ? (
    <SignInProgress entry={entry} actions={actions} />
  ) : (
    <OutcomeAlert entry={entry} />
  );
  return (
    <>
      <TableRow>
        <TableCell className="whitespace-normal">
          <MachineCell machine={row.machine} />
        </TableCell>
        <TableCell className="whitespace-normal">
          <p className="font-mono font-medium">{row.name}</p>
        </TableCell>
        <TableCell className="whitespace-normal">
          <AccountCell profiles={entry.profiles} />
        </TableCell>
        <TableCell className="whitespace-normal">
          <StateBadge state={entry.state} />
        </TableCell>
        <TableCell className="whitespace-normal">
          <ExpiryCell time={entry.time} />
        </TableCell>
        <TableCell className="whitespace-normal">
          <div className="flex items-center justify-end gap-2">
            <SignInButton entry={entry} actions={actions} />
          </div>
        </TableCell>
      </TableRow>
      {row.signingIn || entry.outcome !== null ? (
        <TableRow>
          <TableCell colSpan={COLUMN_COUNT} className="whitespace-normal">
            {below}
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

function BandRow({
  entry,
  actions,
}: {
  readonly entry: Exclude<MachineAwsEntry, { readonly kind: "session" }>;
  readonly actions: MachineAwsSessionsActions;
}): ReactElement {
  const gt = useGT();
  const name = machineName(entry.machine, gt);
  const message =
    entry.kind === "loading" ? (
      <span className="inline-flex items-center gap-2">
        <Spinner size="sm" tone="muted" className="shrink-0" />
        {gt`Reading the sessions of ${{ machine: name }}`}
      </span>
    ) : entry.kind === "unreadable" ? (
      <span className="inline-flex flex-col gap-1">
        <span className="inline-flex items-center gap-2">
          <CircleAlertIcon className="size-4 shrink-0" aria-hidden />
          {gt`Could not read the sessions of ${{ machine: name }}. Its sessions stay out until it answers.`}
        </span>
        {entry.lastAttempt == null ? null : (
          <span className="text-xs">
            {entry.lastAttempt.reason === "not-connected"
              ? gt`Last attempt at ${{ time: entry.lastAttempt.atTime }}: ${{ machine: name }} is not connected.`
              : gt`Last attempt at ${{ time: entry.lastAttempt.atTime }}: ${{ machine: name }} did not answer.`}
          </span>
        )}
      </span>
    ) : entry.reason === "missing-cli" ? (
      gt`The AWS CLI v2 is not installed on ${{ machine: name }}.`
    ) : (
      gt`${{ machine: name }} has no IAM Identity Center session in its AWS config.`
    );
  const messageSpan = entry.kind === "no-sessions" ? COLUMN_COUNT - 1 : COLUMN_COUNT - 2;
  return (
    <TableRow>
      <TableCell className="whitespace-normal">
        <MachineCell machine={entry.machine} />
      </TableCell>
      <TableCell colSpan={messageSpan} className="whitespace-normal">
        <div className="text-muted-foreground">{message}</div>
      </TableCell>
      {entry.kind === "no-sessions" ? null : (
        <TableCell className="whitespace-normal">
          <div className="flex items-center justify-end gap-2">
            {entry.kind === "loading" ? (
              <Skeleton className="h-7 w-20" aria-hidden />
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={entry.retrying === true}
                onClick={() => actions.onRetryMachine(entry.machine)}
              >
                {entry.retrying === true ? <Spinner /> : null}
                <T context="AWS machine whose sessions could not be read">Try again</T>
              </Button>
            )}
          </div>
        </TableCell>
      )}
    </TableRow>
  );
}

export function MachineAwsSessions({
  view,
  actions,
}: {
  readonly view: MachineAwsSessionsView;
  readonly actions: MachineAwsSessionsActions;
}): ReactElement {
  const gt = useGT();
  return (
    <SettingsSection
      id="connections-aws"
      title={gt`AWS`}
      description={gt`IAM Identity Center sessions found in the AWS config of this Mac and of every connected environment. They use the AWS CLI, so the sign-in runs on each session's machine.`}
      headerAction={
        <Button size="sm" variant="outline" onClick={() => actions.onRefresh()}>
          <T>Refresh</T>
        </Button>
      }
    >
      {view.entries.length === 0 ? (
        <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">
          <T>No IAM Identity Center session on this Mac or on a connected environment.</T>
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="whitespace-normal">
                <T>MACHINE</T>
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
                <T>EXPIRES</T>
              </TableHead>
              <TableHead className="whitespace-normal">
                <span className="sr-only">
                  <T>Actions</T>
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.entries.map((entry) =>
              entry.kind === "session" ? (
                <SessionRows key={entry.key} entry={entry} actions={actions} />
              ) : (
                <BandRow key={entry.key} entry={entry} actions={actions} />
              ),
            )}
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
            {view.outOfScope.map((group) => (
              <li key={group.machine.environmentId ?? "local"} className="flex gap-2">
                <span className="font-medium">{machineName(group.machine, gt)}</span>
                <span className="font-mono">{group.names.join(", ")}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground sm:px-4">
        <InfoIcon className="size-3.5 shrink-0" />
        <T>
          The sign-in runs the AWS CLI on the session's machine, and the session stays in the CLI's
          own cache.
        </T>
      </p>
    </SettingsSection>
  );
}
