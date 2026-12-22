import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { type ReactElement, useId } from "react";

import type { ProviderInstanceEntry } from "~/providerInstances";

import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import type { ModelEsque } from "../chat/providerIconUtils";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

export type StartDevelopmentFailure =
  | { readonly kind: "provider-disabled" }
  | { readonly kind: "not-created"; readonly correlationId: string }
  | { readonly kind: "not-started"; readonly correlationId: string }
  | { readonly kind: "issue-too-long" }
  | { readonly kind: "issue-closed" }
  | {
      readonly kind: "tracker";
      readonly cause: "rate-limited" | "unavailable" | "unauthenticated" | "other";
    };

export type StartDevelopmentModelChoice =
  | {
      readonly selection: { readonly instanceId: ProviderInstanceId; readonly model: string };
      readonly isProjectDefault: boolean;
    }
  | { readonly selection: null; readonly reason: "no-default" | "default-unavailable" };

export type StartDevelopmentView =
  | { readonly kind: "unmapped"; readonly repository: string }
  | { readonly kind: "no-provider"; readonly projectTitle: string }
  | {
      readonly kind: "pick";
      readonly projectTitle: string;
      readonly environmentId: EnvironmentId;
      readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
      readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
      readonly choice: StartDevelopmentModelChoice;
    };

export interface StartDevelopmentDialogProps {
  readonly open: boolean;
  readonly view: StartDevelopmentView;
  readonly pending: boolean;
  /** The caller clears it on a new pick. */
  readonly failure: StartDevelopmentFailure | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPickModel: (instanceId: ProviderInstanceId, model: string) => void;
  readonly onStart: () => void;
  readonly onAddProject: () => void;
  readonly onSetUpProviders: () => void;
}

export function StartDevelopmentDialog(props: StartDevelopmentDialogProps): ReactElement {
  const gt = useGT();
  const { view, pending, failure } = props;
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => (pending ? undefined : props.onOpenChange(open))}
    >
      <DialogPopup className="max-w-110">
        <DialogHeader>
          <DialogTitle>
            {view.kind === "unmapped" ? (
              <T>Repository without a project</T>
            ) : (
              <T>Start development</T>
            )}
          </DialogTitle>
          <DialogDescription>
            {view.kind === "unmapped"
              ? gt`No project is mapped to the repository ${{ repository: view.repository }}.`
              : gt`Creates a thread in the project ${{ project: view.projectTitle }} and sends the issue to Athena.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {view.kind === "unmapped" ? (
            <div className="flex flex-col gap-1 text-sm">
              <p className="font-medium">
                <T>How to add it</T>
              </p>
              <p className="text-muted-foreground">
                {gt`Add a local copy of ${{ repository: view.repository }} as a project and start again.`}
              </p>
            </div>
          ) : view.kind === "no-provider" ? (
            <Alert>
              <AlertTitle>
                <T>No provider available</T>
              </AlertTitle>
              <AlertDescription>
                <T>Turn on a provider on this environment to start development.</T>
              </AlertDescription>
            </Alert>
          ) : (
            <div className="flex flex-col gap-3">
              <ModelField view={view} pending={pending} onPickModel={props.onPickModel} />
              {failure === null ? null : <FailureAlert failure={failure} />}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <FooterActions {...props} />
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ModelField({
  view,
  pending,
  onPickModel,
}: {
  view: Extract<StartDevelopmentView, { kind: "pick" }>;
  pending: boolean;
  onPickModel: StartDevelopmentDialogProps["onPickModel"];
}) {
  const gt = useGT();
  const labelId = useId();
  const { choice, instanceEntries } = view;
  const instanceId = choice.selection?.instanceId ?? instanceEntries[0]?.instanceId;
  if (instanceId === undefined) return null;
  const account =
    instanceEntries.find((entry) => entry.instanceId === instanceId)?.displayName ?? instanceId;
  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col items-start gap-1.5">
      <span id={labelId} className="font-medium text-sm">
        <T>Model and account</T>
      </span>
      <ProviderModelPicker
        environmentId={view.environmentId}
        disabled={pending}
        activeInstanceId={instanceId}
        model={choice.selection?.model ?? ""}
        lockedProvider={null}
        instanceEntries={instanceEntries}
        modelOptionsByInstance={view.modelOptionsByInstance}
        isComposerOwned={false}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        {...(choice.selection === null ? { triggerLabel: gt`Choose model` } : {})}
        onInstanceModelChange={onPickModel}
      />
      <p className="text-muted-foreground text-xs">
        {choice.selection === null
          ? choice.reason === "no-default"
            ? gt`This project has no default model. Choose a model to continue.`
            : gt`The default model's provider is not available on this environment. Choose another.`
          : choice.isProjectDefault
            ? gt`Account: ${{ account }} · project default`
            : gt`Account: ${{ account }} · this thread only; the project default does not change`}
      </p>
    </div>
  );
}

