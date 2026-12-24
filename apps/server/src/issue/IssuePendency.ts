import {
  ISSUE_STALLED_AFTER_HOURS_DEFAULT,
  ISSUE_SUMMARY_BATCH_LIMIT,
  type IssuePendency as IssuePendencyValue,
  type IssueStateCategory,
  type IssueTrackerKind,
  type IssueWaitingOn,
} from "@t3tools/contracts";
import type {
  IssueTrackerApi,
  TrackerIssuePullRequests,
  TrackerPendingPullRequest,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as IssueLinkedSessions from "./IssueLinkedSessions.ts";
import { linkedSessionState } from "./startDevelopment.ts";

const READ_CONCURRENCY = 4;
const HOUR_MS = 3_600_000;

/** The tracker and scope that serve a group of issues; issues of one group share the object. */
export interface PendencySource {
  readonly api: IssueTrackerApi;
  readonly tracker: IssueTrackerKind;
  readonly cwd: string;
  readonly host: string;
  readonly scope: string;
}

export interface PendencyIssue {
  readonly source: PendencySource;
  readonly key: string;
  readonly state: { readonly category: IssueStateCategory };
  readonly updatedAt: string;
  readonly assignees: ReadonlyArray<unknown>;
}

const NOT_PENDING: IssuePendencyValue = {
  waitingOn: null,
  stalledSince: null,
  pullRequest: null,
  reason: null,
};

const AGENT: IssuePendencyValue = { ...NOT_PENDING, waitingOn: "agent" };

const unknown = (reason: string): IssuePendencyValue => ({
  ...NOT_PENDING,
  waitingOn: "unknown",
  reason,
});

/** The answer when the linked pull requests of an issue were not read. */
export const UNREAD_PENDENCY = unknown("Linked pull requests could not be read.");

function waitingOnPullRequest(pullRequest: TrackerPendingPullRequest): IssueWaitingOn {
  if (pullRequest.hasConflicts || pullRequest.isDraft) return "author";
  if (pullRequest.checks === "failing") return "checks";
  const { reviewDecision, reviewRequested } = pullRequest;
  if (reviewDecision === "changes-requested") return "author";
  if (reviewDecision === "review-required" || (reviewRequested && reviewDecision !== "approved")) {
    return "reviewer";
  }
  return pullRequest.checks === "pending" ? "checks" : "author";
}

/** Whose move an open issue is, from its open linked pull requests; the longest idle one wins. */
function derivePendency(input: {
  readonly issue: PendencyIssue;
  readonly pullRequests: ReadonlyArray<TrackerPendingPullRequest>;
  readonly now: number;
  readonly stalledAfterHours: number;
}): IssuePendencyValue {
  const { issue, now, stalledAfterHours } = input;
  const [oldest] = input.pullRequests.toSorted(
    (left, right) =>
      Date.parse(left.updatedAt) - Date.parse(right.updatedAt) ||
      left.repository.localeCompare(right.repository) ||
      left.number - right.number,
  );
  const lastActivity = oldest?.updatedAt ?? issue.updatedAt;
  const stalledSince =
    now - Date.parse(lastActivity) > stalledAfterHours * HOUR_MS ? lastActivity : null;
  if (oldest === undefined) {
    return {
      ...NOT_PENDING,
      waitingOn: issue.assignees.length > 0 ? "assignee" : "nobody",
      stalledSince,
    };
  }
  const { repository, number, url } = oldest;
  return {
    waitingOn: waitingOnPullRequest(oldest),
    stalledSince,
    pullRequest: { repository, number, url },
    reason: null,
  };
}

/** A failed read answers `fallback`; an interrupted one stays interrupted. */
const orElseOnFailure = <A, E, R, B>(
  read: Effect.Effect<A, E, R>,
  fallback: B,
  what: string,
  context: Record<string, string>,
): Effect.Effect<A | B, never, R> =>
  read.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : // The cause stays out of the log: an upstream error can quote a command or a token.
          Effect.logWarning(`Issue pendency could not read ${what}.`, context).pipe(
            Effect.as(fallback),
          ),
    ),
  );

