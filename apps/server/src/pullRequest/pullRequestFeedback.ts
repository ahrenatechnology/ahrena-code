import {
  type ProviderFeedbackComment,
  type ProviderFeedbackPage,
  type ProviderFeedbackPullRequest,
  ProviderFeedbackReviewState,
  type ProviderFeedbackThread,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import { withinUpdatedRange } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const PullRequestFeedbackKind = Schema.Literals([
  "review-comment",
  "review",
  "issue-comment",
  "thread",
]);
export type PullRequestFeedbackKind = typeof PullRequestFeedbackKind.Type;
export const PULL_REQUEST_FEEDBACK_KINDS = PullRequestFeedbackKind.literals;
/** A thread already carries its comments, so they come flat only when asked for. */
export const DEFAULT_PULL_REQUEST_FEEDBACK_KINDS: ReadonlyArray<PullRequestFeedbackKind> = [
  "review",
  "issue-comment",
  "thread",
];

export interface PullRequestFeedbackFilters {
  readonly kinds: ReadonlyArray<PullRequestFeedbackKind>;
  /** A case-insensitive substring of the author's login. */
  readonly author?: string | undefined;
  /** Narrows threads and their comments; reviews and PR comments have no resolution. */
  readonly resolved?: boolean | undefined;
  /** Items created in this range. */
  readonly updatedSince?: string | undefined;
  readonly updatedUntil?: string | undefined;
}

/** Keeps a page of a busy week near a capped CI log; a body past it is cut and marked. */
const FEEDBACK_BODY_CHARS = 4_000;

const FeedbackText = Schema.Struct({
  author: Schema.NullOr(Schema.String),
  body: Schema.String,
  createdAt: Schema.String,
  url: Schema.NullOr(Schema.String),
  bodyTruncated: Schema.optional(Schema.Literal(true)),
});
type FeedbackText = typeof FeedbackText.Type;

const OnPullRequest = {
  pullRequestNumber: Schema.Int,
  pullRequestTitle: Schema.String,
};
type OnPullRequest = Schema.Struct.Type<typeof OnPullRequest>;

export const PullRequestFeedbackItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("review-comment"),
    ...OnPullRequest,
    ...FeedbackText.fields,
    threadId: Schema.String,
    path: Schema.String,
    line: Schema.NullOr(Schema.Int),
    isResolved: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("review"),
    ...OnPullRequest,
    ...FeedbackText.fields,
    state: ProviderFeedbackReviewState,
  }),
  Schema.Struct({
    kind: Schema.Literal("issue-comment"),
    ...OnPullRequest,
    ...FeedbackText.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread"),
    ...OnPullRequest,
    id: Schema.String,
    path: Schema.String,
    line: Schema.NullOr(Schema.Int),
    isResolved: Schema.Boolean,
    isOutdated: Schema.Boolean,
    createdAt: Schema.String,
    url: Schema.NullOr(Schema.String),
    comments: Schema.Array(FeedbackText),
    moreComments: Schema.Boolean,
  }),
]);
export type PullRequestFeedbackItem = typeof PullRequestFeedbackItem.Type;

const textOf = (comment: ProviderFeedbackComment): FeedbackText => ({
  author: comment.author,
  body: comment.body.slice(0, FEEDBACK_BODY_CHARS),
  createdAt: comment.createdAt,
  url: comment.url,
  ...(comment.body.length > FEEDBACK_BODY_CHARS ? { bodyTruncated: true as const } : {}),
});

