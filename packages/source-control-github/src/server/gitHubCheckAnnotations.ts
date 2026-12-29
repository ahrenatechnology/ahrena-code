import type { PullRequestCheckAnnotationLevel } from "@t3tools/contracts";
import type {
  ProviderAnnotationsPage,
  ProviderCommitAnnotations,
} from "@t3tools/source-control-core/server/PullRequestProvider";

import type * as GitHubSchema from "../../schema/github.graphql.ts";
import type {
  CommitAnnotations,
  PullRequestHeadAnnotationsSearch,
} from "./checkAnnotations.graphql.ts";

const LEVELS = {
  NOTICE: "notice",
  WARNING: "warning",
  FAILURE: "failure",
} as const satisfies Record<GitHubSchema.CheckAnnotationLevel, PullRequestCheckAnnotationLevel>;

/** The query's per-level bounds; a full page means the host may hold more. */
const SUITES = 10;
const RUNS = 20;

/** A check author writes the message, up to 64 KB; a longer one is cut and marked. */
const MESSAGE_CHARS = 4_000;

const present = <A>(nodes: ReadonlyArray<A | null> | null | undefined): ReadonlyArray<A> =>
  (nodes ?? []).filter((node): node is A => node !== null);

export function toCommitAnnotations(
  commit: CommitAnnotations,
  pullRequestNumber?: number,
): ProviderCommitAnnotations {
  const suites = present(commit.checkSuites?.nodes);
  let truncated = suites.length >= SUITES;
  const annotations = suites.flatMap((suite) => {
    const runs = present(suite.checkRuns?.nodes);
    if (runs.length >= RUNS) truncated = true;
    return runs.flatMap((run) => {
      const nodes = present(run.annotations?.nodes);
      if ((run.annotations?.totalCount ?? 0) > nodes.length) truncated = true;
      return nodes.map((node) => ({
        path: node.path,
        startLine: node.location.start.line,
        endLine: node.location.end.line,
        level: node.annotationLevel === null ? "notice" : LEVELS[node.annotationLevel],
        message: node.message.slice(0, MESSAGE_CHARS),
        ...(node.message.length > MESSAGE_CHARS ? { messageTruncated: true as const } : {}),
        title: node.title,
        checkName: run.name,
        appName: suite.app?.name ?? null,
      }));
    });
  });
  return {
    sha: commit.oid,
    ...(pullRequestNumber === undefined ? {} : { pullRequestNumber }),
    annotations,
    truncated,
  };
}

export function toHeadAnnotationsPage(
  search: PullRequestHeadAnnotationsSearch.Result["search"],
): ProviderAnnotationsPage {
  return {
    commits: present(search.nodes).flatMap((node) => {
      if (node.__typename !== "PullRequest") return [];
      const head = present(node.commits.nodes)[0];
      return head === undefined ? [] : [toCommitAnnotations(head.commit, node.number)];
    }),
    endCursor: search.pageInfo.hasNextPage ? search.pageInfo.endCursor : null,
  };
}
