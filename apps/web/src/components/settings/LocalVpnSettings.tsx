import type { DesktopVpnState } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { T, useGT } from "gt-react";
import { useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function LocalVpnSettings() {
  const enabled = useClientSettings((settings) => settings.localVpnIntegrationEnabled);
  if (!enabled || !window.desktopBridge?.getVpnState) return null;
  return <LocalVpnContent />;
}

function LocalVpnContent() {
  const gt = useGT();
  const [state, setState] = useState<DesktopVpnState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const bridge = window.desktopBridge;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The native snapshot has no push subscription; entering this panel reads its cached value without scanning profiles or prompting for Automation.
  useEffect(() => {
    let cancelled = false;
    void window.desktopBridge?.getVpnState?.().then(
      (value) => {
        if (!cancelled) setState(value);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = () => {
    if (busy || !bridge?.refreshVpnState) return;
    setBusy(true);
    setFailed(false);
    void bridge.refreshVpnState().then(
      (value) => {
        setState(value);
        setBusy(false);
      },
      () => {
        setFailed(true);
        setBusy(false);
      },
    );
  };
  const openClient = () => {
    if (busy || !bridge?.openVpnClient) return;
    setBusy(true);
    setFailed(false);
    void bridge.openVpnClient().then(
      () => setBusy(false),
      () => {
        setFailed(true);
        setBusy(false);
      },
    );
  };
  const status = state?.status ?? "unchecked";
  const descriptions = {
    disabled: gt`Disabled in Labs.`,
    unsupported: gt`VPN integration is available on macOS with Tunnelblick.`,
    unchecked: gt`Check profiles and connection status. macOS may ask for Automation permission.`,
    "not-installed": gt`Tunnelblick was not found in Applications.`,
    "not-running": gt`Open Tunnelblick, then check again.`,
    available: gt`Status at last check. Connect and disconnect in Tunnelblick.`,
    unavailable: gt`Could not check Tunnelblick. Check Automation permission and try again.`,
  };
  const profileStates = {
    connected: gt`Connected`,
    disconnected: gt`Off`,
    connecting: gt`Connecting`,
    unknown: gt`Unknown`,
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
              <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>
                {busy ? gt`Checking…` : gt`Check`}
              </Button>
            ) : null}
            {["available", "not-running", "unavailable"].includes(status) ? (
              <Button variant="outline" size="sm" disabled={busy} onClick={openClient}>
                <T>Open Tunnelblick</T>
              </Button>
            ) : null}
          </div>
        }
      />
      {state?.profiles.map((profile) => (
        <SettingsRow
          key={profile.name}
          title={profile.name}
          description={gt`This computer`}
          control={
            <span className="text-xs text-muted-foreground">{profileStates[profile.state]}</span>
          }
        />
      ))}
      {status === "available" && state?.profiles.length === 0 ? (
        <SettingsRow title={null} description={gt`No VPN profiles found.`} />
      ) : null}
      {failed ? (
        <SettingsRow
          title={null}
          description={gt`Could not access the local VPN client. Try again.`}
        />
      ) : null}
      <SettingsRow
        title={null}
        description={gt`VPNs use this computer's network, not the selected remote environment. Multiple connections do not isolate routes or DNS. Manage conflicting networks in separate machines.`}
      />
    </SettingsSection>
  );
}
