import type { DesktopVpnAction, DesktopVpnProfileEntry, DesktopVpnState } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { T, useGT } from "gt-react";
import { useLocalVpnAvailable } from "../../hooks/useLocalVpnAvailable";
import { useClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { useEnvironments } from "../../state/environments";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function LocalVpnSettings(): ReactElement | null {
  const available = useLocalVpnAvailable();
  if (!available) return null;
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
    if (bridge?.controlVpn) perform(() => bridge.controlVpn!(action));
  };
  const status = state?.status ?? "disabled";
  const ready = status === "ready";
  const helperDescriptions = {
    unknown: gt`Check that the VPN helper is approved.`,
    approved: gt`The VPN helper is approved. VPNs run on this computer.`,
    "approval-pending": gt`Approval pending in macOS. Open System Settings and allow the VPN helper.`,
    "not-installed": gt`The VPN helper is not installed in this build.`,
  };
  const phaseText = {
    disconnected: gt`Off`,
    connecting: gt`Connecting`,
    "awaiting-input": gt`Waiting for sign-in`,
    "awaiting-browser": gt`Waiting for sign-in in the browser`,
    connected: gt`Connected`,
    reconnecting: gt`Reconnecting`,
    disconnecting: gt`Disconnecting`,
    error: gt`Could not connect`,
  };
  const problems = {
    busy: gt`Another VPN action is pending. Disconnect it before connecting again.`,
    "unknown-profile": gt`This VPN profile is no longer available.`,
    "other-vpn-active": gt`Disconnect the other VPN first.`,
    "not-connected": gt`This VPN is not connected.`,
    "helper-not-approved": gt`Approve the VPN helper in macOS first.`,
    "storage-unavailable": gt`Could not read or save the VPN profiles on this computer.`,
    "invalid-answer": gt`The sign-in answer was not accepted.`,
  };
  const knownEnvironments = environments.filter((environment) =>
    state?.environments?.some((target) => target.environmentId === environment.environmentId),
  );
  const actions = (profile: DesktopVpnProfileEntry) => {
    const idle =
      profile.connection.phase === "disconnected" || profile.connection.phase === "error";
    return (
      <>
        <span className="text-xs text-muted-foreground">{phaseText[profile.connection.phase]}</span>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !bridge?.controlVpn || profile.connection.phase === "disconnecting"}
          onClick={() =>
            control({ action: idle ? "connect" : "disconnect", profileId: profile.id })
          }
        >
          {idle ? gt`Connect` : gt`Disconnect`}
        </Button>
      </>
    );
  };
  const profileByName = (name: string) => state?.profiles.find((value) => value.name === name);
  return (
    <SettingsSection title={gt`VPNs`}>
      <SettingsRow
        title={gt`VPN helper`}
        description={helperDescriptions[state?.helper ?? "unknown"]}
        devicePreference
        control={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                if (bridge?.refreshVpnState) perform(bridge.refreshVpnState);
              }}
            >
              <T>Check</T>
            </Button>
            {state?.helper === "approval-pending" ? (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => control({ action: "open-helper-settings" })}
              >
                <T>Open System Settings…</T>
              </Button>
            ) : null}
          </div>
        }
      />
      {ready
        ? knownEnvironments.map((environment) => {
            const binding = bindings.find(
              (value) => value.environmentId === environment.environmentId,
            );
            const bound = binding ? profileByName(binding.profileName) : undefined;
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
                      disabled={busy}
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
                          <SelectItem key={profile.id} value={profile.name}>
                            {profile.name}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                    {bound ? actions(bound) : null}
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
            ) && profile.connection.phase !== "disconnected",
        )
        .map((profile) => (
          <SettingsRow
            key={profile.id}
            title={profile.name}
            description={gt`No linked environment`}
            control={<div className="flex items-center gap-2">{actions(profile)}</div>}
          />
        ))}
      {ready && knownEnvironments.length === 0 ? (
        <SettingsRow title={null} description={gt`Add a remote environment above to link a VPN.`} />
      ) : null}
      {ready && state?.profiles.length === 0 ? (
        <SettingsRow title={null} description={gt`No VPN profiles imported.`} />
      ) : null}
      {state?.problem ? <SettingsRow title={null} description={problems[state.problem]} /> : null}
      {failed ? (
        <SettingsRow title={null} description={gt`Could not access the local VPN. Try again.`} />
      ) : null}
      <SettingsRow
        title={null}
        description={gt`Disconnecting a VPN affects every environment using it. Links do not isolate traffic.`}
      />
    </SettingsSection>
  );
}
