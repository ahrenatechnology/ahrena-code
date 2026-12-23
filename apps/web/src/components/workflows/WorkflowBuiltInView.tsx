import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PlayIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { startFormOf } from "./workflowBuiltIn.logic";
import { WorkflowGraphSectionQuery } from "./WorkflowGraphSectionQuery";
import { WorkflowGraphView } from "./WorkflowGraphView";
import { WorkflowsEmpty } from "./WorkflowsEmpty";
import { WorkflowStartDialog } from "./WorkflowStartDialog";

/** One built-in workflow, read-only: its graph, and the way to start it where there is one. */
export function WorkflowBuiltInView({
  environmentId,
  name,
  away,
  actions,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  /** The environment's name while it is not connected. */
  readonly away: string | null;
  /** Where in the page's header the action goes. */
  readonly actions: HTMLElement | null;
  readonly onStarted: (runId: string) => void;
}): ReactNode {
  const gt = useGT();
  const query = useEnvironmentQuery(
    serverEnvironment.workflowDefinition({ environmentId, input: {} }),
  );
  const canStart = useAtomValue(serverEnvironment.startWorkflow.permissionAtom(environmentId));
  const [asking, setAsking] = useState(false);
  const builtIn = query.data?.builtIn?.find((candidate) => candidate.name === name);
  if (builtIn === undefined) {
    if (away !== null) {
      return (
        <WorkflowsEmpty
          title={gt`${{ name: away }} is not connected`}
          description={gt`Its workflows show again when it reconnects. Pick another environment to see its runs.`}
        />
      );
    }
    if (query.data) {
      return (
        <WorkflowsEmpty
          title={gt`No such built-in workflow`}
          description={gt`This server does not ship a workflow with this name.`}
        />
      );
    }
    if (query.error) {
      return (
        <WorkflowsEmpty title={gt`Could not read the workflow files`} description={query.error} />
      );
    }
    return (
      <p className="p-6 text-sm text-muted-foreground" role="status">
        <T>Loading the workflow files…</T>
      </p>
    );
  }
  const form = startFormOf(builtIn.name);
  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-auto">
      {actions === null || form === null || !canStart
        ? null
        : createPortal(
            <Button size="sm" disabled={away !== null} onClick={() => setAsking(true)}>
              <PlayIcon />
              <T context="verb, start a workflow run">Start</T>
            </Button>,
            actions,
          )}
      {form === null ? (
        <p className="mx-auto w-full max-w-3xl px-4 pt-4 text-xs text-muted-foreground">
          <T>Start this one from an agent or the command line: it needs a list of layers.</T>
        </p>
      ) : null}
      <WorkflowGraphView empty={false}>
        <WorkflowGraphSectionQuery
          environmentId={environmentId}
          workflow={builtIn.name}
          version={builtIn.version}
        />
      </WorkflowGraphView>
      {asking && form !== null ? (
        <WorkflowStartDialog
          environmentId={environmentId}
          form={form}
          onClose={() => setAsking(false)}
          onStarted={onStarted}
        />
      ) : null}
    </div>
  );
}