export class IssuePendency extends Context.Service<
  IssuePendency,
  {
    /** One answer per issue, in the order given. Never fails: a failed read answers `unknown`. */
    readonly forIssues: (input: {
      readonly issues: ReadonlyArray<PendencyIssue>;
      readonly stalledAfterHours?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<IssuePendencyValue>>;
  }
>()("ahrena-code/issue/IssuePendency") {}

const make = Effect.gen(function* () {
  const linkedSessions = yield* IssueLinkedSessions.IssueLinkedSessions;

  /** The issues an agent is working on right now, or null when sessions could not be read. */
  const runningIssues = Effect.fn("IssuePendency.runningIssues")(function* (
    issues: ReadonlyArray<PendencyIssue>,
  ) {
    const sessions = yield* orElseOnFailure(
      linkedSessions.listMany(
        issues.map(({ source, key }) => ({
          tracker: source.tracker,
          host: source.host,
          scope: source.scope,
          key,
        })),
      ),
      null,
      "linked sessions",
      {},
    );
    if (sessions === null) return null;
    return new Set(
      issues.filter((_, at) =>
        sessions[at]?.some((session) => linkedSessionState(session) === "running"),
      ),
    );
  });

  /** Linked pull requests per issue, in bounded batches per source; unread issues are absent. */
  const readPullRequests = Effect.fn("IssuePendency.readPullRequests")(function* (
    issues: ReadonlyArray<PendencyIssue>,
  ) {
    const keysBySource = new Map<PendencySource, Set<string>>();
    for (const { source, key } of issues) {
      keysBySource.set(source, (keysBySource.get(source) ?? new Set()).add(key));
    }
    const batches = [...keysBySource].flatMap(([source, keys]) => {
      const all = [...keys];
      return Array.from({ length: Math.ceil(all.length / ISSUE_SUMMARY_BATCH_LIMIT) }, (_, at) => ({
        source,
        keys: all.slice(at * ISSUE_SUMMARY_BATCH_LIMIT, (at + 1) * ISSUE_SUMMARY_BATCH_LIMIT),
      }));
    });
    const read = new Map<PendencySource, Map<string, TrackerIssuePullRequests>>();
    yield* Effect.forEach(
      batches,
      ({ source, keys }) => {
        const { cwd, host, scope, tracker } = source;
        const batch = source.api.getIssuePullRequests?.({ cwd, host, scope, keys });
        if (batch === undefined) return Effect.void;
        return orElseOnFailure(batch, [], "linked pull requests", { tracker, host, scope }).pipe(
          Effect.map((found) => {
            const bySource = read.get(source) ?? new Map<string, TrackerIssuePullRequests>();
            for (const issue of found) bySource.set(issue.key, issue);
            read.set(source, bySource);
          }),
        );
      },
      { concurrency: READ_CONCURRENCY, discard: true },
    );
    return read;
  });

  const forIssues: IssuePendency["Service"]["forIssues"] = Effect.fn("IssuePendency.forIssues")(
    function* (input) {
      // Only open issues are pending, and only a tracker that reports links can say on what.
      const pending = input.issues.filter(
        (issue) =>
          issue.state.category === "open" && issue.source.api.capabilities.linkedPullRequests,
      );
      if (pending.length === 0) return input.issues.map(() => NOT_PENDING);
      const isPending = new Set(pending);
      const running = yield* runningIssues(pending);
      const read = yield* readPullRequests(
        running === null ? [] : pending.filter((issue) => !running.has(issue)),
      );
      const now = yield* Clock.currentTimeMillis;
      const stalledAfterHours = input.stalledAfterHours ?? ISSUE_STALLED_AFTER_HOURS_DEFAULT;
      return input.issues.map((issue) => {
        if (!isPending.has(issue)) return NOT_PENDING;
        if (running === null) return unknown("Linked sessions could not be read.");
        if (running.has(issue)) return AGENT;
        if (issue.source.api.getIssuePullRequests === undefined) {
          return unknown("This tracker cannot read linked pull requests for a list of issues yet.");
        }
        const found = read.get(issue.source)?.get(issue.key);
        if (found === undefined) return UNREAD_PENDENCY;
        if (found.truncated) {
          return unknown("This issue has more linked pull requests than one read covers.");
        }
        return derivePendency({
          issue,
          pullRequests: found.pullRequests,
          now,
          stalledAfterHours,
        });
      });
    },
  );

  return IssuePendency.of({ forIssues });
});

export const layer = Layer.effect(IssuePendency, make);
