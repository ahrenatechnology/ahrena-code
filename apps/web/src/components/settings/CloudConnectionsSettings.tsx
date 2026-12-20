import type { ReactElement } from "react";

import { useAwsCloudAvailable } from "../../hooks/useAwsCloudAvailable";
import { AwsSettingsSection } from "./AwsSettingsSection";
import { SsmSettingsSection } from "./SsmSettingsSection";
import { withOpenTunnels } from "./SsmConnections.logic";
import { useAwsConnections } from "./useAwsConnections";
import { useSsmConnections } from "./useSsmConnections";

/** The AWS and SSM sections of the Connections screen, driven by the desktop bridge. */
export function CloudConnectionsSettings(): ReactElement | null {
  const available = useAwsCloudAvailable();
  if (!available) return null;
  return <CloudConnectionsContent />;
}

/**
 * One AWS subscription serves both sections: the SSM tunnels follow the sessions, and a session
 * cannot sign out or leave while its tunnels are open without closing them first.
 */
function CloudConnectionsContent(): ReactElement | null {
  const aws = useAwsConnections();
  const ssm = useSsmConnections(aws);
  if (aws.view === null) return null;
  const awsView = withOpenTunnels(aws.view, ssm.state);
  const awsActions = {
    ...aws.actions,
    onSignOut: (sessionName: string) => {
      void ssm.stopTunnelsOf(sessionName).then((stopped) => {
        if (stopped) aws.actions.onSignOut(sessionName);
      });
    },
    onRemoveSession: (sessionName: string) => {
      void ssm.stopTunnelsOf(sessionName).then((stopped) => {
        if (stopped) aws.actions.onRemoveSession(sessionName);
      });
    },
  };
  return (
    <>
      <AwsSettingsSection view={awsView} actions={awsActions} />
      {ssm.view === null ? null : <SsmSettingsSection view={ssm.view} actions={ssm.actions} />}
    </>
  );
}
