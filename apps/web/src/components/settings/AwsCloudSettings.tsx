import type {
  DesktopAwsAction,
  DesktopAwsFlow,
  DesktopAwsProblem,
  DesktopAwsSessionEntry,
  DesktopAwsState,
} from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { useGT } from "gt-react";
import { useAwsCloudAvailable } from "../../hooks/useAwsCloudAvailable";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { SettingsRow, SettingsSection } from "./settingsLayout";

type Control = (action: DesktopAwsAction) => void;

export function AwsCloudSettings(): ReactElement | null {
  const available = useAwsCloudAvailable();
  if (!available) return null;
  return <AwsCloudContent />;
}

function useAwsState() {
  const bridge = window.desktopBridge;
  const [state, setState] = useState<DesktopAwsState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native sign-in operations outlive the settings panel and publish their current state.
  useEffect(() => {
    let disposed = false;
    const initial = revision.current;
    const unsubscribe = window.desktopBridge?.onAwsState?.((value) => {
      revision.current++;
      if (!disposed) setState(value);
    });
    void window.desktopBridge?.getAwsState?.().then(
      (value) => {
        if (!disposed && revision.current === initial) setState(value);
      },
      () => {
        if (!disposed) setFailed(true);
      },
    );
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);
  const control: Control = (action) => {
    if (busy || !bridge?.controlAws) return;
    setBusy(true);
    setFailed(false);
    const initial = revision.current;
    void bridge
      .controlAws(action)
      .then(
        (value) => {
          if (revision.current === initial) setState(value);
        },
        () => setFailed(true),
      )
      .finally(() => setBusy(false));
  };
  return { state, busy, failed, control };
}

function AwsCloudContent() {
  const gt = useGT();
  const { state, busy, failed, control } = useAwsState();
  const problems: Record<DesktopAwsProblem, string> = {
    busy: gt`Another AWS action is in progress.`,
    "unknown-selection": gt`That account or role is no longer available. Sign in again.`,
    "unknown-session": gt`That session no longer exists.`,
    "session-exists": gt`A session with that name already exists.`,
    "too-many-sessions": gt`You can keep up to 32 sessions.`,
    denied: gt`Sign-in was denied in the browser.`,
    expired: gt`The sign-in expired. Sign in again.`,
    failed: gt`AWS could not complete the request. Try signing in again.`,
    cancelled: gt`The request was cancelled. Cancellation does not sign you out.`,
    "storage-unavailable": gt`Secure storage is unavailable, so this sign-in will not be kept after you quit.`,
  };
  const sessions = state?.sessions ?? [];
  const importable = state?.importable ?? [];
  return (
    <SettingsSection
      title="AWS"
      headerAction={
        importable.length > 0 ? (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => control({ action: "import" })}
          >{gt`Import from AWS config`}</Button>
        ) : null
      }
    >
      {state?.status === "disabled" ? (
        <SettingsRow title={gt`IAM Identity Center`} description={gt`Disabled in Labs.`} />
      ) : (
        <>
          <SessionsTable state={state} sessions={sessions} busy={busy} control={control} />
          <AddSessionRow busy={busy} control={control} />
        </>
      )}
      <p className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
        {gt`Sign in opens this Mac's browser and finishes the login through the AWS SDK, with no AWS CLI.`}
      </p>
      {failed || state?.problem ? (
        <SettingsRow
          title={gt`AWS connection`}
          description={
            state?.problem ? problems[state.problem] : gt`Could not reach the desktop app.`
          }
        />
      ) : null}
    </SettingsSection>
  );
}

function SessionsTable(props: {
  readonly state: DesktopAwsState | null;
  readonly sessions: ReadonlyArray<DesktopAwsSessionEntry>;
  readonly busy: boolean;
  readonly control: Control;
}) {
  const gt = useGT();
  if (props.sessions.length === 0)
    return (
      <SettingsRow
        title={gt`IAM Identity Center`}
        description={gt`Add a session, or import the ones in your AWS config.`}
      />
    );
  const flow = props.state?.flow ?? null;
  const locked = props.busy || flow !== null || props.state?.status === "signing-in";
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{gt`SESSION`}</TableHead>
          <TableHead>{gt`PROFILES`}</TableHead>
          <TableHead>{gt`STATE`}</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.sessions.flatMap((session) => [
          <SessionRow key={session.id} session={session} locked={locked} control={props.control} />,
          flow?.sessionId === session.id ? (
            <TableRow key={`${session.id}:flow`}>
              <TableCell colSpan={4}>
                <FlowPanel flow={flow} busy={props.busy} control={props.control} />
              </TableCell>
            </TableRow>
          ) : null,
        ])}
      </TableBody>
    </Table>
  );
}

