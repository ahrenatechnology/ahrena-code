import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ModelSelection } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import { msg, useMessages } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { openCommandPalette } from "~/commandPaletteBus";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useProjects, waitForThreadShell } from "~/state/entities";
import { issueEnvironment } from "~/state/issues";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";

import { toastManager } from "../ui/toast";
import {
  canAnyProviderRun,
  findIssueProject,
  startDevelopmentFailureFields,
  startDevelopmentModel,
  startDevelopmentRejection,
  type StartDevelopmentRejection,
} from "./issueDevelopment.logic";
import { StartDevelopmentDialog, type StartDevelopmentView } from "./StartDevelopmentDialog";
import {
  closeStartDevelopmentDialog,
  startDevelopmentTargetAtom,
  type StartDevelopmentTarget,
} from "./startDevelopmentDialogStore";

export function StartDevelopmentDialogContainer(): ReactNode {
  const target = useAtomValue(startDevelopmentTargetAtom);
  if (target === null) return null;
  const { environmentId, input } = target;
  return (
    <StartDevelopment
      key={JSON.stringify([environmentId, input.host, input.scope, input.key])}
      target={target}
    />
  );
}

function StartDevelopment({ target }: { target: StartDevelopmentTarget }) {
  const { environmentId, input, reference } = target;
  const { tracker, host, scope, key } = input;
  const messages = useMessages();
  const navigate = useNavigate();
  const projects = useProjects();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const startDevelopment = useAtomCommand(issueEnvironment.startDevelopment, {
    reportFailure: false,
  });
  const [picked, setPicked] = useState<ModelSelection | null>(null);
  const [rejection, setRejection] = useState<StartDevelopmentRejection | null>(null);
  const [modelRequired, setModelRequired] = useState(false);
  const [pending, setPending] = useState(false);
  const starting = useRef(false);

  const project = findIssueProject(projects, { environmentId, tracker, host, scope });
  const entries = providerInstanceEntriesFor(providers, settings, project?.id ?? null);
  const configured =
    project === undefined || modelRequired
      ? null
      : resolveProjectSettings(settings, project.id, project).settings.defaultModelSelection;
  const choice = startDevelopmentModel({ configured, picked, entries });
  const view: StartDevelopmentView =
    project === undefined || rejection?.kind === "unmapped"
      ? { kind: "unmapped", repository: scope }
      : !canAnyProviderRun(entries)
        ? { kind: "no-provider", projectTitle: project.title }
        : {
            kind: "pick",
            projectTitle: project.title,
            environmentId,
            instanceEntries: entries,
            modelOptionsByInstance: getCustomModelOptionsByInstance(
              settings,
              providers,
              choice.selection?.instanceId,
              choice.selection?.model,
            ),
            choice,
          };

  const close = () => closeStartDevelopmentDialog(target);

  const start = async () => {
    if (starting.current || choice.selection === null) return;
    starting.current = true;
    setPending(true);
    setRejection(null);
    const result = await startDevelopment({
      environmentId,
      input: {
        tracker,
        host,
        scope,
        key,
        modelSelection: choice.selection,
        creationSource: "web",
      },
    });
    if (result._tag === "Success") {
      const { threadId, started } = result.value;
      const threadRef = scopeThreadRef(environmentId, threadId);
      // The reply arrives before the shell stream, and the route sends an unlisted thread home.
      const listed = await waitForThreadShell(threadRef);
      close();
      if (!listed) {
        toastManager.add({
          type: "info",
          title: messages(msg("The thread started, but it has not reached this client yet.")),
        });
        return;
      }
      if (!started) {
        toastManager.add({
          type: "info",
          title: messages(msg("This issue already had an active thread.")),
        });
      }
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
      return;
    }
    starting.current = false;
    setPending(false);
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    console.warn(
      "Could not start development",
      startDevelopmentFailureFields(environmentId, input, error),
    );
    const next = startDevelopmentRejection(error);
    setRejection(next);
    if (next.kind === "model-required") {
      setModelRequired(true);
      setPicked(null);
    }
    if (next.kind === "failed" && next.failure.kind === "issue-closed") {
      appAtomRegistry.refresh(issueEnvironment.detail({ environmentId, input: reference }));
    }
  };

  return (
    <StartDevelopmentDialog
      open
      view={view}
      pending={pending}
      failure={rejection?.kind === "failed" ? rejection.failure : null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onPickModel={(instanceId, model) => {
        setPicked(createModelSelection(instanceId, model));
        setRejection(null);
      }}
      onStart={() => void start()}
      onAddProject={() => {
        close();
        openCommandPalette({ open: "add-project" });
      }}
      onSetUpProviders={() => {
        close();
        void navigate({ to: "/settings/providers" });
      }}
    />
  );
}
