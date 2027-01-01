import { offersPullRequestReview } from "@t3tools/client-runtime/state/pull-request-review";
import type { PullRequestState } from "@t3tools/contracts";

const ACTION = "start-review";

export interface PullRequestReviewMenuItem {
  readonly id: string;
  readonly title: string;
  readonly image: "eye";
}

/** The list row menu's review item. */
export function pullRequestReviewMenuItems(
  state: PullRequestState,
  environmentAllows: boolean,
  title: string,
): PullRequestReviewMenuItem[] {
  return offersPullRequestReview(state, environmentAllows)
    ? [{ id: ACTION, title, image: "eye" }]
    : [];
}

/** Starts the review when `action` is the review item's; false leaves it to the caller. */
export function selectPullRequestReviewAction(action: string, start: () => void): boolean {
  if (action !== ACTION) return false;
  start();
  return true;
}
