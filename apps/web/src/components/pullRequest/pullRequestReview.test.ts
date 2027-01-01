import { EnvironmentId, ProjectId, PullRequestStartReviewError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import { type PullRequestReviewApp, startPullRequestReview } from "./pullRequestReview";

describe("startPullRequestReview", () => {
  it("#627/AC-4 says the review could not start, without the server's text", async () => {
    const app: PullRequestReviewApp = {
      messages: async () => mSource,
      readServerConfig: () => undefined,
      start: async () =>
        AsyncResult.failure(
          Cause.fail(new PullRequestStartReviewError({ reason: "review-unavailable" })),
        ),
      showError: vi.fn(),
    };
    const openThread = vi.fn();
    using _log = vi.spyOn(console, "log").mockImplementation(() => {});

    await startPullRequestReview(
      "https://github.com/acme/demo/pull/7",
      {
        state: "open",
        environmentId: EnvironmentId.make("environment"),
        projectId: ProjectId.make("project"),
        openThread,
      },
      app,
    );

    expect(app.showError).toHaveBeenCalledExactlyOnceWith("Could not start the review");
    expect(openThread).not.toHaveBeenCalled();
  });
});
