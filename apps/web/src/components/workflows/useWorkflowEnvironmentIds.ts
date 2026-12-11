import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  environmentPresentations,
  environmentSummaries,
  environmentUnreachableAtom,
} from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { serverEnvironment } from "../../state/server";
import { expectsPrimaryEnvironment } from "../../state/shell";
import { countWaitingWorkflowQuestions, workflowsQueueSearch } from "./workflowInbox.logic";
import { environmentStarting } from "./workflowsStartup.logic";

const workflowEnvironmentIdsAtom = Atom.make((get) => {
  const connectedIds = get(environmentSummaries.connectedEnvironmentIdsAtom);
  const configs = get(environmentPresentations.serverConfigsAtom);
  return connectedIds.filter((id) => configs.get(id)?.settings.workflowsEnabled === true);
});

// The page's own subscriptions, read together: one list, so a row changing re-renders nothing.
const waitingByEnvironmentAtom = Atom.make((get) => {
  const ids = get(workflowEnvironmentIdsAtom);
  if (ids.length === 0) return [];
  return get(serverEnvironment.workflowsLiveAcross(JSON.stringify(ids))).map(
    ({ environmentId, result }) => ({
      environmentId,
      questions: countWaitingWorkflowQuestions([Option.getOrNull(AsyncResult.value(result))]),
    }),
  );
});

const waitingWorkflowQuestionsAtom = Atom.make((get) =>
  get(waitingByEnvironmentAtom).reduce((total, { questions }) => total + questions, 0),
);

const environmentStartingAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const presentation = get(environmentPresentations.presentationAtom(environmentId));
    return environmentStarting({
      phase: presentation?.connection.phase ?? null,
      unreachable: get(environmentUnreachableAtom(environmentId)),
      hasServerConfig: presentation?.serverConfig != null,
      // Counted from when this page first reads it, which is as long as an open editor has been up.
      connectedBefore: get(environmentCatalog.sessionGenerationAtom(environmentId)) > 0,
    });
  }),
);

const workflowsStartingAtom = Atom.family((asked: EnvironmentId | null) =>
  Atom.make((get) => {
    if (asked !== null) return get(environmentStartingAtom(asked));
    if (get(workflowEnvironmentIdsAtom).length > 0) return false;
    const catalog = get(environmentCatalog.catalogValueAtom);
    if (!catalog.isReady) return true;
    if (expectsPrimaryEnvironment() && get(primaryEnvironmentIdAtom) === null) return true;
    return Array.from(enabledEnvironmentIds(catalog)).some((id) =>
      get(environmentStartingAtom(id)),
    );
  }),
);

/** The connected environments whose server has workflows turned on in Labs. */
export function useWorkflowEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return useAtomValue(workflowEnvironmentIdsAtom);
}

/** The questions waiting on the person in the connected environments that have workflows on. */
export function useWaitingWorkflowQuestionCount(): number {
  return useAtomValue(waitingWorkflowQuestionsAtom);
}

/**
 * Whether the app is still starting up for `asked`, or with none asked for any environment that
 * could have workflows: until then the page cannot say one is away or has workflows off.
 */
export function useWorkflowsStarting(asked: EnvironmentId | null): boolean {
  return useAtomValue(workflowsStartingAtom(asked));
}

export function readWorkflowEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return appAtomRegistry.get(workflowEnvironmentIdsAtom);
}

/** Where the shortcut, the sidebar entry and the palette open Workflows, from where the person is. */
export function readWorkflowsQueueSearch(location: {
  readonly pathname: string;
  readonly search: unknown;
}): ReturnType<typeof workflowsQueueSearch> {
  return workflowsQueueSearch({
    waiting: appAtomRegistry.get(waitingByEnvironmentAtom),
    primaryEnvironmentId: appAtomRegistry.get(primaryEnvironmentIdAtom),
    location,
  });
}
