import { mSource } from "gt-i18n";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  pullRequestReviewMenuEntries,
  selectPullRequestReviewAction,
} from "./pullRequestReviewMenu.ts";

describe("pull request row review entry", () => {
  it("#627/AC-2 is offered on an open pull request and selecting it starts the review", () => {
    const [entry] = pullRequestReviewMenuEntries("open", true, mSource);
    expect(entry?.title).toBe("Start review");

    const start = vi.fn();
    expect(selectPullRequestReviewAction(entry!.id, start)).toBe(true);
    expect(selectPullRequestReviewAction("open", start)).toBe(false);
    expect(start).toHaveBeenCalledOnce();
  });

  it.each(["merged", "closed"] as const)("#627/AC-3 is not offered when %s", (state) => {
    expect(pullRequestReviewMenuEntries(state, true, mSource)).toEqual([]);
  });
});
