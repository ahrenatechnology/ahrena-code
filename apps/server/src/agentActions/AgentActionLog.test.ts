import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type AgentActionRecordInput,
  type IssueComment,
  IssueTrackerKind,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { IssueTrackerError } from "@t3tools/source-control-core/server/IssueTracker";

import * as IssueService from "../issue/IssueService.ts";
import {
  fakeTracker,
  issue as trackerIssue,
  makeService,
  project,
} from "../issue/IssueService.testkit.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as AgentActionLog from "./AgentActionLog.ts";

const issueRef = {
  projectId: ProjectId.make("web"),
  tracker: IssueTrackerKind.make("github"),
  scope: "acme/web",
  key: "7",
};

const input = (
  change: AgentActionRecordInput["change"],
  mode: AgentActionRecordInput["mode"] = "visible",
): AgentActionRecordInput => ({
  agent: "themis",
  runId: RunId.make("run-1"),
  threadId: ThreadId.make("thread-1"),
  mode,
  issue: issueRef,
  reason: "Triage",
  change,
});

const comment = (body: string, mode?: AgentActionRecordInput["mode"]) =>
  input({ kind: "comment", event: "opened", body }, mode);

/**
 * The real issue service over one issue on a tracker the test can also edit by hand, as a person
 * would.
 */
const fakeIssues = () => {
  const tracker = {
    labels: ["triage", "Bug"] as ReadonlyArray<string>,
    comments: [] as Array<IssueComment>,
    writes: 0,
    failWrites: false,
    /** The write lands, but the reply never arrives. */
    loseReply: false,
    editComments: true,
  };
  const down = new IssueTrackerError({
    tracker: IssueTrackerKind.make("github"),
    operation: "update",
    reason: "failed",
    detail: "The tracker is down.",
  });
  const write = (apply: () => void) =>
    Effect.suspend(() => {
      if (tracker.failWrites) return Effect.fail(down);
      tracker.writes += 1;
      apply();
      return tracker.loseReply ? Effect.fail(down) : Effect.void;
    });
  const post = (author: string, body: string) => {
    tracker.comments.push({
      id: `c${tracker.comments.length + 1}`,
      author: { login: author },
      body,
      createdAt: "2026-12-24T00:00:00.000Z",
      url: null,
    } as IssueComment);
  };
  const api = fakeTracker({
    getIssue: (request) =>
      Effect.sync(() => ({
        ...trackerIssue(request.key),
        viewer: "bot",
        labels: tracker.labels.map((name) => ({ name, color: "000000" })),
        comments: [...tracker.comments],
      })),
    update: (change) => write(() => void (tracker.labels = change.labels ?? tracker.labels)),
    comment: ({ body }) => write(() => post("bot", body)),
    editComment: ({ commentId, body }) =>
      write(() => {
        tracker.comments = tracker.comments.map((entry) =>
          entry.id === commentId ? { ...entry, body } : entry,
        );
      }),
  });
  const layer = Layer.effect(
    IssueService.IssueService,
    Effect.suspend(() =>
      makeService({
        projects: [project({ id: "web", repository: "acme/web" })],
        trackers: [
          { ...api, capabilities: { ...api.capabilities, editComments: tracker.editComments } },
        ],
      }),
    ),
  );
  return { tracker, post, layer };
};

const run = <A, E>(
  fake: ReturnType<typeof fakeIssues>,
  body: (log: AgentActionLog.AgentActionLog["Service"]) => Effect.Effect<A, E>,
) =>
  AgentActionLog.AgentActionLog.pipe(
    Effect.flatMap(body),
    Effect.provide(
      AgentActionLog.layer.pipe(
        Layer.provide(Layer.mergeAll(fake.layer, Sqlite.layerMemory, NodeCrypto.layerSecureRandom)),
      ),
    ),
  );

it.effect("AC-1: undoing a label change keeps what a person changed since", () => {
  const fake = fakeIssues();
  return run(fake, (log) =>
    Effect.gen(function* () {
      const action = yield* log.record(
        input({ kind: "labels", add: ["p1", "bug"], remove: ["triage"] }),
      );
      assert.deepStrictEqual(fake.tracker.labels, ["Bug", "p1"]);
      fake.tracker.labels = ["p1", "needs-design"];

      const undo = yield* log.undo(action.id);

      // `Bug` was already there under another case, so the action never owned it.
      assert.deepStrictEqual(fake.tracker.labels, ["needs-design", "triage"]);
      const { actions } = yield* log.list({});
      assert.deepStrictEqual(
        actions.map((row) => [row.id, row.status, row.undoes]),
        [
          [undo.id, "applied", action.id],
          [action.id, "undone", null],
        ],
      );
    }),
  );
});

