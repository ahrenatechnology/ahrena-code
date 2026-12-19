import type { DesktopAwsAction, DesktopAwsState } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { useGT } from "gt-react";
import { useAwsCloudAvailable } from "../../hooks/useAwsCloudAvailable";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function AwsCloudSettings(): ReactElement | null {
  const available = useAwsCloudAvailable();
  if (!available) return null;
  return <AwsCloudContent />;
}

function AwsCloudContent() {
  const gt = useGT();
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
  const perform = (operation: () => Promise<DesktopAwsState>) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const initial = revision.current;
    void operation()
      .then(
        (value) => {
          if (revision.current === initial) setState(value);
        },
        () => setFailed(true),
      )
      .finally(() => setBusy(false));
  };
  const control = (action: DesktopAwsAction) => {
    if (bridge?.controlAws) perform(() => bridge.controlAws!(action));
  };
  const statuses = {
    disabled: gt`Disabled in Labs.`,
    "needs-setup": gt`Enter your IAM Identity Center start URL and region to sign in. No AWS CLI is needed.`,
    "signed-out": gt`Sign in opens your browser. Tokens are stored encrypted by your operating system.`,
    "signing-in": gt`Complete sign-in in your browser`,
    "choosing-account": gt`Choose an AWS account`,
    "choosing-role": gt`Choose a role`,
    ready: gt`Signed in`,
  };
  const problems = {
    busy: gt`Another AWS action is in progress.`,
    "needs-setup": gt`Enter the start URL and region first.`,
    "unknown-selection": gt`That account or role is no longer available. Sign in again.`,
    denied: gt`Sign-in was denied in the browser.`,
    expired: gt`The sign-in expired. Sign in again.`,
    failed: gt`AWS could not complete the request. Try signing in again.`,
    cancelled: gt`The request was cancelled. Cancellation does not sign you out.`,
    "storage-unavailable": gt`Secure storage is unavailable, so this sign-in will not be kept after you quit.`,
  };
  const status = state?.status ?? "needs-setup";
  const idle = status === "needs-setup" || status === "signed-out";
  return (
    <SettingsSection title="AWS">
      <SettingsRow
        title={gt`IAM Identity Center`}
        description={statuses[status]}
        control={
          status === "signing-in" ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => control({ action: "cancel" })}
            >{gt`Cancel`}</Button>
          ) : status === "disabled" || idle ? null : (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => control({ action: "sign-out" })}
            >{gt`Sign out`}</Button>
          )
        }
      />
      {idle ? (
        <SetupRow
          key={`${state?.setup?.startUrl ?? ""}|${state?.setup?.region ?? ""}`}
          state={state}
          busy={busy}
          onControl={control}
        />
      ) : null}
      {status === "signing-in" && state?.deviceCode ? (
        <SettingsRow
          title={gt`Confirmation code`}
          description={gt`Check that your browser shows this code, then approve the sign-in.`}
          control={<code className="text-sm font-medium">{state.deviceCode.userCode}</code>}
        />
      ) : null}
      {status === "choosing-account"
        ? state?.accounts.map((account) => (
            <SettingsRow
              key={account.accountId}
              title={account.accountName || account.accountId}
              description={account.accountId}
              control={
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    control({ action: "select-account", accountId: account.accountId })
                  }
                >{gt`Use account`}</Button>
              }
            />
          ))
        : null}
      {status === "choosing-role" && state?.selectedAccountId
        ? state.roles.map((roleName) => (
            <SettingsRow
              key={roleName}
              title={roleName}
              description={state.selectedAccountId}
              control={
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    control({
                      action: "select-role",
                      accountId: state.selectedAccountId!,
                      roleName,
                    })
                  }
                >{gt`Use role`}</Button>
              }
            />
          ))
        : null}
      {status === "ready" && state?.session ? (
        <SettingsRow
          title={`${state.session.accountId} · ${state.session.roleName}`}
          description={gt`Session expires ${state.session.expiresAt}`}
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => control({ action: "verify" })}
            >{gt`Check session`}</Button>
          }
        />
      ) : null}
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

function SetupRow(props: {
  readonly state: DesktopAwsState | null;
  readonly busy: boolean;
  readonly onControl: (action: DesktopAwsAction) => void;
}) {
  const gt = useGT();
  const [startUrl, setStartUrl] = useState(props.state?.setup?.startUrl ?? "");
  const [region, setRegion] = useState(props.state?.setup?.region ?? "");
  const complete = startUrl.length > 0 && region.length > 0;
  return (
    <SettingsRow
      title={gt`Start URL and region`}
      description={gt`Find these in your AWS access portal settings.`}
      control={
        <div className="flex flex-wrap items-center gap-2">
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
            variant="outline"
            size="sm"
            disabled={props.busy || !complete}
            onClick={() => props.onControl({ action: "configure", startUrl, region })}
          >{gt`Save`}</Button>
          <Button
            size="sm"
            disabled={props.busy || props.state?.setup === null}
            onClick={() => props.onControl({ action: "sign-in" })}
          >{gt`Sign in`}</Button>
          {props.state?.importable.map((session) => (
            <Button
              key={session.name}
              variant="outline"
              size="sm"
              disabled={props.busy}
              onClick={() => props.onControl({ action: "import", sessionName: session.name })}
            >{gt`Import ${session.name}`}</Button>
          ))}
        </div>
      }
    />
  );
}
