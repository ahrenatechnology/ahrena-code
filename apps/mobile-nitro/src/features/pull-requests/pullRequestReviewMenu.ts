import { offersPullRequestReview } from "@t3tools/client-runtime/state/pull-request-review";
import type { PullRequestState } from "@t3tools/contracts";
import { msg } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";
import type { MenuEntry } from "../../ui/ContextMenu.tsx";

const ACTION = "start-review";

/** The list row menu's review item. */
export function pullRequestReviewMenuEntries(
  state: PullRequestState,
  environmentAllows: boolean,
  resolve: MessageResolver,
): MenuEntry[] {
  return offersPullRequestReview(state, environmentAllows)
    ? [{ id: ACTION, title: resolve(msg("Start review")), systemImage: "eye" }]
    : [];
}

/** Starts the review when `action` is the review item's; false leaves it to the caller. */
export function selectPullRequestReviewAction(action: string, start: () => void): boolean {
  if (action !== ACTION) return false;
  start();
  return true;
}
