import { startPullRequestReview as startServerReview } from "@t3tools/client-runtime/state/pull-request-review";
import { type AtomCommandResult, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProjectId,
  PullRequestStartReviewInput,
  PullRequestStartReviewResult,
  PullRequestState,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { getMessages, type M, msg } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readEnvironment } from "~/state/environments";
import { pullRequestEnvironment } from "~/state/pullRequests";

import { toastManager } from "../ui/toast";

export interface PullRequestReviewTarget {
  readonly state: PullRequestState;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly openThread: (ref: ScopedThreadRef) => void;
}

/** What a review start reads and does in the app. */
export interface PullRequestReviewApp {
  readonly messages: () => Promise<M>;
  readonly readServerConfig: (
    environmentId: EnvironmentId,
  ) => NonNullable<ReturnType<typeof readEnvironment>>["serverConfig"] | undefined;
  readonly start: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestStartReviewInput;
  }) => Promise<AtomCommandResult<PullRequestStartReviewResult, unknown>>;
  readonly showError: (title: string) => void;
}

export const pullRequestReviewApp: PullRequestReviewApp = {
  messages: getMessages,
  readServerConfig: (environmentId) => readEnvironment(environmentId)?.serverConfig,
  start: (target) =>
    runAtomCommand(appAtomRegistry, pullRequestEnvironment.startReview, target, {
      reportFailure: false,
      reportDefect: false,
    }),
  showError: (title) => void toastManager.add({ type: "error", title }),
};

/** Starts the server's Argos review of the pull request, then opens its thread. */
export function startPullRequestReview(
  url: string,
  { environmentId, projectId, openThread }: PullRequestReviewTarget,
  app: PullRequestReviewApp,
): Promise<void> {
  return startServerReview(
    { environmentId, projectId, url, creationSource: "web" },
    {
      start: app.start,
      openThread,
      showError: async () => {
        const m = await app.messages();
        app.showError(m(msg("Could not start the review")));
      },
    },
  );
}
