import type {
  ProviderFeedbackComment,
  ProviderFeedbackPage,
  ProviderFeedbackPullRequest,
  ProviderFeedbackReviewState,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { GraphQL } from "effect/graphql";

import type * as GitHubSchema from "../../schema/github.graphql.ts";
import {
  type FeedbackAuthor,
  PullRequest,
  PullRequestFeedbackSearch,
} from "./pullRequestFeedback.graphql.ts";

/** Nodes decode one by one, so one malformed pull request cannot blank the page. */
export const LenientPullRequestFeedbackSearch = GraphQL.query(PullRequestFeedbackSearch.name, {
  document: PullRequestFeedbackSearch.document,
  variables: PullRequestFeedbackSearch.variables,
  result: Schema.Struct({
    search: Schema.Struct({
      pageInfo: Schema.Struct({
        hasNextPage: Schema.Boolean,
        endCursor: Schema.NullOr(Schema.String),
      }),
      nodes: Schema.NullOr(Schema.Array(Schema.Unknown)),
    }),
  }),
});

const decodePullRequest = Schema.decodeUnknownExit(PullRequest);

const REVIEW_STATES = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
  PENDING: "pending",
} as const satisfies Record<GitHubSchema.PullRequestReviewState, ProviderFeedbackReviewState>;

/** GraphQL names a bot without the `[bot]` that REST, pages and author filters use. */
const loginOf = (author: FeedbackAuthor | null): string | null =>
  author === null
    ? null
    : author.__typename === "Bot" && !author.login.endsWith("[bot]")
      ? `${author.login}[bot]`
      : author.login;

const commentOf = (node: {
  readonly author: FeedbackAuthor | null;
  readonly body: string;
  readonly createdAt: string;
  readonly url: string;
}): ProviderFeedbackComment => ({
  author: loginOf(node.author),
  body: node.body,
  createdAt: node.createdAt,
  url: node.url,
});

const present = <A>(nodes: ReadonlyArray<A | null> | null): ReadonlyArray<A> =>
  (nodes ?? []).filter((node): node is A => node !== null);

function toFeedbackPullRequest(node: PullRequest): ProviderFeedbackPullRequest {
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    state: node.state === "MERGED" ? "merged" : node.state === "CLOSED" ? "closed" : "open",
    updatedAt: node.updatedAt,
    reviews: present(node.reviews?.nodes ?? null).map((review) => ({
      ...commentOf(review),
      state: REVIEW_STATES[review.state],
    })),
    comments: present(node.comments.nodes).map(commentOf),
    threads: present(node.reviewThreads.nodes).map((thread) => ({
      id: thread.id,
      path: thread.path,
      line: thread.line ?? thread.originalLine,
      isResolved: thread.isResolved,
      isOutdated: thread.isOutdated,
      comments: present(thread.comments.nodes).map(commentOf),
      moreComments: thread.comments.pageInfo.hasNextPage,
    })),
    truncated:
      node.reviews?.pageInfo.hasPreviousPage === true ||
      node.comments.pageInfo.hasPreviousPage ||
      node.reviewThreads.pageInfo.hasPreviousPage,
  };
}

export function toFeedbackPage(
  search: (typeof LenientPullRequestFeedbackSearch.result.Type)["search"],
): ProviderFeedbackPage {
  return {
    pullRequests: (search.nodes ?? []).flatMap((entry) => {
      const decoded = decodePullRequest(entry);
      return Exit.isSuccess(decoded) ? [toFeedbackPullRequest(decoded.value)] : [];
    }),
    endCursor: search.pageInfo.hasNextPage ? search.pageInfo.endCursor : null,
  };
}
