import {
  EnvironmentId,
  ProjectId,
  PullRequestStartReviewError,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  environmentAllowsPullRequestReview,
  offersPullRequestReview,
  type PullRequestReviewEffects,
  startPullRequestReview,
} from "./pullRequestReview.ts";

const request = {
  environmentId: EnvironmentId.make("environment"),
  projectId: ProjectId.make("project"),
  url: "https://github.com/acme/demo/pull/7",
  creationSource: "mobile",
} as const;

type StartResult = Awaited<ReturnType<PullRequestReviewEffects<unknown>["start"]>>;

function effects(result: StartResult) {
  return {
    start: vi.fn<PullRequestReviewEffects<unknown>["start"]>(async () => result),
    openThread: vi.fn(),
    showError: vi.fn(),
  };
}

describe("pull request review offer", () => {
  it.each([
    ["open", true, true],
    ["merged", true, false],
    ["closed", true, false],
    ["open", false, false],
  ] as const)("#627/AC-3 %s, environment allows %s", (state, allows, offered) => {
    expect(offersPullRequestReview(state, allows)).toBe(offered);
  });

  it.each([
    [true, { frameworkAgentCatalogEnabled: true }, true],
    [true, undefined, true],
    [false, { frameworkAgentCatalogEnabled: true }, false],
    [true, { frameworkAgentCatalogEnabled: false }, false],
  ] as const)("asks for the operate scope and the agent catalog", (canOperate, settings, ok) => {
    expect(environmentAllowsPullRequestReview(canOperate, settings)).toBe(ok);
  });
});

describe("startPullRequestReview", () => {
  it("#627/AC-1 sends the server command and opens the returned thread", async () => {
    const app = effects(AsyncResult.success({ threadId: ThreadId.make("thread") }));
    await startPullRequestReview(request, app);

    expect(app.start).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: {
        projectId: "project",
        url: request.url,
        creationSource: "mobile",
        clientRequestId: expect.any(String),
      },
    });
    expect(app.openThread).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      threadId: "thread",
    });
    expect(app.showError).not.toHaveBeenCalled();
  });

  it("#627/AC-4 reports a refusal by name, without the error's text", async () => {
    const app = effects(
      AsyncResult.failure(
        Cause.fail(
          new PullRequestStartReviewError({ reason: "launch-failed", correlationId: "abc" }),
        ),
      ),
    );
    using log = vi.spyOn(console, "log").mockImplementation(() => {});
    await startPullRequestReview(request, app);

    expect(app.showError).toHaveBeenCalledOnce();
    expect(app.openThread).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]?.slice(1)).toEqual([
      "Pull request review did not start",
      {
        operation: "pullRequests.startReview",
        code: "launch-failed",
        correlationId: "abc",
        environmentId: "environment",
        projectId: "project",
      },
    ]);
  });

  it("reuses the request id on a retry after a transport failure only", async () => {
    const lost: StartResult = AsyncResult.failure(Cause.die(new Error("socket closed")));
    const opened: StartResult = AsyncResult.success({ threadId: ThreadId.make("thread") });
    const refused: StartResult = AsyncResult.failure(
      Cause.fail(
        new PullRequestStartReviewError({ reason: "launch-failed", correlationId: "abc" }),
      ),
    );
    const app = effects(opened);
    app.start
      .mockResolvedValueOnce(lost)
      .mockResolvedValueOnce(opened)
      .mockResolvedValueOnce(refused);
    using _log = vi.spyOn(console, "log").mockImplementation(() => {});
    for (let attempt = 0; attempt < 4; attempt++) await startPullRequestReview(request, app);

    const [first, retry, afterSuccess, afterRefusal] = app.start.mock.calls.map(
      ([target]) => target.input.clientRequestId,
    );
    expect(retry).toBe(first);
    expect(afterSuccess).not.toBe(retry);
    expect(afterRefusal).not.toBe(afterSuccess);
  });

  it("says nothing when the command is interrupted", async () => {
    const app = effects(AsyncResult.failure(Cause.interrupt()));
    await startPullRequestReview(request, app);
    expect(app.showError).not.toHaveBeenCalled();
    expect(app.openThread).not.toHaveBeenCalled();
  });
});
