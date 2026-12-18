import type { DesktopVpnAction, DesktopVpnState } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { T, useGT } from "gt-react";
import { useClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { useEnvironments } from "../../state/environments";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function LocalVpnSettings(): ReactElement | null {
  const enabled = useClientSettings((settings) => settings.localVpnIntegrationEnabled);
  if (!enabled || !window.desktopBridge?.getVpnState) return null;
  return <LocalVpnContent />;
}

function LocalVpnContent() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const bindings = useClientSettings((settings) => settings.localVpnEnvironmentBindings);
  const [state, setState] = useState<DesktopVpnState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const bridge = window.desktopBridge;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native VPN actions also originate in the tray; subscribe while this panel is mounted and ignore a cached read overtaken by an event.
  useEffect(() => {
    let cancelled = false;
    let received = false;
    const unsubscribe = window.desktopBridge?.onVpnState?.((value) => {
      received = true;
      if (!cancelled) setState(value);
    });
    void window.desktopBridge?.getVpnState?.().then(
      (value) => {
        if (!cancelled && !received) setState(value);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  const perform = (operation: () => Promise<DesktopVpnState | void>, cancel = false) => {
    if (busy && !cancel) return;
    setBusy(true);
    setFailed(false);
    void operation()
      .then(
        (value) => {
          if (value) setState(value);
        },
        () => setFailed(true),
      )
      .finally(() => setBusy(false));
  };
  const control = (action: DesktopVpnAction) => {
    if (bridge?.controlVpn)
      perform(
        () => bridge.controlVpn!(action),
        action.action === "disconnect" &&
          state?.operation?.profileName === action.profileName &&
          state.operation.action === "connect",
      );
  };
  const status = state?.status ?? "unchecked";
  const running = busy || state?.operation?.phase === "running";
  const descriptions = {
    disabled: gt`Disabled in Labs.`,
    unsupported: gt`VPN integration is available on macOS with Tunnelblick.`,
    unchecked: gt`Check profiles and connection status. macOS may ask for Automation permission.`,
    "not-installed": gt`Tunnelblick was not found in Applications.`,
    "not-running": gt`Open Tunnelblick, then check again.`,
    available: gt`VPNs run on this computer. Linking an environment does not connect automatically.`,
    unavailable: gt`Could not check Tunnelblick. Check Automation permission and try again.`,
  };
  const profileStates = {
    connected: gt`Connected`,
    disconnected: gt`Off`,
    connecting: gt`Connecting`,
    unknown: gt`Unknown`,
  };
  const problems = {
    busy: gt`Another VPN action is pending. Check its state or disconnect it before connecting again.`,
    unavailable: gt`Could not check the VPN client. No new connection was started.`,
    "missing-profile": gt`This VPN profile is no longer available. Check again.`,
    "missing-environment": gt`Link this VPN to an existing environment before connecting.`,
    "other-vpn-active": gt`Disconnect the other Tunnelblick VPN first. Simultaneous routes and DNS are not verified yet.`,
    "command-failed": gt`The command could not be confirmed. Check the VPN state before trying again.`,
    "not-confirmed": gt`The VPN has not confirmed the requested state. Check again or disconnect to cancel.`,
  };
  const knownEnvironments = environments.filter((environment) =>
    state?.environments?.some((target) => target.environmentId === environment.environmentId),
  );
  const actions = (name: string) => {
    const profile = state?.profiles.find((value) => value.name === name);
    if (!profile) return null;
    const pending = state?.operation?.profileName === name;
    const canDisconnect = profile.state !== "disconnected" || pending;
    const canCancel = pending && state.operation?.action === "connect";
    return (
      <>
        <span className="text-xs text-muted-foreground">
          {pending ? gt`Pending` : profileStates[profile.state]}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={
            (running && !canCancel) || !bridge?.controlVpn || (!canDisconnect && !!state?.operation)
          }
          onClick={() =>
            control({ profileName: name, action: canDisconnect ? "disconnect" : "connect" })
          }
        >
          {canDisconnect ? gt`Disconnect` : gt`Connect`}
        </Button>
      </>
    );
  };
  return (
    <SettingsSection title={gt`VPNs`}>
      <SettingsRow
        title={gt`Tunnelblick`}
        description={descriptions[status]}
        devicePreference
        control={
          <div className="flex items-center gap-2">
            {status !== "unsupported" ? (
              <Button
                variant="outline"
                size="sm"
                disabled={running}
                onClick={() => {
                  if (bridge?.refreshVpnState) perform(bridge.refreshVpnState);
                }}
              >
                <T>Check</T>
              </Button>
            ) : null}
            {["not-running", "unavailable"].includes(status) ? (
              <Button
                variant="outline"
                size="sm"
                disabled={running}
                onClick={() => {
                  if (bridge?.openVpnClient) perform(bridge.openVpnClient);
                }}
              >
                <T>Open Tunnelblick</T>
              </Button>
            ) : null}
          </div>
        }
      />
      {status === "available"
        ? knownEnvironments.map((environment) => {
            const binding = bindings.find(
              (value) => value.environmentId === environment.environmentId,
            );
            return (
              <SettingsRow
                key={environment.environmentId}
                title={environment.label}
                description={gt`VPN on this computer`}
                devicePreference
                control={
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={binding?.profileName ?? ""}
                      disabled={running}
                      onValueChange={(profileName) => {
                        if (profileName === null) return;
                        perform(async () => {
                          await updateClientSettings({
                            localVpnEnvironmentBindings: [
                              ...bindings.filter(
                                (value) => value.environmentId !== environment.environmentId,
                              ),
                              ...(profileName
                                ? [{ environmentId: environment.environmentId, profileName }]
                                : []),
                            ],
                          });
                          return await bridge?.getVpnState?.();
                        });
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label={gt`VPN for ${{ environment: environment.label }}`}
                      >
                        <SelectValue>{binding?.profileName || gt`No VPN`}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="">
                          <T>No VPN</T>
                        </SelectItem>
                        {state?.profiles.map((profile) => (
                          <SelectItem key={profile.name} value={profile.name}>
                            {profile.name}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                    {binding ? actions(binding.profileName) : null}
                  </div>
                }
              />
            );
          })
        : null}
      {state?.profiles
        .filter(
          (profile) =>
            !bindings.some(
              (binding) =>
                binding.profileName === profile.name &&
                knownEnvironments.some(
                  (environment) => environment.environmentId === binding.environmentId,
                ),
            ) &&
            (profile.state !== "disconnected" || state.operation?.profileName === profile.name),
        )
        .map((profile) => (
          <SettingsRow
            key={profile.name}
            title={profile.name}
            description={gt`No linked environment`}
            control={<div className="flex items-center gap-2">{actions(profile.name)}</div>}
          />
        ))}
      {status === "available" && knownEnvironments.length === 0 ? (
        <SettingsRow title={null} description={gt`Add a remote environment above to link a VPN.`} />
      ) : null}
      {status === "available" && state?.profiles.length === 0 ? (
        <SettingsRow title={null} description={gt`No VPN profiles found.`} />
      ) : null}
      {state?.problem ? <SettingsRow title={null} description={problems[state.problem]} /> : null}
      {failed ? (
        <SettingsRow
          title={null}
          description={gt`Could not access the local VPN client. Try again.`}
        />
      ) : null}
      <SettingsRow
        title={null}
        description={gt`Disconnecting a VPN affects every environment using it. Links do not isolate traffic; another active Tunnelblick VPN blocks a new connection.`}
      />
    </SettingsSection>
  );
}