it.effect("AC-2: a shadow action writes nothing until it is applied", () => {
  const fake = fakeIssues();
  return run(fake, (log) =>
    Effect.gen(function* () {
      const change = { kind: "labels", add: ["p1"], remove: [] } as const;
      const action = yield* log.record(input(change, "shadow"));
      assert.strictEqual(action.status, "proposed");
      assert.strictEqual((yield* log.dismiss(action.id)).status, "dismissed");
      const refused = yield* Effect.flip(log.apply(action.id));
      assert.include(refused.message, "dismissed");
      assert.strictEqual((yield* log.restore(action.id)).status, "proposed");
      assert.strictEqual(fake.tracker.writes, 0);

      // Two clicks at once write once.
      const attempts = yield* Effect.all(
        [Effect.result(log.apply(action.id)), Effect.result(log.apply(action.id))],
        { concurrency: 2 },
      );
      assert.deepStrictEqual(attempts.map((attempt) => attempt._tag).toSorted(), [
        "Failure",
        "Success",
      ]);
      assert.strictEqual(fake.tracker.writes, 1);
      assert.deepStrictEqual(fake.tracker.labels, ["triage", "Bug", "p1"]);

      const undo = yield* log.undo(action.id);
      assert.include((yield* Effect.flip(log.undo(undo.id))).message, "Apply the action it undid");
      assert.strictEqual((yield* log.apply(action.id)).status, "applied");
      assert.deepStrictEqual(fake.tracker.labels, ["triage", "Bug", "p1"]);
    }),
  );
});

it.effect("AC-2: a write the tracker refuses is logged as failed and can be retried", () => {
  const fake = fakeIssues();
  return run(fake, (log) =>
    Effect.gen(function* () {
      fake.tracker.failWrites = true;
      yield* Effect.flip(log.record(input({ kind: "labels", add: ["p1"], remove: [] })));
      const failed = (yield* log.list({})).actions[0]!;
      assert.strictEqual(failed.status, "failed");

      fake.tracker.failWrites = false;
      assert.strictEqual((yield* log.apply(failed.id)).status, "applied");
      assert.deepStrictEqual(fake.tracker.labels, ["triage", "Bug", "p1"]);
    }),
  );
});

it.effect("AC-3: one comment per agent, issue and event, edited in place", () => {
  const fake = fakeIssues();
  return run(fake, (log) =>
    Effect.gen(function* () {
      yield* Effect.flip(log.record(comment("x <!-- ahrena-agent-action agent=other -->")));
      const first = yield* log.record(comment("First pass"));
      // A person quoting the comment must not have their words rewritten.
      fake.post("someone", fake.tracker.comments[0]!.body);

      const second = yield* log.record(comment("Second pass"));

      assert.strictEqual(fake.tracker.comments.length, 2);
      assert.strictEqual(
        fake.tracker.comments[0]!.body,
        `Second pass\n\n<!-- ahrena-agent-action agent=themis action=${first.id} -->`,
      );
      assert.strictEqual(fake.tracker.comments[1]!.author?.login, "someone");
      assert.include(fake.tracker.comments[1]!.body, "First pass");
      assert.strictEqual(second.before, "First pass");

      assert.include((yield* Effect.flip(log.undo(first.id))).message, "newer");
      yield* log.undo(second.id);
      assert.include(fake.tracker.comments[0]!.body, "This comment was undone.");
      yield* log.record(comment("Third pass"));
      assert.strictEqual(fake.tracker.comments.length, 2);
      assert.include(fake.tracker.comments[0]!.body, `Third pass\n\n<!-- ahrena-agent-action`);
    }),
  );
});

it.effect("AC-3: a comment that landed but was logged as failed is edited, not repeated", () => {
  const fake = fakeIssues();
  return run(fake, (log) =>
    Effect.gen(function* () {
      fake.tracker.loseReply = true;
      yield* Effect.flip(log.record(comment("First pass")));
      fake.tracker.loseReply = false;

      yield* log.record(comment("Second pass"));

      assert.strictEqual(fake.tracker.comments.length, 1);
      assert.include(fake.tracker.comments[0]!.body, "Second pass");
    }),
  );
});

it.effect("AC-3: a comment is refused where a second pass would post twice", () => {
  const fake = fakeIssues();
  fake.tracker.editComments = false;
  return run(fake, (log) =>
    Effect.gen(function* () {
      yield* Effect.flip(log.record(comment("First pass")));

      assert.strictEqual(fake.tracker.writes, 0);
      assert.deepStrictEqual((yield* log.list({})).actions, []);
    }),
  );
});

it.effect("AC-4: the list pages newest first and survives a reopened database", () => {
  const fake = fakeIssues();
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const filename = `${yield* fs.makeTempDirectoryScoped()}/state.sqlite`;
    const open = <A, E>(
      body: (log: AgentActionLog.AgentActionLog["Service"]) => Effect.Effect<A, E>,
    ) =>
      AgentActionLog.AgentActionLog.pipe(
        Effect.flatMap(body),
        Effect.provide(
          AgentActionLog.layer.pipe(
            Layer.provide(Layer.mergeAll(fake.layer, NodeCrypto.layerSecureRandom)),
            Layer.provide(
              Layer.provideMerge(
                Layer.effectDiscard(runMigrations()),
                NodeSqliteClient.layer({ filename }),
              ),
            ),
          ),
        ),
      );

    const recorded = yield* open((log) =>
      Effect.forEach(["a", "b", "c"], (label) =>
        log.record(input({ kind: "labels", add: [label], remove: [] }, "shadow")),
      ),
    );

    const pages = yield* open((log) =>
      Effect.gen(function* () {
        const first = yield* log.list({ limit: 2 });
        const rest = yield* log.list({ limit: 2, cursor: first.nextCursor! });
        return [first, rest] as const;
      }),
    );

    // The clock does not move in a test, so all three share `createdAt`.
    assert.deepStrictEqual(
      pages.flatMap((page) => page.actions),
      recorded.toReversed(),
    );
    assert.strictEqual(pages[1].nextCursor, null);
  }).pipe(Effect.provide(NodeServices.layer));
});
