import type { ReactElement } from "react";

import { useAwsCloudAvailable } from "../../hooks/useAwsCloudAvailable";
import { AwsSettingsSection } from "./AwsSettingsSection";
import { useAwsConnections } from "./useAwsConnections";

/** The AWS section of the Connections screen, driven by the desktop bridge. */
export function AwsConnectionsSettings(): ReactElement | null {
  const available = useAwsCloudAvailable();
  if (!available) return null;
  return <AwsConnectionsContent />;
}

function AwsConnectionsContent(): ReactElement | null {
  const { view, actions } = useAwsConnections();
  if (view === null) return null;
  return <AwsSettingsSection view={view} actions={actions} />;
}
