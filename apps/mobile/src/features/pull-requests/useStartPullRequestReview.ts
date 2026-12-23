import { startPullRequestReview } from "@t3tools/client-runtime/state/pull-request-review";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useRef } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { composerPullRequests } from "../../state/pull-requests";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenWorkspaceDetail } from "../layout/useOpenWorkspaceDetail";

/** Starts the server's review of a pull request and opens its thread, one at a time. */
export function useStartPullRequestReview() {
  const gt = useGT();
  const openDetail = useOpenWorkspaceDetail();
  const start = useAtomCommand(composerPullRequests.startReview, { reportFailure: false });
  const pending = useRef(false);
  return async (review: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly url: string;
  }) => {
    if (pending.current) return;
    pending.current = true;
    await startPullRequestReview(
      { ...review, creationSource: "mobile" },
      {
        start,
        openThread: ({ environmentId, threadId }) =>
          openDetail({ name: "Thread", params: { environmentId, threadId } }),
        showError: () => Dialog.alert(gt`Could not start the review`, gt`Try again.`),
      },
    ).finally(() => {
      pending.current = false;
    });
  };
}
