import type { DesktopAwsState, DesktopSsmAction, DesktopSsmState } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import type { AddEnvironmentPrefill } from "~/state/linkedThreadView";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";

export function AwsSsmSettings({
  profiles,
  onPair,
}: {
  readonly profiles: DesktopAwsState["profiles"];
  readonly onPair?: ((target: AddEnvironmentPrefill) => void) | undefined;
}) {
  const gt = useGT();
  const [state, setState] = useState<DesktopSsmState | null>(null);
  const [profileName, setProfileName] = useState("");
  const [region, setRegion] = useState("");
  const [port, setPort] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- SSM processes outlive this panel; subscribe to their owner and reject stale initial snapshots.
  useEffect(() => {
    let disposed = false;
    const initial = revision.current;
    const unsubscribe = window.desktopBridge?.onSsmState?.((value) => {
      revision.current++;
      if (!disposed) setState(value);
    });
    void window.desktopBridge?.getSsmState?.().then(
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
  if (!window.desktopBridge?.controlSsm) return null;
  const active = state && ["discovering", "connecting", "ready", "stopping"].includes(state.phase);
  const profile = profiles.find((value) => value.name === profileName && value.state === "ready");
  const context =
    profile?.accountId && /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region)
      ? { profileName, accountId: profile.accountId, region }
      : null;
  const remotePort = Number(port);
  const validPort = Number.isInteger(remotePort) && remotePort >= 1024 && remotePort <= 65535;
  const perform = (action: DesktopSsmAction) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const initial = revision.current;
    void window.desktopBridge!.controlSsm!(action)
      .then(
        (value) => {
          if (revision.current === initial) setState(value);
        },
        () => setFailed(true),
      )
      .finally(() => setBusy(false));
  };
  const phases = {
    idle: gt`Choose a verified profile and region.`,
    discovering: gt`Finding managed machines…`,
    available: gt`Choose an online managed machine.`,
    connecting: gt`Opening SSM and looking for the Code server…`,
    ready: gt`Code server found. Pairing still controls access.`,
    stopping: gt`Stopping the owned SSM process…`,
    failed: gt`The SSM request could not be completed.`,
  };
  const problems = {
    disabled: gt`Cloud connections is disabled in Labs.`,
    busy: gt`Stop the current SSM request before starting another.`,
    "identity-mismatch": gt`The account or environment identity changed. The connection was refused.`,
    unavailable: gt`Check the CLI, Session Manager plugin, region, permissions and managed-node availability.`,
    "no-server": gt`No compatible Code server answered on that port. Start it on the remote machine first.`,
    unsupported: gt`Managed SSM tunnels are not yet supported on Windows.`,
    stopped: gt`The owned SSM request stopped. The remote Code server and AWS sign-in were preserved.`,
  };
  return (
    <>
      <SettingsRow
        title={gt`Managed machines`}
        description={phases[state?.phase ?? "idle"]}
        control={
          <Select
            value={profileName}
            onValueChange={(value) => setProfileName(value ?? "")}
            disabled={busy || !!active}
          >
            <SelectTrigger aria-label={gt`AWS profile`}>
              <SelectValue>{profileName || gt`Choose profile`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {profiles
                .filter((value) => value.state === "ready" && value.accountId)
                .map((value) => (
                  <SelectItem key={value.name} value={value.name}>
                    {value.name}
                  </SelectItem>
                ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={gt`AWS region`}
        description={gt`Only existing SSM managed nodes are listed. No machines or permissions are created.`}
        control={
          <div className="flex items-center gap-2">
            <Input
              aria-label={gt`AWS region`}
              value={region}
              onValueChange={setRegion}
              disabled={busy || !!active}
              placeholder="us-east-1"
              size="sm"
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!context || busy || !!active}
              onClick={() => {
                if (context) perform({ action: "discover", context });
              }}
            >{gt`Find machines`}</Button>
          </div>
        }
      />
      {state?.context ? (
        <SettingsRow
          title={`${state.context.accountId} · ${state.context.region}`}
          description={state.context.profileName}
        />
      ) : null}
      {state?.nodes.length ? (
        <SettingsRow
          title={gt`Code server port`}
          description={gt`The Code server must already be running. This does not install or start remote software.`}
          control={
            <Input
              aria-label={gt`Code server port`}
              value={port}
              onValueChange={setPort}
              disabled={busy || !!active}
              inputMode="numeric"
              size="sm"
            />
          }
        />
      ) : null}
      {state?.nodes.map((node) => (
        <SettingsRow
          key={node.id}
          title={node.id}
          description={`${node.platform} · ${node.status}`}
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !!active || !validPort || node.status !== "Online"}
              onClick={() => {
                if (state.context)
                  perform({
                    action: "connect",
                    context: state.context,
                    instanceId: node.id,
                    remotePort,
                  });
              }}
            >{gt`Open tunnel`}</Button>
          }
        />
      ))}
      {state?.truncated ? (
        <SettingsRow
          title={gt`Result limit reached`}
          description={gt`Showing up to 250 managed machines. Use a more specific AWS profile or region.`}
        />
      ) : null}
      {active ? (
        <SettingsRow
          title={state?.tunnel?.label ?? gt`SSM request`}
          description={state?.tunnel?.instanceId}
          control={
            <div className="flex items-center gap-2">
              {state?.tunnel && onPair ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (state.tunnel)
                      onPair({
                        environmentId: state.tunnel.environmentId,
                        label: state.tunnel.label,
                        host: state.tunnel.httpBaseUrl,
                      });
                  }}
                >{gt`Pair environment`}</Button>
              ) : null}
              <Button
                variant="outline"
                size="sm"
                disabled={busy || state?.phase === "stopping"}
                onClick={() => perform({ action: "disconnect" })}
              >{gt`Disconnect`}</Button>
            </div>
          }
        />
      ) : null}
      {failed || state?.problem ? (
        <SettingsRow
          title={gt`SSM connection`}
          description={
            state?.problem ? problems[state.problem] : gt`Could not reach the desktop app.`
          }
        />
      ) : null}
    </>
  );
}
