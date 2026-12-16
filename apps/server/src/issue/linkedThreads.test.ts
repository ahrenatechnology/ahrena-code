import { IssueTrackerKind } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as IssueLinkedSessions from "./IssueLinkedSessions.ts";
import { listLinkedIssueThreads } from "./linkedThreads.ts";

const encodePayload = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.effect("finds every thread linked to exactly one issue, newest activity first", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = (day: number) => `2026-11-0${day}T00:00:00.000Z`;
    const issue = { tracker: "linear", host: "linear.app", scope: "eng", key: "ENG-7" };
    const fixtures = [
      { id: "older", day: 1, issues: [issue] },
      { id: "newer", day: 2, issues: [{ ...issue, key: "ENG-8" }, issue] },
      { id: "settled", day: 3, issues: [issue], payload: { settledOverride: "settled" } },
      { id: "archived", day: 4, issues: [issue], archived: true },
      { id: "deleted", day: 5, issues: [issue], deleted: true },
      { id: "side-chat", day: 5, issues: [issue], payload: { lineage: { sideChat: true } } },
      { id: "other-key", day: 5, issues: [{ ...issue, key: "ENG-70" }] },
      { id: "other-scope", day: 5, issues: [{ ...issue, scope: "design" }] },
      { id: "other-tracker", day: 5, issues: [{ ...issue, tracker: "github" }] },
      { id: "unlinked", day: 5, issues: [] },
    ];
    for (const fixture of fixtures) {
      const payload = yield* encodePayload({ ...fixture.payload, issues: fixture.issues });
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, archived_at, deleted_at, payload_json
        ) VALUES (
          ${fixture.id}, 'project-1', ${fixture.id}, 'codex', 'full-access', 'default',
          ${at(1)}, ${at(fixture.day)}, ${fixture.archived ? at(fixture.day) : null},
          ${fixture.deleted ? at(fixture.day) : null}, ${payload}
        )
      `;
    }

    const result = yield* listLinkedIssueThreads({
      tracker: IssueTrackerKind.make("linear"),
      host: "Linear.app",
      scope: "ENG",
      key: "ENG-7",
    });
    expect(result.threads.map((thread) => [thread.id, thread.settled, thread.archivedAt])).toEqual([
      ["archived", false, at(4)],
      ["settled", true, null],
      ["newer", false, null],
      ["older", false, null],
    ]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const linearKey = {
  tracker: IssueTrackerKind.make("linear"),
  host: "linear.app",
  scope: "eng",
  key: "ENG-7",
};

it.effect(
  "#256/AC-1 #256/AC-2 #256/AC-3 #256/AC-4 reads each linked session's state and pull requests, active first",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = (day: number) => `2026-11-0${day}T00:00:00.000Z`;
      const pullRequest = (number: number, source: string) => ({
        host: "github.com",
        repository: "ahrenatechnology/ahrena-code",
        number,
        url: `https://github.com/ahrenatechnology/ahrena-code/pull/${number}`,
        source,
        linkedAt: at(4),
        snapshot: {
          state: "open",
          title: `Pull request ${number}`,
          headBranch: "feat/x",
          baseBranch: "main",
          isDraft: false,
          updatedAt: at(4),
          syncedAt: at(4),
          additions: 12,
        },
        stack: { kind: "native", id: "s1", number, url: "https://x", base: "main", layers: [] },
        watch: {
          startedAt: at(4),
          headSha: null,
          failedChecks: ["lint"],
          passed: false,
          remarksThrough: at(4),
          remarkIds: [],
          conflicting: false,
          wakes: 0,
        },
        repositoryWebUrl: "https://github.com/ahrenatechnology/ahrena-code",
      });
      const fixtures = [
        { id: "running-early", day: 1, runs: ["running"] },
        { id: "waiting", day: 2, runs: ["waiting"] },
        { id: "failed", day: 3, runs: ["failed"] },
        {
          id: "completed-late",
          day: 4,
          runs: ["failed", "completed"],
          pullRequests: [pullRequest(301, "agent"), pullRequest(302, "stack-dismissed")],
        },
        { id: "never-run", day: 0, runs: [] },
        { id: "unlinked", day: 6, runs: ["running"], issues: [] },
        {
          id: "other-issue",
          day: 6,
          runs: ["running"],
          issues: [{ ...linearKey, key: "ENG-8" }],
        },
      ];
      for (const fixture of fixtures) {
        const payload = yield* encodePayload({
          issues: fixture.issues ?? [linearKey],
          pullRequests: fixture.pullRequests ?? [],
        });
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, archived_at, deleted_at, payload_json
          ) VALUES (
            ${fixture.id}, 'project-1', ${fixture.id}, 'codex', 'full-access', 'default',
            ${at(1)}, ${at(fixture.day + 1)}, NULL, NULL, ${payload}
          )
        `;
        for (const [ordinal, status] of fixture.runs.entries()) {
          yield* sql`
            INSERT INTO orchestration_v2_projection_runs
              (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
            VALUES (${`${fixture.id}-${ordinal}`}, ${fixture.id}, ${ordinal}, 'codex', ${status},
              ${at(1)}, '{}')
          `;
        }
      }

      const result = yield* listLinkedIssueThreads(linearKey);
      expect(
        result.threads.map((thread) => [thread.id, thread.state, thread.pullRequests]),
      ).toEqual([
        ["waiting", "waiting", []],
        ["running-early", "running", []],
        [
          "completed-late",
          "completed",
          // What an issue view lists, not the whole link: no watch, stack or full snapshot.
          [
            {
              host: "github.com",
              repository: "ahrenatechnology/ahrena-code",
              number: 301,
              url: "https://github.com/ahrenatechnology/ahrena-code/pull/301",
              snapshot: { state: "open", title: "Pull request 301" },
            },
          ],
        ],
        ["failed", "failed", []],
        ["never-run", "completed", []],
      ]);

      const sessions = yield* IssueLinkedSessions.IssueLinkedSessions.use((port) =>
        port.list(linearKey),
      );
      expect(
        sessions.map(({ threadId, latestRunStatus }) => [threadId, latestRunStatus]).toSorted(),
      ).toEqual([
        ["completed-late", "completed"],
        ["failed", "failed"],
        ["never-run", null],
        ["running-early", "running"],
        ["waiting", "waiting"],
      ]);
    }).pipe(
      Effect.provide(
        Layer.provideMerge(IssueLinkedSessions.layerSql, SqlitePersistence.layerMemory),
      ),
    ),
);
