import { assert, expect, it } from "@effect/vitest";
import type {
  ProviderFeedbackPage,
  ProviderFeedbackPullRequest,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Effect from "effect/Effect";

import {
  feedbackItems,
  PULL_REQUEST_FEEDBACK_KINDS,
  readFeedbackPage,
  type PullRequestFeedbackFilters,
} from "./pullRequestFeedback.ts";

const comment = (author: string, createdAt: string, body = `${author} says`) => ({
  author,
  body,
  createdAt,
  url: `https://github.com/acme/web/pull/1#${author}-${createdAt}`,
});

const pullRequest = (
  number: number,
  overrides: Partial<ProviderFeedbackPullRequest> = {},
): ProviderFeedbackPullRequest => ({
  number,
  title: `Pull request ${number}`,
  url: `https://github.com/acme/web/pull/${number}`,
  state: "open",
  updatedAt: "2026-12-05T00:00:00Z",
  reviews: [
    { ...comment("alice", "2026-12-02T10:00:00Z", "Looks good"), state: "approved" },
    { ...comment("alice", "2026-12-02T09:00:00Z", ""), state: "commented" },
  ],
  comments: [comment("bob", "2026-12-03T10:00:00Z")],
  threads: [
    {
      id: `T_${number}_open`,
      path: "src/a.ts",
      line: 4,
      isResolved: false,
      isOutdated: false,
      comments: [
        comment("datadog-code-quality[bot]", "2026-12-01T08:00:00Z", "Unused variable"),
        comment("agent", "2026-12-01T09:00:00Z", "Removed it"),
      ],
      moreComments: false,
    },
    {
      id: `T_${number}_done`,
      path: "src/b.ts",
      line: null,
      isResolved: true,
      isOutdated: true,
      comments: [comment("carol", "2026-11-20T08:00:00Z")],
      moreComments: false,
    },
  ],
  truncated: false,
  ...overrides,
});

const all: PullRequestFeedbackFilters = { kinds: PULL_REQUEST_FEEDBACK_KINDS };

it("#950/AC-1 tags every kind of feedback with its pull request, oldest first", () => {
  const items = feedbackItems(pullRequest(7), all);
  expect(items.map((item) => [item.kind, item.createdAt])).toEqual([
    ["thread", "2026-11-20T08:00:00Z"],
    ["review-comment", "2026-11-20T08:00:00Z"],
    ["thread", "2026-12-01T08:00:00Z"],
    ["review-comment", "2026-12-01T08:00:00Z"],
    ["review-comment", "2026-12-01T09:00:00Z"],
    ["review", "2026-12-02T10:00:00Z"],
    ["issue-comment", "2026-12-03T10:00:00Z"],
  ]);
  for (const item of items) {
    assert.strictEqual(item.pullRequestNumber, 7);
    assert.strictEqual(item.pullRequestTitle, "Pull request 7");
  }
  expect(items.find((item) => item.kind === "thread" && item.isResolved === false)).toMatchObject({
    id: "T_7_open",
    path: "src/a.ts",
    line: 4,
    isOutdated: false,
    comments: [{ author: "datadog-code-quality[bot]" }, { author: "agent", body: "Removed it" }],
  });
  expect(items.find((item) => item.kind === "review")).toMatchObject({
    state: "approved",
    author: "alice",
    body: "Looks good",
  });
  expect(items.find((item) => item.kind === "review-comment")).toMatchObject({
    path: "src/b.ts",
    line: null,
    author: "carol",
    url: expect.stringContaining("carol"),
  });
});

it("#950/AC-2 narrows by author substring, thread resolution, kind and creation range", () => {
  const bot = feedbackItems(pullRequest(7), { ...all, author: "DATADOG" });
  // A thread a bot opened comes with every reply; a flat comment is the bot's own.
  expect(bot.map((item) => item.kind)).toEqual(["thread", "review-comment"]);
  expect(bot[0]).toMatchObject({ comments: [{}, { author: "agent" }] });
  expect(feedbackItems(pullRequest(7), { ...all, author: "[bot]" })).toHaveLength(2);

  const unresolved = feedbackItems(pullRequest(7), {
    kinds: ["thread", "review-comment"],
    resolved: false,
  });
  expect(unresolved.map((item) => item.kind === "thread" && item.id)).toEqual([
    "T_7_open",
    false,
    false,
  ]);
  const resolved = feedbackItems(pullRequest(7), { kinds: ["thread"], resolved: true });
  expect(resolved.map((item) => item.kind === "thread" && item.id)).toEqual(["T_7_done"]);

  const inWeek = feedbackItems(pullRequest(7), {
    ...all,
    updatedSince: "2026-12-01",
    updatedUntil: "2026-12-02",
  });
  expect(inWeek.map((item) => item.kind)).toEqual([
    "thread",
    "review-comment",
    "review-comment",
    "review",
  ]);
  expect(feedbackItems(pullRequest(7), { kinds: ["issue-comment"] })).toHaveLength(1);
});

it("#950/AC-3 caps a long body and says so", () => {
  const [item] = feedbackItems(
    pullRequest(7, { comments: [comment("bob", "2026-12-03T10:00:00Z", "x".repeat(10_000))] }),
    { kinds: ["issue-comment"] },
  );
  assert(item?.kind === "issue-comment");
  assert.strictEqual(item.body.length, 4_000);
  assert.strictEqual(item.bodyTruncated, true);
});

const pages: Record<string, ProviderFeedbackPage> = {
  start: { pullRequests: [pullRequest(9), pullRequest(8, { truncated: true })], endCursor: "p2" },
  p2: { pullRequests: [pullRequest(7)], endCursor: null },
};
const readFrom = (asked: Array<string | null>) => (after: string | null) =>
  Effect.sync(() => {
    asked.push(after);
    return pages[after ?? "start"]!;
  });

it.effect("#950/AC-3 pages through items with a position and reports truncated PRs once", () =>
  Effect.gen(function* () {
    const asked: Array<string | null> = [];
    const first = yield* readFeedbackPage({
      start: { after: null, skip: 0 },
      filters: { kinds: ["issue-comment", "review"] },
      maxItems: 3,
      maxSearchPages: 3,
      read: readFrom(asked),
    });
    expect(first.items.map((item) => item.pullRequestNumber)).toEqual([9, 9, 8]);
    expect(first.truncatedPullRequests).toEqual([8]);
    expect(first.next).toEqual({ after: null, skip: 3 });

    const second = yield* readFeedbackPage({
      start: first.next!,
      filters: { kinds: ["issue-comment", "review"] },
      maxItems: 3,
      maxSearchPages: 3,
      read: readFrom(asked),
    });
    expect(second.items.map((item) => item.pullRequestNumber)).toEqual([8, 7, 7]);
    expect(second.truncatedPullRequests).toEqual([]);
    expect(second.next).toBeNull();
    expect(asked).toEqual([null, null, "p2"]);
  }),
);

it.effect("#950/AC-7 an empty range ends with no items and no cursor", () =>
  Effect.gen(function* () {
    const result = yield* readFeedbackPage({
      start: { after: null, skip: 0 },
      filters: all,
      maxItems: 50,
      maxSearchPages: 3,
      read: () => Effect.succeed({ pullRequests: [], endCursor: null }),
    });
    expect(result).toEqual({ items: [], truncatedPullRequests: [], next: null });
  }),
);

it.effect("#950/AC-3 stops after its search pages and hands back where to go on", () =>
  Effect.gen(function* () {
    const asked: Array<string | null> = [];
    const result = yield* readFeedbackPage({
      start: { after: null, skip: 0 },
      filters: { ...all, author: "nobody" },
      maxItems: 50,
      maxSearchPages: 1,
      read: readFrom(asked),
    });
    expect(result).toEqual({
      items: [],
      truncatedPullRequests: [8],
      next: { after: "p2", skip: 0 },
    });
  }),
);
