import {
  type PullRequestCheck,
  PullRequestCheckAnnotation,
  type PullRequestCheckAnnotationLevel,
} from "@t3tools/contracts";
import type {
  ProviderAnnotationsPage,
  ProviderCommitAnnotations,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Annotations one check carries in a pull request read. */
export const ANNOTATIONS_PER_CHECK = 10;

/** Each check with the head commit's annotations for it, up to `cap`, counted when cut. */
export function annotateChecks(
  checks: ReadonlyArray<PullRequestCheck>,
  head: ProviderCommitAnnotations | null,
  cap = ANNOTATIONS_PER_CHECK,
): ReadonlyArray<PullRequestCheck> {
  if (head === null || head.annotations.length === 0) return checks;
  return checks.map((check) => {
    const own = head.annotations.filter((annotation) => annotation.checkName === check.name);
    if (own.length === 0) return check;
    return {
      ...check,
      annotations: own.slice(0, cap),
      ...(own.length > cap ? { annotationsTotal: own.length } : {}),
    };
  });
}

export interface CheckAnnotationFilters {
  readonly levels: ReadonlyArray<PullRequestCheckAnnotationLevel>;
  /** A case-insensitive substring of the check's or the app's name. */
  readonly check?: string | undefined;
}

export const CommitCheckAnnotation = Schema.Struct({
  ...PullRequestCheckAnnotation.fields,
  commitSha: Schema.String,
  pullRequestNumber: Schema.optional(Schema.Int),
});
export type CommitCheckAnnotation = typeof CommitCheckAnnotation.Type;

function commitAnnotations(
  commit: ProviderCommitAnnotations,
  filters: CheckAnnotationFilters,
): ReadonlyArray<CommitCheckAnnotation> {
  const levels = new Set(filters.levels);
  const name = filters.check?.toLowerCase();
  return commit.annotations
    .filter(
      (annotation) =>
        levels.has(annotation.level) &&
        (name === undefined ||
          annotation.checkName.toLowerCase().includes(name) ||
          (annotation.appName?.toLowerCase().includes(name) ?? false)),
    )
    .map((annotation) => ({
      ...annotation,
      commitSha: commit.sha,
      ...(commit.pullRequestNumber === undefined
        ? {}
        : { pullRequestNumber: commit.pullRequestNumber }),
    }));
}

/** Where a page starts: a host page (null: the first) and how many of its annotations came before. */
export interface AnnotationsPosition {
  readonly after: string | null;
  readonly skip: number;
}

/**
 * Up to `maxAnnotations` from `start`, reading at most `maxPages` host pages. `next` is null once
 * the host has no more. A commit whose annotations the host cut is named the first time its page
 * is read.
 */
export const readAnnotationsPage = Effect.fn("CheckAnnotations.readAnnotationsPage")(function* <
  E,
  R,
>(input: {
  readonly start: AnnotationsPosition;
  readonly filters: CheckAnnotationFilters;
  readonly maxAnnotations: number;
  readonly maxPages: number;
  readonly read: (after: string | null) => Effect.Effect<ProviderAnnotationsPage, E, R>;
}) {
  const annotations: Array<CommitCheckAnnotation> = [];
  const truncatedCommits: Array<string> = [];
  let { after, skip } = input.start;
  for (let pages = 0; pages < input.maxPages; pages += 1) {
    const page = yield* input.read(after);
    if (skip === 0) {
      truncatedCommits.push(...page.commits.filter((c) => c.truncated).map((c) => c.sha));
    }
    const rest = page.commits
      .flatMap((commit) => commitAnnotations(commit, input.filters))
      .slice(skip);
    const room = input.maxAnnotations - annotations.length;
    if (rest.length > room) {
      annotations.push(...rest.slice(0, room));
      return { annotations, truncatedCommits, next: { after, skip: skip + room } };
    }
    annotations.push(...rest);
    if (page.endCursor === null) return { annotations, truncatedCommits, next: null };
    after = page.endCursor;
    skip = 0;
    if (annotations.length === input.maxAnnotations) break;
  }
  const next: AnnotationsPosition = { after, skip };
  return { annotations, truncatedCommits, next };
});
