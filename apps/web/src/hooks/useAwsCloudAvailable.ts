import { useClientSettings } from "./useSettings";

/**
 * Whether the AWS cloud connections are usable here: the device-local Labs flag
 * is on and the desktop bridge exposes the AWS state.
 */
export function useAwsCloudAvailable(): boolean {
  const enabled = useClientSettings((settings) => settings.cloudConnectionsEnabled);
  return enabled && Boolean(window.desktopBridge?.getAwsState);
}
