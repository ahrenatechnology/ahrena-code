import type { ReactElement } from "react";

import { useLocalVpnAvailable } from "../../hooks/useLocalVpnAvailable";
import { useEnvironments } from "../../state/environments";
import { useVpnConnections } from "./useVpnConnections";
import { VpnSettingsSection } from "./VpnSettingsSection";

/** The VPN section of the Connections screen, driven by the desktop bridge. */
export function VpnConnectionsSettings(): ReactElement | null {
  const available = useLocalVpnAvailable();
  if (!available) return null;
  return <VpnConnectionsContent />;
}

function VpnConnectionsContent(): ReactElement | null {
  const { environments } = useEnvironments();
  const { view, actions } = useVpnConnections(
    environments.map((environment) => ({
      environmentId: environment.environmentId,
      label: environment.label,
    })),
  );
  if (view === null) return null;
  return <VpnSettingsSection view={view} actions={actions} />;
}