const TRACKER_FAILURES = {
  "rate-limited": msg("The issue tracker is limiting requests. Try again later."),
  unavailable: msg("The issue tracker is not available on this environment."),
  unauthenticated: msg(
    "The issue tracker has no working credentials. Check the account in Settings.",
  ),
  other: msg("The issue tracker request failed."),
} as const;

function FailureAlert({ failure }: { failure: StartDevelopmentFailure }) {
  const gt = useGT();
  const m = useMessages();
  const copy = (): { title: string; description: string } => {
    const couldNotStart = gt`Could not start`;
    switch (failure.kind) {
      case "provider-disabled":
        return {
          title: couldNotStart,
          description: gt`The selected model's provider is disabled. Choose another model or account.`,
        };
      case "not-created":
        return {
          title: couldNotStart,
          description: gt`The thread was not created. Code: ${{ id: failure.correlationId }}`,
        };
      case "not-started":
        return {
          title: couldNotStart,
          description: gt`The development did not start and nothing was left behind. Code: ${{ id: failure.correlationId }}`,
        };
      case "issue-too-long":
        return {
          title: gt`Issue too long`,
          description: gt`The issue does not fit in the first message. Shorten the issue and try again.`,
        };
      case "issue-closed":
        return {
          title: gt`Issue closed`,
          description: gt`Development cannot start on a closed issue.`,
        };
      case "tracker":
        return { title: couldNotStart, description: m(TRACKER_FAILURES[failure.cause]) };
    }
  };
  const { title, description } = copy();
  return (
    <Alert variant="error">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  );
}

function FooterActions({
  view,
  pending,
  failure,
  onOpenChange,
  onStart,
  onAddProject,
  onSetUpProviders,
}: StartDevelopmentDialogProps) {
  const gt = useGT();
  if (failure?.kind === "issue-too-long" || failure?.kind === "issue-closed") {
    return (
      <Button variant="outline" onClick={() => onOpenChange(false)}>
        {gt({ context: "button, closes the dialog" })`Close`}
      </Button>
    );
  }
  const retryable =
    failure?.kind === "not-created" ||
    failure?.kind === "not-started" ||
    failure?.kind === "tracker";
  return (
    <>
      <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
        <T>Cancel</T>
      </Button>
      {view.kind === "unmapped" ? (
        <DialogAction onClick={onAddProject}>
          <T>Add project</T>
        </DialogAction>
      ) : view.kind === "no-provider" ? (
        <DialogAction onClick={onSetUpProviders}>
          <T>Set up providers</T>
        </DialogAction>
      ) : (
        <DialogAction
          disabled={
            pending || view.choice.selection === null || failure?.kind === "provider-disabled"
          }
          onClick={onStart}
        >
          {pending
            ? gt`Starting...`
            : retryable
              ? gt({ context: "button, repeats what failed" })`Try again`
              : gt`Start`}
        </DialogAction>
      )}
    </>
  );
}
