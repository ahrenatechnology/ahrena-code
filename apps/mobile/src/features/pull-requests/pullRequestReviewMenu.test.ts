import { describe, expect, it, vi } from "vite-plus/test";

import { pullRequestReviewMenuItems, selectPullRequestReviewAction } from "./pullRequestReviewMenu";

describe("pull request row review item", () => {
  it("#627/AC-2 is offered on an open pull request and selecting it starts the review", () => {
    const [item] = pullRequestReviewMenuItems("open", true, "Start review");
    expect(item?.title).toBe("Start review");

    const start = vi.fn();
    expect(selectPullRequestReviewAction(item!.id, start)).toBe(true);
    expect(selectPullRequestReviewAction("open", start)).toBe(false);
    expect(start).toHaveBeenCalledOnce();
  });

  it.each(["merged", "closed"] as const)("#627/AC-3 is not offered when %s", (state) => {
    expect(pullRequestReviewMenuItems(state, true, "Start review")).toEqual([]);
  });
});
