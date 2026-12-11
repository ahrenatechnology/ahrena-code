import type { EnvironmentId } from "@t3tools/contracts";
import type { ReactNode } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Section } from "./WorkflowGraphView";
import { graphStateOf, type WorkflowRef } from "./workflowGraph.logic";

/** Mounts only while the Graph view is up, so the code view asks for nothing. */
export function WorkflowGraphSectionQuery({
  environmentId,
  workflow,
  version,
}: WorkflowRef & { readonly environmentId: EnvironmentId }): ReactNode {
  const query = useEnvironmentQuery(
    serverEnvironment.workflowGraph({ environmentId, input: { workflow, version } }),
  );
  return <Section section={{ workflow, version, state: graphStateOf(query) }} />;
}
