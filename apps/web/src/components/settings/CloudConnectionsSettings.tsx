import type { ReactElement } from "react";

import { useAwsCloudAvailable } from "../../hooks/useAwsCloudAvailable";
import { loginFailuresOf } from "./awsSession.logic";
import type { MachineAwsEnvironmentsSource } from "./machineAwsEnvironments";
import { MachineAwsSessions } from "./MachineAwsSessions";
import { SsmSettingsSection } from "./SsmSettingsSection";
import { useAwsConnections } from "./useAwsConnections";
import { useMachineAwsEnvironments } from "./useMachineAwsEnvironments";
import { useMachineAwsSessions } from "./useMachineAwsSessions";
import { useSsmConnections } from "./useSsmConnections";

/** The AWS and SSM sections of the Connections screen, driven by the desktop bridge. */
export function CloudConnectionsSettings({
  machineAws,
}: {
  /**
   * Stands in for the connected environments' AWS sessions; without it they come over the machine
   * AWS RPC. The Mac's always come from the desktop.
   */
  readonly machineAws?: MachineAwsEnvironmentsSource;
}): ReactElement | null {
  const available = useAwsCloudAvailable();
  if (!available) return null;
  return machineAws === undefined ? (
    <ConnectedCloudConnections />
  ) : (
    <CloudConnectionsContent machineAws={machineAws} />
  );
}

/** Mounted only where AWS is usable, so no environment is asked for its sessions otherwise. */
function ConnectedCloudConnections(): ReactElement {
  const machineAws = useMachineAwsEnvironments();
  return <CloudConnectionsContent machineAws={machineAws} />;
}

/** One AWS subscription serves both sections: the SSM tunnels follow the sessions. */
function CloudConnectionsContent({
  machineAws,
}: {
  readonly machineAws: MachineAwsEnvironmentsSource;
}): ReactElement | null {
  const aws = useAwsConnections();
  const ssm = useSsmConnections(aws);
  const sessions = useMachineAwsSessions({
    aws,
    machines: machineAws,
    loginFailures: loginFailuresOf(ssm.state),
  });
  if (aws.view === null) return null;
  return (
    <>
      <MachineAwsSessions view={sessions.view} actions={sessions.actions} />
      {ssm.view === null ? null : <SsmSettingsSection view={ssm.view} actions={ssm.actions} />}
    </>
  );
}
