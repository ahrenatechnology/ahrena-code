import type { PullRequestReviewEffects } from "@t3tools/client-runtime/state/pull-request-review";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { useStartPullRequestReview } from "./useStartPullRequestReview";

type Start = PullRequestReviewEffects<unknown>["start"];

it("ignores a second call while a start is pending and starts again once it settles", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const started = AsyncResult.success({ threadId: ThreadId.make("thread-review") });
  let settle: (result: typeof started) => void = () => {};
  const start = vi.fn<Start>(
    () =>
      new Promise<typeof started>((resolve) => {
        settle = resolve;
      }),
  );
  const root = createRoot(document.createElement("div"));
  let startReview: ReturnType<typeof useStartPullRequestReview>;
  function Probe() {
    const result = useStartPullRequestReview({ start, openDetail: vi.fn(), alert: vi.fn() });
    useLayoutEffect(() => {
      startReview = result;
    });
    return null;
  }
  act(() => root.render(createElement(Probe)));
  const review = {
    environmentId: EnvironmentId.make("environment"),
    projectId: ProjectId.make("project"),
    url: "https://github.com/acme/repo/pull/1",
  };

  const first = startReview!(review);
  await startReview!(review);
  expect(start).toHaveBeenCalledTimes(1);

  settle(started);
  await first;
  const next = startReview!(review);
  expect(start).toHaveBeenCalledTimes(2);

  settle(started);
  await next;
  act(() => root.unmount());
});
