import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { visibleLinkedThreads } from "@t3tools/client-runtime/state/threads";
import type {
  EnvironmentId,
  IssueDetail,
  IssueLinkedThreadsResult,
  IssueRef,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { openCommandPalette } from "~/commandPaletteBus";
import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useAnyEnvironmentHiding, useEnvironmentThreadRefs } from "~/state/entities";
import { issueEnvironment } from "~/state/issues";
import { environmentPresentations } from "~/state/presentation";
import { useEnvironmentQuery } from "~/state/query";
import { environmentThreadShells } from "~/state/threads";
import { buildThreadRouteParams, isThreadRoutePathname } from "~/threadRoutes";

import { IssueDevelopment, type IssueDevelopmentThreads } from "./IssueDevelopment";
import { issueStartAction } from "./issueDevelopment.logic";
import { openStartDevelopmentDialog } from "./startDevelopmentDialogStore";

export interface IssueDevelopmentContainerProps {
  readonly environmentId: EnvironmentId;
  readonly reference: IssueRef;
  readonly detail: Pick<IssueDetail, "tracker" | "host" | "scope" | "key" | "url" | "state">;
  readonly surface: "preview" | "panel";
  readonly openKey?: string;
  readonly onSelectPullRequest?: (pullRequest: {
    readonly host: string;
    readonly repository: string;
    readonly number: number;
  }) => void;
}

/** Callers key this by environment and issue: it holds that issue's last read threads. */
export function IssueDevelopmentContainer({
  environmentId,
  reference,
  detail,
  surface,
  openKey,
  onSelectPullRequest,
}: IssueDevelopmentContainerProps): ReactNode {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const issue = {
    tracker: detail.tracker,
    host: detail.host,
    scope: detail.scope,
    key: detail.key,
  };
  const capabilities = useAtomValue(
    environmentPresentations.serverConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.capabilities,
  );
  const listsThreads = capabilities?.issueLinkedThreads === true;
  const permitted = useAtomValue(issueEnvironment.startDevelopment.permissionAtom(environmentId));
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const hidingAnywhere = useAnyEnvironmentHiding();
  const loadedThreadRefs = useEnvironmentThreadRefs(environmentId);
  const relationsAtom = issueEnvironment.linkedThreads({ environmentId, input: issue });
  const relations = useEnvironmentQuery(listsThreads ? relationsAtom : null);
  const [lastRelations, setLastRelations] = useState<IssueLinkedThreadsResult | null>(
    relations.data,
  );
  if (relations.data !== null && relations.data !== lastRelations) {
    setLastRelations(relations.data);
  }
  const known = relations.data ?? lastRelations;
  const visible = visibleLinkedThreads(
    known?.threads ?? [],
    environmentId,
    loadedThreadRefs,
    hiddenKeys,
    hidingAnywhere,
  );
  const threads: IssueDevelopmentThreads =
    !listsThreads || known !== null
      ? { status: "ready", threads: visible }
      : { status: relations.error === null ? "loading" : "failed" };

  const openThread = (threadId: ThreadId) => {
    const ref = scopeThreadRef(environmentId, threadId);
    // Navigating to the current route changes nothing on screen, so the click looks broken.
    if (isThreadRoutePathname(router.state.location.pathname, ref)) {
      toastManager.add({ type: "info", title: gt`This thread is already open beside the panel.` });
      return;
    }
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  };

  return (
    <IssueDevelopment
      surface={surface}
      repository={detail.scope}
      startAction={issueStartAction({
        state: detail.state.category,
        tracker: detail.tracker,
        supported: capabilities?.issueStartDevelopment === true,
        permitted,
      })}
      threads={threads}
      {...(openKey === undefined ? {} : { openKey })}
      onStart={() =>
        openStartDevelopmentDialog({
          environmentId,
          reference,
          input: { projectId: reference.projectId, ...issue },
        })
      }
      onOpenThread={openThread}
      onShowAllThreads={() =>
        openCommandPalette({
          query: detail.url,
          linkedThreads: { environmentId, threads: visible },
        })
      }
      onRetry={() => appAtomRegistry.refresh(relationsAtom)}
      {...(onSelectPullRequest ? { onSelectPullRequest } : {})}
    />
  );
}
