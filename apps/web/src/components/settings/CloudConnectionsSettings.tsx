import type { ReactElement } from "react";

import { useAwsCloudAvailable } from "../../hooks/useAwsCloudAvailable";
import {
  NO_MACHINE_AWS_ENVIRONMENTS,
  type MachineAwsEnvironmentsSource,
} from "./machineAwsEnvironments";
import { MachineAwsSessions } from "./MachineAwsSessions";
import { SsmSettingsSection } from "./SsmSettingsSection";
import { useAwsConnections } from "./useAwsConnections";
import { useMachineAwsSessions } from "./useMachineAwsSessions";
import { useSsmConnections } from "./useSsmConnections";

/** The AWS and SSM sections of the Connections screen, driven by the desktop bridge. */
export function CloudConnectionsSettings({
  machineAws = NO_MACHINE_AWS_ENVIRONMENTS,
}: {
  /** Where each connected environment's AWS sessions come from; the Mac's come from the desktop. */
  readonly machineAws?: MachineAwsEnvironmentsSource;
}): ReactElement | null {
  const available = useAwsCloudAvailable();
  if (!available) return null;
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
  const sessions = useMachineAwsSessions({ aws, machines: machineAws });
  if (aws.view === null) return null;
  return (
    <>
      <MachineAwsSessions view={sessions.view} actions={sessions.actions} />
      {ssm.view === null ? null : <SsmSettingsSection view={ssm.view} actions={ssm.actions} />}
    </>
  );
}
