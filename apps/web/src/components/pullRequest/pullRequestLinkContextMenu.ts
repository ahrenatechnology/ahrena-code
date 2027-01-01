import {
  AuthOrchestrationOperateScope,
  type ContextMenuItem,
  type ContextMenuSource,
} from "@t3tools/contracts";
import {
  type SourceControlDefinition,
  UNKNOWN_SOURCE_CONTROL_CLIENT,
} from "@t3tools/client-runtime/source-control-clients";
import {
  environmentAllowsPullRequestReview,
  offersPullRequestReview,
} from "@t3tools/client-runtime/state/pull-request-review";

import { type M, mSource, msg } from "gt-react";

import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import type { MessageResolver } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { readEnvironmentScopeDenied } from "~/state/session";

import { toastManager } from "../ui/toast";
import {
  type PullRequestReviewApp,
  pullRequestReviewApp,
  type PullRequestReviewTarget,
  startPullRequestReview,
} from "./pullRequestReview";

export type PullRequestLinkContextMenuAction = "start-review" | "copy-link" | "open-external";

export const openOnHostLabel = (
  host: SourceControlDefinition,
  resolve: MessageResolver = mSource,
): string =>
  host === UNKNOWN_SOURCE_CONTROL_CLIENT
    ? resolve(msg("Open on host"))
    : resolve(msg`Open on ${{ host: host.label }}`);

function pullRequestLinkContextMenuItems(
  openLabel: string,
  canReview: boolean,
  m: M,
): readonly ContextMenuItem<PullRequestLinkContextMenuAction>[] {
  return [
    ...(canReview ? [{ id: "start-review" as const, label: m(msg("Start review")) }] : []),
    { id: "copy-link", label: m(msg("Copy link")), icon: "copy" },
    { id: "open-external", label: openLabel },
  ];
}

interface PullRequestMenuApp extends PullRequestReviewApp {
  readonly localApi: typeof readLocalApi;
  readonly scopeDenied: typeof readEnvironmentScopeDenied;
}

const pullRequestMenuApp: PullRequestMenuApp = {
  ...pullRequestReviewApp,
  localApi: readLocalApi,
  scopeDenied: readEnvironmentScopeDenied,
};

export async function showPullRequestLinkContextMenu(
  {
    url,
    openLabel,
    position,
    source,
    review,
  }: {
    readonly url: string;
    readonly openLabel: string;
    readonly position: { readonly x: number; readonly y: number };
    readonly source: ContextMenuSource;
    readonly review: PullRequestReviewTarget;
  },
  app: PullRequestMenuApp = pullRequestMenuApp,
): Promise<void> {
  const m = await app.messages();
  const api = app.localApi();
  if (!api) return;
  const canReview = offersPullRequestReview(
    review.state,
    environmentAllowsPullRequestReview(
      !app.scopeDenied(review.environmentId, AuthOrchestrationOperateScope),
      app.readServerConfig(review.environmentId)?.settings,
    ),
  );
  let action: PullRequestLinkContextMenuAction | null = null;
  try {
    action = await api.contextMenu.show(
      pullRequestLinkContextMenuItems(openLabel, canReview, m),
      position,
      source,
    );
  } catch {
    return;
  }
  if (action === "start-review") return startPullRequestReview(url, review, app);
  try {
    if (action === "copy-link")
      await writeTextToClipboard(url, {
        target: "link",
        unavailableMessage: msg("Clipboard API is unavailable while copying link."),
        failureMessage: msg("Failed to copy link to the clipboard."),
      });
    else if (action === "open-external") await api.shell.openExternal(url);
  } catch {
    toastManager.add({
      type: "error",
      title:
        action === "copy-link"
          ? m(msg("Could not copy the link"))
          : m(msg("Could not open the link")),
    });
  }
}
