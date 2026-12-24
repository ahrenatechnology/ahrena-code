import { IssueTrackerKind } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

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

    const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const result = yield* listLinkedIssueThreads({
      tracker: IssueTrackerKind.make("linear"),
      host: "Linear.app",
      scope: "ENG",
      key: "ENG-7",
    }).pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) => {
        statements.push(statement.compile());
        return Effect.succeed(statement);
      }),
    );
    expect(result.threads.map((thread) => [thread.id, thread.settled, thread.archivedAt])).toEqual([
      ["archived", false, at(4)],
      ["settled", true, null],
      ["newer", false, null],
      ["older", false, null],
    ]);
    // The fork also reads each thread's subagent work; the issue lookup is the one over the issues index.
    const lookups = statements.filter(([text]) =>
      text.includes("json_each(t.payload_json, '$.issues')"),
    );
    expect(lookups).toHaveLength(1);
    const [query, params] = lookups[0]!;
    const plan = (yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${query}`,
      params,
    ))
      .map((row) => row.detail)
      .join("\n");
    expect(plan).toContain("orchestration_v2_projection_threads_issues_idx");
    expect(plan).not.toContain("TEMP B-TREE");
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

interface SubagentFixture {
  readonly id: string;
  readonly runs: ReadonlyArray<string>;
  /** Makes the thread a child of this one. */
  readonly parent?: string;
  readonly relationship?: string;
  readonly archived?: boolean;
  /** A native subagent turn item, with its status. */
  readonly nativeSubagent?: string;
  /** A provider thread's pending background task of kind subagent. */
  readonly providerTask?: boolean;
  /** A pending runtime request on the thread, of this kind (default `approval`). */
  readonly pendingRequest?: boolean;
  readonly requestKind?: string;
  /** A secret or link request card the agent left waiting on the person. */
  readonly card?: "secret_request" | "link_request";
  /** A later user-authored message in the thread, after the card. */
  readonly userMessageAfterCard?: boolean;
  /** A provider thread's pending background task, with whether only the person can end it. */
  readonly backgroundTask?: { readonly needsUserAction: boolean };
  /** An active proposed plan, on a thread in plan mode. */
  readonly proposedPlan?: boolean;
  /** An open tool call on the run: a blocking `delegate_task`, or any other tool. */
  readonly openToolCall?: { readonly toolName: string; readonly input: unknown };
}

const seedSubagentFixtures = (fixtures: ReadonlyArray<SubagentFixture>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-11-01T00:00:00.000Z";
    const later = "2026-11-02T00:00:00.000Z";
    for (const fixture of fixtures) {
      const payload = yield* encodePayload(
        fixture.parent === undefined
          ? { issues: [linearKey] }
          : {
              lineage: {
                parentThreadId: fixture.parent,
                relationshipToParent: fixture.relationship ?? "subagent",
                rootThreadId: "root",
              },
            },
      );
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, archived_at, deleted_at, payload_json
        ) VALUES (
          ${fixture.id}, 'project-1', ${fixture.id}, 'codex', 'full-access',
          ${fixture.proposedPlan === true ? "plan" : "default"},
          ${at}, ${at}, ${fixture.archived ? at : null}, NULL, ${payload}
        )
      `;
      for (const [ordinal, status] of fixture.runs.entries()) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs
            (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
          VALUES (${`${fixture.id}-${ordinal}`}, ${fixture.id}, ${ordinal}, 'codex', ${status},
            ${at}, '{}')
        `;
      }
      if (fixture.nativeSubagent !== undefined) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items
            (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
          VALUES (${`${fixture.id}-subagent`}, ${fixture.id}, ${`${fixture.id}-0`}, 1, 'subagent',
            ${fixture.nativeSubagent}, ${at}, '{}')
        `;
      }
      if (fixture.openToolCall !== undefined) {
        const item = yield* encodePayload(fixture.openToolCall);
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items
            (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
          VALUES (${`${fixture.id}-tool`}, ${fixture.id}, ${`${fixture.id}-0`}, 3, 'dynamic_tool',
            'running', ${at}, ${item})
        `;
      }
      if (fixture.providerTask === true) {
        const task = yield* encodePayload({
          pendingBackgroundTasks: [{ taskId: "task-1", kind: "subagent" }],
        });
        yield* sql`
          INSERT INTO orchestration_v2_projection_provider_threads
            (provider_thread_id, thread_id, provider, status, updated_at, payload_json)
          VALUES (${`${fixture.id}-provider`}, ${fixture.id}, 'codex', 'ready', ${at}, ${task})
        `;
      }
      if (fixture.pendingRequest === true) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_runtime_requests
            (runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json)
          VALUES (${`${fixture.id}-request`}, ${fixture.id}, 'node-1',
            ${fixture.requestKind ?? "approval"}, 'pending', ${at}, '{}')
        `;
      }
      if (fixture.card !== undefined) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items
            (turn_item_id, thread_id, run_id, node_id, ordinal, type, status, updated_at,
              payload_json)
          VALUES (${`${fixture.id}-card`}, ${fixture.id}, ${`${fixture.id}-0`}, 'node-1', 2,
            ${fixture.card}, 'waiting', ${at}, '{}')
        `;
      }
      if (fixture.userMessageAfterCard === true) {
        const message = yield* encodePayload({ createdBy: "user", text: "Here you go" });
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages
            (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at,
              payload_json)
          VALUES (${`${fixture.id}-message`}, ${fixture.id}, NULL, NULL, 'user', 0,
            ${later}, ${later}, ${message})
        `;
      }
      if (fixture.backgroundTask !== undefined) {
        const task = yield* encodePayload({
          pendingBackgroundTasks: [
            {
              taskId: "task-2",
              kind: "background_task",
              ...(fixture.backgroundTask.needsUserAction ? { needsUserAction: true } : {}),
            },
          ],
        });
        yield* sql`
          INSERT INTO orchestration_v2_projection_provider_threads
            (provider_thread_id, thread_id, provider, status, updated_at, payload_json)
          VALUES (${`${fixture.id}-background`}, ${fixture.id}, 'codex', 'ready', ${at}, ${task})
        `;
      }
      if (fixture.proposedPlan === true) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_plans
            (plan_id, thread_id, run_id, node_id, kind, status, payload_json)
          VALUES (${`${fixture.id}-plan`}, ${fixture.id}, NULL, 'node-1', 'proposed_plan',
            'active', '{}')
        `;
      }
    }
  });

it.effect(
  "#316/AC-1 #316/AC-3 #316/AC-4 reads a linked session as running, waiting or failed by its subagents, as the thread list does",
  () =>
    Effect.gen(function* () {
      yield* seedSubagentFixtures([
        { id: "native", runs: ["completed"], nativeSubagent: "running" },
        { id: "native-done", runs: ["completed"], nativeSubagent: "completed" },
        { id: "provider-task", runs: ["completed"], providerTask: true },
        { id: "delegated", runs: ["completed"] },
        { id: "delegated-child", runs: ["completed"], parent: "delegated" },
        { id: "delegated-grandchild", runs: ["running"], parent: "delegated-child" },
        { id: "child-grandchild-native", runs: ["completed"] },
        { id: "cgn-child", runs: ["completed"], parent: "child-grandchild-native" },
        {
          id: "cgn-grandchild",
          runs: ["completed"],
          parent: "cgn-child",
          nativeSubagent: "running",
        },
        { id: "ended", runs: ["completed"] },
        { id: "ended-child", runs: ["completed"], parent: "ended" },
        { id: "asking", runs: ["completed"] },
        { id: "asking-child", runs: ["running"], parent: "asking", pendingRequest: true },
        { id: "asking-and-working", runs: ["completed"] },
        { id: "aw-asking", runs: ["running"], parent: "asking-and-working", pendingRequest: true },
        { id: "aw-working", runs: ["running"], parent: "asking-and-working" },
        { id: "failed", runs: ["failed"], nativeSubagent: "running" },
        { id: "failed-child", runs: ["running"], parent: "failed" },
        { id: "archived-child", runs: ["completed"] },
        { id: "ac-child", runs: ["running"], parent: "archived-child", archived: true },
        { id: "forked-child", runs: ["completed"] },
        { id: "fc-child", runs: ["running"], parent: "forked-child", relationship: "fork" },
        // A request no person answers does not make the child ask.
        { id: "auth-refresh", runs: ["completed"] },
        {
          id: "ar-child",
          runs: ["running"],
          parent: "auth-refresh",
          pendingRequest: true,
          requestKind: "auth_refresh",
        },
        // A question the child left behind after its run ended is no longer waited on.
        { id: "asked-then-ended", runs: ["completed"] },
        { id: "ate-child", runs: ["completed"], parent: "asked-then-ended", pendingRequest: true },
        // A secret card waits while its child's run does; a link card until the person writes.
        { id: "secret-card", runs: ["completed"] },
        { id: "sc-child", runs: ["running"], parent: "secret-card", card: "secret_request" },
        { id: "link-card", runs: ["completed"] },
        { id: "lc-child", runs: ["running"], parent: "link-card", card: "link_request" },
        { id: "link-answered", runs: ["completed"] },
        {
          id: "la-child",
          runs: ["running"],
          parent: "link-answered",
          card: "link_request",
          userMessageAfterCard: true,
        },
        // A wait only the person can end outlives the child's run; one the agent ends does not.
        { id: "user-wait", runs: ["completed"] },
        {
          id: "uw-child",
          runs: ["completed"],
          parent: "user-wait",
          backgroundTask: { needsUserAction: true },
        },
        { id: "agent-wait", runs: ["completed"] },
        {
          id: "aw2-child",
          runs: ["completed"],
          parent: "agent-wait",
          backgroundTask: { needsUserAction: false },
        },
        // An open plan proposal waits on the person once the child's run has settled.
        { id: "plan-open", runs: ["completed"] },
        { id: "po-child", runs: ["completed"], parent: "plan-open", proposedPlan: true },
        { id: "plan-running", runs: ["completed"] },
        { id: "pr-child", runs: ["running"], parent: "plan-running", proposedPlan: true },
      ]);

      const result = yield* listLinkedIssueThreads(linearKey);
      expect(result.threads.map((thread) => [thread.id, thread.state]).toSorted()).toEqual(
        [
          ["native", "running"],
          ["native-done", "completed"],
          ["provider-task", "running"],
          ["delegated", "running"],
          ["child-grandchild-native", "running"],
          ["ended", "completed"],
          ["asking", "waiting"],
          ["asking-and-working", "running"],
          ["failed", "failed"],
          ["archived-child", "completed"],
          ["forked-child", "completed"],
          ["auth-refresh", "running"],
          ["asked-then-ended", "completed"],
          ["secret-card", "waiting"],
          ["link-card", "waiting"],
          ["link-answered", "running"],
          ["user-wait", "waiting"],
          ["agent-wait", "completed"],
          ["plan-open", "waiting"],
          ["plan-running", "running"],
        ].toSorted(),
      );

      const sessions = yield* IssueLinkedSessions.IssueLinkedSessions.use((port) =>
        port.list(linearKey),
      );
      expect(
        sessions.map(({ threadId, subagentWork }) => [threadId, subagentWork]).toSorted(),
      ).toEqual(
        [
          ["native", "running"],
          ["native-done", "none"],
          ["provider-task", "running"],
          ["delegated", "running"],
          ["child-grandchild-native", "running"],
          ["ended", "none"],
          ["asking", "waiting"],
          ["asking-and-working", "running"],
          ["failed", "running"],
          ["archived-child", "none"],
          ["forked-child", "none"],
          ["auth-refresh", "running"],
          ["asked-then-ended", "none"],
          ["secret-card", "waiting"],
          ["link-card", "waiting"],
          ["link-answered", "running"],
          ["user-wait", "waiting"],
          ["agent-wait", "none"],
          ["plan-open", "waiting"],
          ["plan-running", "running"],
        ].toSorted(),
      );
    }).pipe(
      Effect.provide(
        Layer.provideMerge(IssueLinkedSessions.layerSql, SqlitePersistence.layerMemory),
      ),
    ),
);

const blockingWait = { toolName: "delegate_task", input: { mode: "wait" } };

it.effect(
  "#316/AC-3 skips a delegated subagent blocked on another thread, and counts the ones below it",
  () =>
    Effect.gen(function* () {
      yield* seedSubagentFixtures([
        // Blocked on its grandchild, which asks the person: the thread list reads waiting.
        { id: "blocked-asks", runs: ["completed"] },
        { id: "ba-child", runs: ["running"], parent: "blocked-asks", openToolCall: blockingWait },
        { id: "ba-grandchild", runs: ["running"], parent: "ba-child", pendingRequest: true },
        // Blocked on a grandchild that works: still running.
        { id: "blocked-works", runs: ["completed"] },
        { id: "bw-child", runs: ["running"], parent: "blocked-works", openToolCall: blockingWait },
        { id: "bw-grandchild", runs: ["running"], parent: "bw-child" },
        // Blocked with nothing below it counts as no work.
        { id: "blocked-alone", runs: ["completed"] },
        { id: "bal-child", runs: ["running"], parent: "blocked-alone", openToolCall: blockingWait },
        // A child running another tool, or a non-blocking delegation, is working.
        { id: "other-tool", runs: ["completed"] },
        {
          id: "ot-child",
          runs: ["running"],
          parent: "other-tool",
          openToolCall: { toolName: "shell", input: {} },
        },
        { id: "other-tool-asks", runs: ["completed"] },
        {
          id: "ota-child",
          runs: ["running"],
          parent: "other-tool-asks",
          openToolCall: { toolName: "delegate_task", input: { mode: "background" } },
        },
        { id: "ota-grandchild", runs: ["running"], parent: "ota-child", pendingRequest: true },
      ]);

      const result = yield* listLinkedIssueThreads(linearKey);
      expect(result.threads.map((thread) => [thread.id, thread.state]).toSorted()).toEqual(
        [
          ["blocked-asks", "waiting"],
          ["blocked-works", "running"],
          ["blocked-alone", "completed"],
          ["other-tool", "running"],
          ["other-tool-asks", "running"],
        ].toSorted(),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "#316/AC-3 reads waiting when a subagent blocked on another thread also asks the person",
  () =>
    Effect.gen(function* () {
      yield* seedSubagentFixtures([
        // Blocked on a thread wait with nothing running below it, yet asking: waiting, not completed.
        { id: "blocked-request", runs: ["completed"] },
        {
          id: "br-child",
          runs: ["running"],
          parent: "blocked-request",
          openToolCall: blockingWait,
          pendingRequest: true,
        },
        { id: "blocked-card", runs: ["completed"] },
        {
          id: "bc-child",
          runs: ["running"],
          parent: "blocked-card",
          openToolCall: blockingWait,
          card: "link_request",
        },
      ]);

      const result = yield* listLinkedIssueThreads(linearKey);
      expect(result.threads.map((thread) => [thread.id, thread.state]).toSorted()).toEqual(
        [
          ["blocked-request", "waiting"],
          ["blocked-card", "waiting"],
        ].toSorted(),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("#754/AC-4 reads the sessions of a page of issues in one indexed lookup", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-11-01T00:00:00.000Z";
    const fixtures = [
      { id: "seven", issues: [linearKey] },
      { id: "both", issues: [linearKey, { ...linearKey, key: "ENG-8" }] },
      { id: "elsewhere", issues: [{ ...linearKey, scope: "design", key: "ENG-9" }] },
    ];
    for (const fixture of fixtures) {
      const payload = yield* encodePayload({ issues: fixture.issues });
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES (
          ${fixture.id}, 'project-1', ${fixture.id}, 'codex', 'full-access', 'default',
          ${at}, ${at}, ${payload}
        )
      `;
    }

    const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const sessions = yield* IssueLinkedSessions.IssueLinkedSessions.use((port) =>
      port.listMany(["ENG-8", "ENG-9", "ENG-7"].map((key) => ({ ...linearKey, key }))),
    ).pipe(
      Effect.provide(IssueLinkedSessions.layerSql),
      Effect.provideService(Statement.CurrentTransformer, (statement) => {
        statements.push(statement.compile());
        return Effect.succeed(statement);
      }),
    );
    expect(sessions.map((linked) => linked.map((session) => session.threadId))).toEqual([
      ["both"],
      [],
      ["both", "seven"],
    ]);
    const lookups = statements.filter(([text]) =>
      text.includes("json_each(t.payload_json, '$.issues')"),
    );
    expect(lookups).toHaveLength(1);
    const [query, params] = lookups[0]!;
    const plan = (yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${query}`,
      params,
    ))
      .map((row) => row.detail)
      .join("\n");
    expect(plan).toContain("orchestration_v2_projection_threads_issues_idx");
    expect(plan).not.toContain("TEMP B-TREE");
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
