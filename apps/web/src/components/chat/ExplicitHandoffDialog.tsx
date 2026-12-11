import { useEnvironmentSettings } from "../../hooks/useSettings";
import { newThreadId } from "~/lib/utils";
import { useAtomValue } from "@effect/atom-react";
import { type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useThreadShell } from "~/state/entities";
import { explicitHandoffDialogAtom } from "~/state/explicitHandoff";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";

export function ExplicitHandoffDialogHost() {
  const threadRef = useAtomValue(explicitHandoffDialogAtom);
  return threadRef ? (
    <ExplicitHandoffDialog
      key={`${threadRef.environmentId}:${threadRef.threadId}`}
      threadRef={threadRef}
    />
  ) : null;
}

function ExplicitHandoffDialog({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const enabled = useEnvironmentSettings(
    threadRef.environmentId,
    (settings) => settings.explicitHandoffEnabled,
  );
  const thread = useThreadShell(threadRef);
  const update = useOrchestrationCommand(threadEnvironment.updateMetadata);
  const fork = useOrchestrationCommand(threadEnvironment.forkFromRun);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [targetThreadId] = useState(newThreadId);
  const handoff = thread?.explicitHandoff;
  const ready = handoff?.status === "ready";
  const close = () => appAtomRegistry.set(explicitHandoffDialogAtom, null);
  const cancel = async () => {
    if (busy) return;
    if (!ready) {
      close();
      return;
    }
    setBusy(true);
    const result = await update({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        handoffAction: { type: "cancel", intentId: handoff.intentId },
      },
    });
    setBusy(false);
    if (result._tag !== "Failure") close();
  };
  const prepare = async () => {
    setBusy(true);
    await update({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        handoffAction: {
          type: "prepare",
          targetThreadId,
          reason: gt`Reduce context and continue the same task.`,
        },
      },
    });
    setBusy(false);
  };
  const commit = async () => {
    if (!ready) return;
    setBusy(true);
    const result = await fork({
      environmentId: threadRef.environmentId,
      input: {
        sourceThreadId: threadRef.threadId,
        targetThreadId: handoff.targetThreadId,
        runId: handoff.sourceRunId,
        handoffIntentId: handoff.intentId,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") return;
    close();
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({
        environmentId: threadRef.environmentId,
        threadId: handoff.targetThreadId,
      }),
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void cancel();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{ready ? gt`Handoff ready` : gt`Prepare handoff`}</DialogTitle>
          <DialogDescription>{gt`Continue this task in a new chat, with a summary and a link to this conversation.`}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {!enabled ? (
            <p>{gt`Continuation handoffs are disabled in this environment’s Settings → Labs. Your chats and prepared handoff are preserved.`}</p>
          ) : null}
          <p className="text-sm">{thread?.title}</p>
          <p className="text-sm text-muted-foreground">
            {handoff?.reason ?? gt`Reduce context and continue the same task.`}
          </p>
          {ready ? (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-sm">
              {handoff.summary}
            </pre>
          ) : (
            <p className="text-sm text-muted-foreground">{gt`The summary preserves recent decisions, references and unfinished work. Your original conversation stays available.`}</p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => void cancel()}>
            {ready ? gt`Stay in this chat` : gt`Cancel`}
          </Button>
          <Button
            disabled={busy || !enabled || !thread || handoff?.status === "committed"}
            onClick={() => void (ready ? commit() : prepare())}
          >
            {ready ? gt`Continue in a new chat` : gt`Prepare handoff`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
