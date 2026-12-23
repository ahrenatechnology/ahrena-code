import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { getMessages } from "gt-react";
import { useRef, type ReactNode } from "react";

import { randomUUID } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  type BuiltInStartForm,
  type StartKey,
  type StartPayload,
  startKeyFor,
} from "./workflowBuiltIn.logic";
import { WorkflowStartForm } from "./WorkflowStartForm";

/** Asks what a built-in workflow needs and starts a run of it. */
export function WorkflowStartDialog({
  environmentId,
  form,
  onClose,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly form: BuiltInStartForm;
  readonly onClose: () => void;
  readonly onStarted: (runId: string) => void;
}): ReactNode {
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && !project.isScratch,
  );
  const canStart = useAtomValue(serverEnvironment.startWorkflow.permissionAtom(environmentId));
  const start = useAtomCommand(serverEnvironment.startWorkflow, { label: "workflow start" });
  const sent = useRef<StartKey | null>(null);

  const onStart = async (payload: StartPayload): Promise<string | null> => {
    sent.current = startKeyFor(sent.current, form, payload, randomUUID);
    const result = await start({
      environmentId,
      input: { workflow: form, payload, idempotencyKey: sent.current.key },
    });
    if (result._tag === "Success") {
      onStarted(result.value.runId);
      return null;
    }
    return isAtomCommandInterrupted(result)
      ? null
      : atomCommandFailureMessage(result, await getMessages());
  };

  return (
    <WorkflowStartForm
      form={form}
      projects={projects}
      canStart={canStart}
      onClose={onClose}
      onStart={onStart}
    />
  );
}
