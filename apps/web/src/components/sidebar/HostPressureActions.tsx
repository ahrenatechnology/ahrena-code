import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type HostPressure,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

export function HostPressureActions(props: {
  readonly environmentId: EnvironmentId;
  readonly pressure: HostPressure;
}) {
  const gt = useGT();
  const { scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const openThread = useNewThreadHandler();
  const permitted = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const [opening, setOpening] = useState(false);
  const canDiagnose = permitted && scratchWorkspaceRootFor(props.environmentId) !== null;
  const openDiagnosis = async () => {
    if (opening || !canDiagnose) return;
    setOpening(true);
    const project = await openScratchProject(props.environmentId);
    if (project !== null) {
      const prompt = [
        "Diagnose resource pressure on this environment with lightweight, read-only checks. Recheck current conditions before drawing conclusions from the snapshot below.",
        "Identify the constrained resource and the evidence. Memory usage does not establish the cause of CPU or disk I/O pressure. Distinguish disk capacity from I/O wait; load per CPU is not utilization. Missing or stale samples are unknown, not zero.",
        "Suggest the smallest useful actions. Ask before stopping any workload, deleting files, changing configuration, or installing tools. Do not run stress tests or broad filesystem scans on an overloaded machine.",
        "Alert snapshot (metric timestamps are server epoch milliseconds; wait metrics are percent stalled time, cpu-load is load/CPU, memory-level is the OS level, disk-free is bytes):",
        JSON.stringify(
          {
            memory: props.pressure.memory,
            cpu: props.pressure.cpu,
            io: props.pressure.io,
            disk: props.pressure.disk,
            telemetry: props.pressure.telemetry ?? null,
          },
          null,
          2,
        ),
      ].join("\n\n");
      await openThread(scopeProjectRef(project.environmentId, project.id), {
        prompt,
        envMode: "local",
        startFromOrigin: false,
      }).catch(() => {
        toastManager.add({ type: "error", title: gt`Could not open diagnostic chat` });
      });
    }
    setOpening(false);
  };
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {canDiagnose ? (
        <Button size="sm" disabled={opening} onClick={() => void openDiagnosis()}>
          {opening ? <T>Opening...</T> : <T>Open diagnostic chat</T>}
        </Button>
      ) : null}
      {props.pressure.disk === "severe" ? (
        <Button
          size="sm"
          variant="outline"
          render={<Link to="/settings/maintenance" search={{ machine: props.environmentId }} />}
        >
          <T>Review storage cleanup</T>
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          render={<Link to="/settings/diagnostics" search={{ machine: props.environmentId }} />}
        >
          <T>View processes</T>
        </Button>
      )}
    </div>
  );
}
