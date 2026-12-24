import {
  type PullRequestReviewEffects,
  type PullRequestReviewSubject,
  startPullRequestReview,
} from "@t3tools/client-runtime/state/pull-request-review";
import { useGT } from "gt-react-native";
import { useRef } from "react";

import type * as Dialog from "../../components/ui/Dialog";
import type { useOpenWorkspaceDetail } from "../layout/useOpenWorkspaceDetail";

/**
 * Starts the server's review of a pull request and opens its thread, one at a time. The caller
 * passes the native pieces, so the test loads this module without mocks.
 */
export function useStartPullRequestReview({
  start,
  openDetail,
  alert,
}: {
  readonly start: PullRequestReviewEffects<unknown>["start"];
  readonly openDetail: ReturnType<typeof useOpenWorkspaceDetail>;
  readonly alert: typeof Dialog.alert;
}): (review: PullRequestReviewSubject) => Promise<void> {
  const gt = useGT();
  const pending = useRef(false);
  return async (review) => {
    if (pending.current) return;
    pending.current = true;
    await startPullRequestReview(
      { ...review, creationSource: "mobile" },
      {
        start,
        openThread: ({ environmentId, threadId }) =>
          openDetail({ name: "Thread", params: { environmentId, threadId } }),
        showError: () => alert(gt`Could not start the review`, gt`Try again.`),
      },
    ).finally(() => {
      pending.current = false;
    });
  };
}
