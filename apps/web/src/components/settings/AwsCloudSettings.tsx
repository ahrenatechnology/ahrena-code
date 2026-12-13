import { AwsSsmSettings } from "./AwsSsmSettings";
import type { AddEnvironmentPrefill } from "~/state/linkedThreadView";
import type { DesktopAwsAction, DesktopAwsState } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import { useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function AwsCloudSettings({
  onPair,
}: {
  readonly onPair?: ((target: AddEnvironmentPrefill) => void) | undefined;
}) {
  const enabled = useClientSettings((settings) => settings.cloudConnectionsEnabled);
  if (!enabled || !window.desktopBridge?.getAwsState) return null;
  return <AwsCloudContent onPair={onPair} />;
}

function AwsCloudContent({
  onPair,
}: {
  readonly onPair?: ((target: AddEnvironmentPrefill) => void) | undefined;
}) {
  const gt = useGT();
  const bridge = window.desktopBridge;
  const [state, setState] = useState<DesktopAwsState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native CLI operations outlive the settings panel and publish their current state.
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
  const control = (profileName: string, action: DesktopAwsAction["action"]) => {
    if (bridge?.controlAws) perform(() => bridge.controlAws!({ profileName, action }));
  };
  const descriptions = {
    disabled: gt`Disabled in Labs.`,
    unchecked: gt`Check profiles from the AWS CLI on this computer.`,
    available: gt`Use an existing IAM Identity Center profile. Sign-in opens your browser; AWS keeps the credentials.`,
    unavailable: gt`Could not read AWS profiles. Check that the AWS CLI is installed and available.`,
    "unsupported-cli": gt`AWS CLI v2 is required.`,
  };
  const profileStates = {
    unchecked: gt`Session not checked`,
    checking: gt`Checking session`,
    "signing-in": gt`Complete sign-in in your browser`,
    cancelling: gt`Cancelling`,
    ready: gt`Account verified at last check`,
    cancelled: gt`Sign-in or check cancelled; existing sessions were not signed out`,
    failed: gt`Could not verify the session`,
  };
  const problems = {
    busy: gt`Another AWS action is in progress.`,
    "unknown-profile": gt`This profile is no longer available. Check profiles again.`,
    "not-sso": gt`Configure this profile with AWS IAM Identity Center before signing in.`,
    failed: gt`AWS could not complete the request. Check your CLI configuration or try signing in again.`,
    cancelled: gt`The request was cancelled. Cancellation does not revoke an AWS session.`,
  };
  return (
    <SettingsSection title="AWS">
      <SettingsRow
        title={gt`AWS profiles`}
        description={descriptions[state?.status ?? "unchecked"]}
        control={
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !!state?.activeProfile}
            onClick={() => {
              if (bridge?.refreshAwsState) perform(() => bridge.refreshAwsState!());
            }}
          >{gt`Check profiles`}</Button>
        }
      />
      {state?.status === "available" && state.profiles.length === 0 ? (
        <SettingsRow
          title={gt`No configured profiles`}
          description={gt`Set up IAM Identity Center with the AWS CLI, then check again.`}
        />
      ) : null}
      {state?.profiles.map((profile) => (
        <SettingsRow
          key={profile.name}
          title={profile.name}
          description={
            profile.accountId
              ? `${profileStates[profile.state]} · ${profile.accountId}`
              : profileStates[profile.state]
          }
          control={
            <div className="flex items-center gap-2">
              {state.activeProfile === profile.name ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || profile.state === "cancelling"}
                  onClick={() => control(profile.name, "cancel")}
                >{gt`Cancel`}</Button>
              ) : (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || !!state.activeProfile}
                    onClick={() => control(profile.name, "verify")}
                  >{gt`Check session`}</Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || !!state.activeProfile}
                    onClick={() => control(profile.name, "sign-in")}
                  >{gt`Sign in`}</Button>
                </>
              )}
            </div>
          }
        />
      ))}
      {failed || state?.problem ? (
        <SettingsRow
          title={gt`AWS connection`}
          description={
            state?.problem ? problems[state.problem] : gt`Could not reach the desktop app.`
          }
        />
      ) : null}
      <AwsSsmSettings profiles={state?.profiles ?? []} onPair={onPair} />
    </SettingsSection>
  );
}