/** The pull request's feedback that passes the filters, oldest first. */
export function feedbackItems(
  pullRequest: ProviderFeedbackPullRequest,
  filters: PullRequestFeedbackFilters,
): ReadonlyArray<PullRequestFeedbackItem> {
  const kinds = new Set(filters.kinds);
  const author = filters.author?.toLowerCase();
  const matches = (comment: ProviderFeedbackComment) =>
    (author === undefined || (comment.author?.toLowerCase().includes(author) ?? false)) &&
    withinUpdatedRange(comment.createdAt, filters);
  const onPullRequest: OnPullRequest = {
    pullRequestNumber: pullRequest.number,
    pullRequestTitle: pullRequest.title,
  };
  const ofThread = (thread: ProviderFeedbackThread): ReadonlyArray<PullRequestFeedbackItem> => {
    if (filters.resolved !== undefined && thread.isResolved !== filters.resolved) return [];
    const matching = thread.comments.filter(matches);
    const first = thread.comments[0];
    return [
      ...(kinds.has("thread") && matching.length > 0 && first !== undefined
        ? [
            {
              ...onPullRequest,
              kind: "thread" as const,
              id: thread.id,
              path: thread.path,
              line: thread.line,
              isResolved: thread.isResolved,
              isOutdated: thread.isOutdated,
              createdAt: first.createdAt,
              url: first.url,
              comments: thread.comments.map(textOf),
              moreComments: thread.moreComments,
            },
          ]
        : []),
      ...(kinds.has("review-comment")
        ? matching.map((comment) => ({
            ...onPullRequest,
            kind: "review-comment" as const,
            ...textOf(comment),
            threadId: thread.id,
            path: thread.path,
            line: thread.line,
            isResolved: thread.isResolved,
          }))
        : []),
    ];
  };
  const items: ReadonlyArray<PullRequestFeedbackItem> = [
    ...pullRequest.threads.flatMap(ofThread),
    ...(kinds.has("review")
      ? pullRequest.reviews
          // A batch of line comments arrives as a review with no text of its own.
          .filter(
            (review) =>
              matches(review) && (review.body.trim() !== "" || review.state !== "commented"),
          )
          .map((review) => ({
            ...onPullRequest,
            kind: "review" as const,
            ...textOf(review),
            state: review.state,
          }))
      : []),
    ...(kinds.has("issue-comment")
      ? pullRequest.comments.filter(matches).map((comment) => ({
          ...onPullRequest,
          kind: "issue-comment" as const,
          ...textOf(comment),
        }))
      : []),
  ];
  return items.toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
}

/** Where a page starts: a host page (null: the first) and how many of its items came before. */
export interface FeedbackPosition {
  readonly after: string | null;
  readonly skip: number;
}

/**
 * Up to `maxItems` items from `start`, reading at most `maxSearchPages` host pages. `next` is null
 * once the host has no more. A pull request whose feedback the host cut is named the first time
 * its page is read.
 */
export const readFeedbackPage = Effect.fn("PullRequestFeedback.readFeedbackPage")(function* <
  E,
  R,
>(input: {
  readonly start: FeedbackPosition;
  readonly filters: PullRequestFeedbackFilters;
  readonly maxItems: number;
  readonly maxSearchPages: number;
  readonly read: (after: string | null) => Effect.Effect<ProviderFeedbackPage, E, R>;
}) {
  const items: Array<PullRequestFeedbackItem> = [];
  const truncatedPullRequests: Array<number> = [];
  let { after, skip } = input.start;
  for (let pages = 0; pages < input.maxSearchPages; pages += 1) {
    const page = yield* input.read(after);
    if (skip === 0) {
      truncatedPullRequests.push(
        ...page.pullRequests.filter((pr) => pr.truncated).map((pr) => pr.number),
      );
    }
    const rest = page.pullRequests
      .flatMap((pullRequest) => feedbackItems(pullRequest, input.filters))
      .slice(skip);
    const room = input.maxItems - items.length;
    if (rest.length > room) {
      items.push(...rest.slice(0, room));
      return { items, truncatedPullRequests, next: { after, skip: skip + room } };
    }
    items.push(...rest);
    if (page.endCursor === null) return { items, truncatedPullRequests, next: null };
    after = page.endCursor;
    skip = 0;
    if (items.length === input.maxItems) break;
  }
  const next: FeedbackPosition = { after, skip };
  return { items, truncatedPullRequests, next };
});
