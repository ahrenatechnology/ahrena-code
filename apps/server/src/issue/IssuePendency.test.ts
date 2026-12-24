import {
  IssueOperationError,
  IssueTrackerKind,
  ProjectId,
  type OrchestrationV2RunStatus,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import {
  IssueTrackerError,
  type IssueTrackerApi,
  type TrackerIssuePullRequests,
  type TrackerPendingPullRequest,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as IssueLinkedSessions from "./IssueLinkedSessions.ts";
import * as IssuePendency from "./IssuePendency.ts";

const NOW = Date.parse("2026-09-10T00:00:00.000Z");
const daysAgo = (days: number) => `2026-09-${String(10 - days).padStart(2, "0")}T00:00:00.000Z`;

const pull = (
  number: number,
  facts: Partial<TrackerPendingPullRequest> = {},
): TrackerPendingPullRequest => ({
  repository: "acme/web",
  number,
  url: `https://github.com/acme/web/pull/${number}`,
  isDraft: false,
  updatedAt: daysAgo(4),
  hasConflicts: false,
  reviewDecision: null,
  reviewRequested: false,
  checks: "passing",
  ...facts,
});

type Read = NonNullable<IssueTrackerApi["getIssuePullRequests"]>;

const reading =
  (pulls: Record<string, ReadonlyArray<TrackerPendingPullRequest>>): Read =>
  ({ keys }) =>
    Effect.succeed(
      keys.map((key): TrackerIssuePullRequests => ({
        key,
        pullRequests: pulls[key] ?? [],
        truncated: false,
      })),
    );

function source(read: Read | undefined, linkedPullRequests = true): IssuePendency.PendencySource {
  const api = {
    capabilities: { linkedPullRequests },
    ...(read === undefined ? {} : { getIssuePullRequests: read }),
  } as unknown as IssueTrackerApi; // only the two members the derivation reads are faked
  return {
    api,
    tracker: IssueTrackerKind.make("github"),
    cwd: "/w",
    host: "github.com",
    scope: "acme/web",
  };
}

const issue = (
  from: IssuePendency.PendencySource,
  key: string,
  extra: Partial<IssuePendency.PendencyIssue> = {},
): IssuePendency.PendencyIssue => ({
  source: from,
  key,
  state: { category: "open" },
  updatedAt: daysAgo(1),
  assignees: [],
  ...extra,
});

/** Issues whose key is in `runs` have one linked thread whose latest run has that status. */
const sessions = (
  runs: Record<string, OrchestrationV2RunStatus> = {},
  listMany?: IssueLinkedSessions.IssueLinkedSessions["Service"]["listMany"],
) =>
  Layer.succeed(IssueLinkedSessions.IssueLinkedSessions, {
    list: () => Effect.die("pendency reads sessions in one batch"),
    listMany:
      listMany ??
      ((keys) =>
        Effect.succeed(
          keys.map(({ key }) => {
            const status = runs[key];
            return status === undefined
              ? []
              : [
                  {
                    threadId: `thread-${key}`,
                    projectId: ProjectId.make("project-1"),
                    archivedAt: null,
                    latestRunStatus: status,
                    subagentWork: "none" as const,
                    updatedAt: daysAgo(6),
                  },
                ];
          }),
        )),
  });

const derive = (
  issues: ReadonlyArray<IssuePendency.PendencyIssue>,
  options: {
    readonly stalledAfterHours?: number;
    readonly sessions?: ReturnType<typeof sessions>;
  } = {},
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const service = yield* IssuePendency.IssuePendency;
    return yield* service.forIssues({ issues, stalledAfterHours: options.stalledAfterHours });
  }).pipe(Effect.provide(IssuePendency.layer.pipe(Layer.provide(options.sessions ?? sessions()))));

const unknown = { waitingOn: "unknown", stalledSince: null, pullRequest: null };

describe("IssuePendency.forIssues", () => {
  it.effect("#754/AC-1 a requested review idle past the threshold is stalled on the reviewer", () =>
    Effect.gen(function* () {
      const from = source(reading({ "1": [pull(11, { reviewRequested: true })] }));
      expect(yield* derive([issue(from, "1")])).toEqual([
        {
          waitingOn: "reviewer",
          stalledSince: daysAgo(4),
          pullRequest: {
            repository: "acme/web",
            number: 11,
            url: "https://github.com/acme/web/pull/11",
          },
          reason: null,
        },
      ]);
      // Exactly the threshold is not past it.
      expect(yield* derive([issue(from, "1")], { stalledAfterHours: 96 })).toMatchObject([
        { waitingOn: "reviewer", stalledSince: null },
      ]);
      expect(yield* derive([issue(from, "1")], { stalledAfterHours: 95 })).toMatchObject([
        { stalledSince: daysAgo(4) },
      ]);
    }),
  );

  it.effect("#754/AC-1 reads whose move a pull request is, the first blocker winning", () =>
    Effect.gen(function* () {
      const blocked = {
        hasConflicts: true,
        isDraft: true,
        checks: "failing",
        reviewDecision: "changes-requested",
        reviewRequested: true,
      } as const;
      const cases: ReadonlyArray<readonly [Partial<TrackerPendingPullRequest>, string]> = [
        [blocked, "author"],
        [{ ...blocked, hasConflicts: false }, "author"],
        [{ ...blocked, hasConflicts: false, isDraft: false }, "checks"],
        [{ reviewDecision: "changes-requested", reviewRequested: true }, "author"],
        [{ reviewDecision: "review-required", checks: "pending" }, "reviewer"],
        [{ reviewDecision: "approved", reviewRequested: true }, "author"],
        [{ checks: "pending" }, "checks"],
        [{}, "author"],
      ];
      const from = source(
        reading(
          Object.fromEntries(cases.map(([facts], at) => [String(at), [pull(at + 1, facts)]])),
        ),
      );
      const answers = yield* derive(cases.map((_, at) => issue(from, String(at))));
      expect(answers.map((answer) => answer.waitingOn)).toEqual(cases.map(([, on]) => on));
    }),
  );

  it.effect("#754/AC-1 the longest idle of several pull requests wins, ties by number", () =>
    Effect.gen(function* () {
      const from = source(
        reading({
          "1": [
            pull(3, { updatedAt: daysAgo(1), reviewRequested: true }),
            pull(9, { updatedAt: daysAgo(5), checks: "failing" }),
            pull(8, { updatedAt: daysAgo(5), isDraft: true }),
          ],
        }),
      );
      expect(yield* derive([issue(from, "1")])).toMatchObject([
        { waitingOn: "author", stalledSince: daysAgo(5), pullRequest: { number: 8 } },
      ]);
    }),
  );

  it.effect("with no open pull request it waits on the assignee, or on nobody", () =>
    Effect.gen(function* () {
      const from = source(reading({}));
      expect(
        yield* derive([
          issue(from, "1", { assignees: [{ login: "julius" }], updatedAt: daysAgo(5) }),
          issue(from, "2"),
          issue(from, "3", { state: { category: "closed" } }),
        ]),
      ).toEqual([
        { waitingOn: "assignee", stalledSince: daysAgo(5), pullRequest: null, reason: null },
        { waitingOn: "nobody", stalledSince: null, pullRequest: null, reason: null },
        { waitingOn: null, stalledSince: null, pullRequest: null, reason: null },
      ]);
    }),
  );

  it.effect("#754/AC-2 a running session is waited on and never stalled", () =>
    Effect.gen(function* () {
      const failing: Read = () =>
        Effect.fail(
          new IssueTrackerError({
            tracker: IssueTrackerKind.make("github"),
            operation: "getIssuePullRequests",
            reason: "failed",
            detail: "boom",
          }),
        );
      const answers = yield* derive(
        [
          issue(source(failing), "1", { updatedAt: daysAgo(9) }),
          issue(source(undefined), "2", { updatedAt: daysAgo(9) }),
          issue(source(reading({})), "3", { updatedAt: daysAgo(9) }),
        ],
        { sessions: sessions({ "1": "running", "2": "running", "3": "completed" }) },
      );
      const agent = { waitingOn: "agent", stalledSince: null, pullRequest: null, reason: null };
      expect(answers.slice(0, 2)).toEqual([agent, agent]);
      expect(answers[2]).toMatchObject({ waitingOn: "nobody", stalledSince: daysAgo(9) });
    }),
  );

  it.effect("#754/AC-3 a tracker without linked pull requests answers null without reading", () =>
    Effect.gen(function* () {
      const from = source(() => Effect.die("must not read"), false);
      expect(yield* derive([issue(from, "1")], { sessions: sessions({ "1": "running" }) })).toEqual(
        [{ waitingOn: null, stalledSince: null, pullRequest: null, reason: null }],
      );
    }),
  );

  it.effect("answers unknown, never a guess, when a read cannot settle an issue", () =>
    Effect.gen(function* () {
      const secret = "ghp_secret";
      const failed = source(() =>
        Effect.fail(
          new IssueTrackerError({
            tracker: IssueTrackerKind.make("github"),
            operation: "getIssuePullRequests",
            reason: "failed",
            detail: secret,
          }),
        ),
      );
      const died = source(() => Effect.die(new Error(secret)));
      const partial = source(() =>
        Effect.succeed([{ key: "3", pullRequests: [pull(1)], truncated: true }]),
      );
      const unbatched = source(undefined);
      const answers = yield* derive([
        issue(failed, "1"),
        issue(died, "2"),
        issue(partial, "3"),
        issue(partial, "4"),
        issue(unbatched, "5"),
      ]);
      expect(answers).toEqual(answers.map(() => ({ ...unknown, reason: expect.any(String) })));
      expect(answers.map((answer) => answer.reason).join(" ")).not.toContain(secret);

      const noSessions = sessions({}, () =>
        Effect.fail(new IssueOperationError({ operation: "linkedSessions", detail: secret })),
      );
      expect(yield* derive([issue(source(reading({})), "1")], { sessions: noSessions })).toEqual([
        { ...unknown, reason: expect.not.stringContaining(secret) },
      ]);
    }),
  );

  it.effect("lets an interrupted read interrupt rather than answer unknown", () =>
    Effect.gen(function* () {
      const exit = yield* derive([
        issue(
          source(() => Effect.interrupt),
          "1",
        ),
      ]).pipe(Effect.exit);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    }),
  );
});
