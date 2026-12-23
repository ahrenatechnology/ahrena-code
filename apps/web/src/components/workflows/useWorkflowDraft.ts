import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  WorkflowDefinitionDraftInput,
  WorkflowDefinitionProblem,
} from "@t3tools/contracts";
import { getMessages } from "gt-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { WorkflowDraftPanel } from "./WorkflowDraftPanel";
import {
  draftPanelState,
  dropDraftProblems,
  EMPTY_WORKFLOW_DRAFT,
  readDraftReply,
  restoreDraft,
  savedDraft,
  sendDraft,
  settleDraft,
} from "./workflowDraftPanel.logic";

interface WorkflowDraftController {
  readonly panel: ComponentProps<typeof WorkflowDraftPanel>;
  readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
  readonly drafting: boolean;
  readonly saved: (text: string) => void;
  readonly dropProblems: () => void;
}

export function useWorkflowDraft({
  environmentId,
  name,
  buffer,
  unsaved,
  saving,
  offline,
  deleting,
  onSend,
  onDrafted,
  onRestore,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly buffer: string;
  readonly unsaved: boolean;
  readonly saving: boolean;
  readonly offline: boolean;
  readonly deleting: boolean;
  readonly onSend: (text: string) => void;
  readonly onDrafted: (text: string) => void;
  readonly onRestore: (text: string) => void;
}): WorkflowDraftController {
  const canDraft = useAtomValue(
    serverEnvironment.draftWorkflowDefinition.permissionAtom(environmentId),
  );
  // The panel says what failed. The default reporters would write the whole cause, with whatever
  // the server or the transport put in it, to the console.
  const requestDraft = useAtomCommand(serverEnvironment.draftWorkflowDefinition, {
    label: "workflow definition draft",
    reportFailure: false,
    reportDefect: false,
  });
  const [draft, setDraft] = useState(EMPTY_WORKFLOW_DRAFT);
  // A draft's reply lands renders after it was asked for, and is judged against the text then.
  const bufferRef = useRef(buffer);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pending draft reply has to know what the editor holds by the time it arrives
  useEffect(() => {
    bufferRef.current = buffer;
  }, [buffer]);

  const send = async () => {
    const input: WorkflowDefinitionDraftInput = { name, source: buffer, request: draft.request };
    onSend(input.source);
    setDraft(sendDraft);
    const reply = await requestDraft({ environmentId, input });
    const messages = reply._tag === "Failure" ? await getMessages() : undefined;
    const outcome = readDraftReply(
      reply,
      { sent: input.source, buffer: bufferRef.current },
      messages,
    );
    if (outcome.kind === "drafted") onDrafted(outcome.applied);
    setDraft((now) => settleDraft(now, outcome));
  };
  const restore = () => {
    if (draft.run.kind !== "drafted") return;
    onRestore(draft.run.sent);
    setDraft(restoreDraft);
  };
  const panel: ComponentProps<typeof WorkflowDraftPanel> = {
    state: draftPanelState(draft, { buffer, unsaved, saving }),
    request: draft.request,
    onRequestChange: (request) => setDraft((now) => ({ ...now, request })),
    onSend: () => void send(),
    onRestore: restore,
    allowed: canDraft || offline,
    offline,
    deleting,
  };

  return {
    panel,
    problems: draft.problems,
    drafting: draft.run.kind === "working",
    saved: (text: string) => setDraft((now) => savedDraft(now, text)),
    dropProblems: () => setDraft(dropDraftProblems),
  };
}
