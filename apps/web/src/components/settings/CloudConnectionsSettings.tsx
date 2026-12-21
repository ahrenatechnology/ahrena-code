import type { ReactElement } from "react";

import { useAwsCloudAvailable } from "../../hooks/useAwsCloudAvailable";
import { AwsSettingsSection } from "./AwsSettingsSection";
import { SsmSettingsSection } from "./SsmSettingsSection";
import { useAwsConnections } from "./useAwsConnections";
import { useSsmConnections } from "./useSsmConnections";

/** The AWS and SSM sections of the Connections screen, driven by the desktop bridge. */
export function CloudConnectionsSettings(): ReactElement | null {
  const available = useAwsCloudAvailable();
  if (!available) return null;
  return <CloudConnectionsContent />;
}

/** One AWS subscription serves both sections: the SSM tunnels follow the sessions. */
function CloudConnectionsContent(): ReactElement | null {
  const aws = useAwsConnections();
  const ssm = useSsmConnections(aws);
  if (aws.view === null) return null;
  return (
    <>
      <AwsSettingsSection view={aws.view} actions={aws.actions} />
      {ssm.view === null ? null : <SsmSettingsSection view={ssm.view} actions={ssm.actions} />}
    </>
  );
}