function SessionRow(props: {
  readonly session: DesktopAwsSessionEntry;
  readonly locked: boolean;
  readonly control: Control;
}) {
  const gt = useGT();
  const { session, locked, control } = props;
  const profiles =
    session.profiles.length === 1
      ? (session.profiles[0]?.name ?? "")
      : gt`${session.profiles.length} profiles`;
  const labels: Record<DesktopAwsSessionEntry["status"], string> = {
    "signed-out": gt`Signed out`,
    "signing-in": gt`Signing in`,
    valid: gt`Valid`,
    expired: gt`Session expired`,
    "storage-unavailable": gt`Not saved`,
  };
  const signedIn = session.status === "valid" || session.status === "expired";
  return (
    <TableRow>
      <TableCell>
        <span className="font-mono text-xs">{session.id}</span>
      </TableCell>
      <TableCell>{profiles}</TableCell>
      <TableCell>
        <Badge variant={session.status === "expired" ? "error" : "outline"}>
          {labels[session.status]}
        </Badge>
        {session.expiresAt ? (
          <span className="ml-2 text-xs text-muted-foreground">
            {new Date(session.expiresAt).toLocaleString()}
          </span>
        ) : null}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            size="sm"
            variant={signedIn ? "outline" : "default"}
            disabled={locked}
            onClick={() => control({ action: "sign-in", sessionId: session.id })}
          >
            {signedIn ? gt`Sign in to session again` : gt`Sign in to session`}
          </Button>
          {signedIn ? (
            <Button
              size="sm"
              variant="outline"
              disabled={locked}
              onClick={() => control({ action: "sign-out", sessionId: session.id })}
            >{gt`Sign out`}</Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={locked}
            onClick={() => control({ action: "remove-session", sessionId: session.id })}
          >{gt`Remove`}</Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

function FlowPanel(props: {
  readonly flow: DesktopAwsFlow;
  readonly busy: boolean;
  readonly control: Control;
}) {
  const gt = useGT();
  const { flow, busy, control } = props;
  const sessionId = flow.sessionId;
  return (
    <div className="flex flex-col gap-2 py-1">
      {flow.step === "device-code" && flow.deviceCode ? (
        <p className="text-sm">
          {gt`Check that your browser shows this code, then approve the sign-in.`}{" "}
          <code className="font-medium">{flow.deviceCode.userCode}</code>
        </p>
      ) : null}
      {flow.step === "working" ? (
        <p className="text-sm text-muted-foreground">{gt`Complete sign-in in your browser`}</p>
      ) : null}
      {flow.step === "choosing-account"
        ? flow.accounts.map((account) => (
            <div key={account.accountId} className="flex items-center justify-between gap-2">
              <span className="text-sm">
                {account.accountName || account.accountId}{" "}
                <span className="text-xs text-muted-foreground">{account.accountId}</span>
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  control({ action: "select-account", sessionId, accountId: account.accountId })
                }
              >{gt`Use account`}</Button>
            </div>
          ))
        : null}
      {flow.step === "choosing-role" && flow.selectedAccountId !== null
        ? flow.roles.map((roleName) => (
            <div key={roleName} className="flex items-center justify-between gap-2">
              <span className="text-sm">{roleName}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  control({
                    action: "select-role",
                    sessionId,
                    accountId: flow.selectedAccountId!,
                    roleName,
                  })
                }
              >{gt`Use role`}</Button>
            </div>
          ))
        : null}
      <div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => control({ action: "cancel", sessionId })}
        >{gt`Cancel`}</Button>
      </div>
    </div>
  );
}

function AddSessionRow(props: { readonly busy: boolean; readonly control: Control }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [sessionId, setSessionId] = useState("");
  const [startUrl, setStartUrl] = useState("");
  const [region, setRegion] = useState("");
  const complete = sessionId.length > 0 && startUrl.length > 0 && region.length > 0;
  if (!open)
    return (
      <SettingsRow
        title={gt`Add session`}
        description={gt`Find the start URL and region in your AWS access portal settings.`}
        control={
          <Button
            size="sm"
            variant="outline"
            onClick={() => setOpen(true)}
          >{gt`Add session`}</Button>
        }
      />
    );
  return (
    <SettingsRow
      title={gt`Add session`}
      control={
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={gt`Session name`}
            placeholder="my-company"
            value={sessionId}
            onChange={(event) => setSessionId(event.target.value)}
          />
          <Input
            aria-label={gt`Start URL`}
            placeholder="https://example.awsapps.com/start"
            value={startUrl}
            onChange={(event) => setStartUrl(event.target.value)}
          />
          <Input
            aria-label={gt`Region`}
            placeholder="us-east-1"
            value={region}
            onChange={(event) => setRegion(event.target.value)}
          />
          <Button
            size="sm"
            disabled={props.busy || !complete}
            onClick={() => {
              props.control({ action: "add-session", sessionId, startUrl, region });
              setOpen(false);
              setSessionId("");
              setStartUrl("");
              setRegion("");
            }}
          >{gt`Save`}</Button>
          <Button size="sm" variant="outline" onClick={() => setOpen(false)}>{gt`Cancel`}</Button>
        </div>
      }
    />
  );
}
