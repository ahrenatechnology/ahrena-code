import { useClientSettings } from "./useSettings";

/**
 * Whether the local VPN integration is usable here: the device-local Labs flag
 * is on and the desktop bridge exposes the VPN state.
 */
export function useLocalVpnAvailable(): boolean {
  const enabled = useClientSettings((settings) => settings.localVpnIntegrationEnabled);
  return enabled && Boolean(window.desktopBridge?.getVpnState);
}
