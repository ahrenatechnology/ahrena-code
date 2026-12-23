import { T, useGT, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { type BuiltInStartForm, type StartPayload, startPayloadOf } from "./workflowBuiltIn.logic";

/** The fields a built-in workflow needs. `onStart` answers with why it was refused, or null. */
export function WorkflowStartForm({
  form,
  projects,
  canStart,
  onClose,
  onStart,
}: {
  readonly form: BuiltInStartForm;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly canStart: boolean;
  readonly onClose: () => void;
  readonly onStart: (payload: StartPayload) => Promise<string | null>;
}): ReactNode {
  const gt = useGT();
  const [picked, setPicked] = useState<string | null>(null);
  const [request, setRequest] = useState("");
  const [pullRequest, setPullRequest] = useState("");
  const [base, setBase] = useState("");
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // With one project there is nothing to choose.
  const project = picked ?? (projects.length === 1 ? (projects[0]?.id ?? "") : "");
  const payload = startPayloadOf(form, { project, request, pullRequest, base });

  const submit = async () => {
    if (payload === null || starting || !canStart) return;
    setStarting(true);
    setFailure(null);
    setFailure(await onStart(payload));
    setStarting(false);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !starting) onClose();
      }}
    >
      <DialogPopup>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>
                Start <Var>{form}</Var>
              </T>
            </DialogTitle>
            <DialogDescription>
              {form === "deliver-issue" ? (
                <T>
                  A plan with more than one layer waits for your approval. It merges what review
                  approves and checks pass.
                </T>
              ) : (
                <T>It reviews the pull request, fixes what it finds and publishes the verdict.</T>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label id="workflow-start-project">
                  <T>Project</T>
                </Label>
                <Select value={project === "" ? null : project} onValueChange={setPicked}>
                  <SelectTrigger aria-labelledby="workflow-start-project">
                    <SelectValue>
                      {projects.find((candidate) => candidate.id === project)?.title ??
                        gt`Pick a project`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {projects.map((candidate) => (
                      <SelectItem key={candidate.id} value={candidate.id}>
                        {candidate.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              {form === "deliver-issue" ? (
                <>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="workflow-start-request">
                      <T>Issue URL or request</T>
                    </Label>
                    <Textarea
                      id="workflow-start-request"
                      autoFocus
                      value={request}
                      onChange={(event) => setRequest(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="workflow-start-base">
                      <T>Base branch (optional)</T>
                    </Label>
                    <Input
                      id="workflow-start-base"
                      placeholder="main"
                      value={base}
                      onChange={(event) => setBase(event.target.value)}
                    />
                  </div>
                </>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="workflow-start-pull-request">
                    <T>Pull request URL</T>
                  </Label>
                  <Input
                    id="workflow-start-pull-request"
                    autoFocus
                    type="url"
                    value={pullRequest}
                    onChange={(event) => setPullRequest(event.target.value)}
                  />
                </div>
              )}
              {failure === null ? null : (
                <p role="alert" className="text-xs whitespace-pre-wrap text-destructive-foreground">
                  {failure}
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={starting} onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={payload === null || starting || !canStart}>
              <T context="verb, start a workflow run">Start</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
