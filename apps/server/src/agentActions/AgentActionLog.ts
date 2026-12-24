import {
  AGENT_ACTION_COMMENT_MAX_LENGTH,
  AGENT_ACTION_LABEL_LIMIT,
  AGENT_ACTION_PAGE_DEFAULT,
  AgentAction,
  AgentActionError,
  type AgentActionFailure,
  AgentActionId,
  type AgentActionListInput,
  type AgentActionListResult,
  AgentActionRecordInput,
  type AgentActionStatus,
  type IssueComment,
  type IssueDetail,
  IssueRef,
  PositiveInt,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as IssueService from "../issue/IssueService.ts";

const MARKER_PREFIX = "ahrena-agent-action";
const UNDONE_NOTE = "This comment was undone.";
/** A conversation longer than this is refused rather than read in part, which could post twice. */
const MAX_COMMENT_PAGES = 20;
/** A subscriber this far behind loses the oldest rows instead of growing the server's memory. */
const CHANGE_BUFFER = 256;

type Verb = "apply" | "dismiss" | "restore" | "undo";

const ALLOWED_FROM: Record<Verb, ReadonlyArray<AgentActionStatus>> = {
  apply: ["proposed", "undone", "failed"],
  dismiss: ["proposed"],
  restore: ["dismissed"],
  undo: ["applied"],
};

const Row = Schema.Struct({
  sequence: PositiveInt,
  id: AgentActionId,
  agent: Schema.String,
  runId: Schema.String,
  threadId: Schema.String,
  mode: Schema.String,
  status: Schema.String,
  issue: Schema.fromJsonString(IssueRef),
  issueKey: Schema.String,
  kind: Schema.String,
  event: Schema.NullOr(Schema.String),
  before: Schema.fromJsonString(Schema.Unknown),
  after: Schema.fromJsonString(Schema.Unknown),
  reason: Schema.String,
  undoes: Schema.NullOr(Schema.String),
  writtenOrder: Schema.NullOr(Schema.Number),
  createdAt: Schema.String,
});

type StoredAction = {
  readonly action: AgentAction;
  readonly sequence: number;
  readonly issueKey: string;
  /** Orders the writes this row made to the tracker; null until it first tries one. */
  readonly writtenOrder: number | null;
};

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));
const decodeAction = Schema.decodeUnknownEffect(AgentAction);
const decodeRecordInput = Schema.decodeUnknownEffect(AgentActionRecordInput);
const encodeIssue = Schema.encodeEffect(Schema.fromJsonString(IssueRef));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const storageError = (cause: unknown) =>
  new AgentActionError({
    reason: "storage",
    detail: "The agent action log could not be read or written.",
    cause,
  });

const refused = (detail: string) => new AgentActionError({ reason: "refused", detail });

/** The issue without its host, which a caller may leave out: two writes to one issue never race. */
const lockKeyOf = (issue: IssueRef) =>
  `${issue.tracker} ${issue.scope.toLowerCase()} ${issue.key.toLowerCase()}`;

const markerOf = (agent: string, id: AgentActionId) =>
  `<!-- ${MARKER_PREFIX} agent=${agent} action=${id} -->`;

const unixLines = (body: string) => body.replaceAll("\r\n", "\n");

/** A quoted or mentioned marker is not the last line, so it is not taken for ours. */
const endsWithMarker = (body: string, marker: string) =>
  unixLines(body).trimEnd().split("\n").at(-1) === marker;

const textOf = (body: string, marker: string) => {
  const text = unixLines(body).trimEnd().slice(0, -marker.length).trimEnd();
  return text === "" ? null : text.slice(0, AGENT_ACTION_COMMENT_MAX_LENGTH);
};

/** Label names as the tracker compares them. */
const labelKeys = (detail: IssueDetail) => {
  const key = (name: string) =>
    detail.capabilities.caseSensitiveLabels === true ? name : name.toLowerCase();
  /** `names` without `removed`, then with whatever of `added` it lacks. */
  const change = (
    names: ReadonlyArray<string>,
    added: ReadonlyArray<string>,
    removed: ReadonlyArray<string>,
  ) => {
    const dropped = new Set(removed.map(key));
    const next = new Map(
      names.filter((name) => !dropped.has(key(name))).map((name) => [key(name), name]),
    );
    for (const name of added) if (!next.has(key(name))) next.set(key(name), name);
    return [...next.values()];
  };
  const missing = (from: ReadonlyArray<string>, names: ReadonlyArray<string>) => {
    const present = new Set(names.map(key));
    return from.filter((name) => !present.has(key(name)));
  };
  return { change, missing };
};

type Change = (id: AgentActionId) => Effect.Effect<AgentAction, AgentActionFailure>;

export class AgentActionLog extends Context.Service<
  AgentActionLog,
  {
    /** `visible` writes to the tracker and logs it; `shadow` only logs what it would have done. */
    readonly record: (
      input: AgentActionRecordInput,
    ) => Effect.Effect<AgentAction, AgentActionFailure>;
    /** Newest first. */
    readonly list: (
      input: AgentActionListInput,
    ) => Effect.Effect<AgentActionListResult, AgentActionError>;
    readonly apply: Change;
    readonly dismiss: Change;
    readonly restore: Change;
    /** Returns the row the undo added. */
    readonly undo: Change;
    /** Rows recorded or changed from now on, one at a time. */
    readonly subscribe: () => Stream.Stream<AgentAction>;
  }
>()("ahrena-code/agentActions/AgentActionLog") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const issues = yield* IssueService.IssueService;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.sliding<AgentAction>(CHANGE_BUFFER);

  const locks = new Map<string, { readonly semaphore: Semaphore.Semaphore; holders: number }>();
  const withIssueLock = <A, E, R>(issue: IssueRef, effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const key = lockKeyOf(issue);
        const entry = locks.get(key) ?? { semaphore: Semaphore.makeUnsafe(1), holders: 0 };
        entry.holders += 1;
        locks.set(key, entry);
        return { key, entry };
      }),
      ({ entry }) => entry.semaphore.withPermits(1)(effect),
      ({ key, entry }) =>
        Effect.sync(() => {
          entry.holders -= 1;
          if (entry.holders === 0) locks.delete(key);
        }),
    );

  // ── Store ──────────────────────────────────────────────────────────
  // Untraced helpers here share the enclosing `AgentActionLog.*` span.

  const columns = sql.literal(`
    sequence, action_id AS "id", agent, run_id AS "runId", thread_id AS "threadId", mode, status,
    issue_json AS "issue", issue_key AS "issueKey", kind, event_key AS "event",
    before_json AS "before", after_json AS "after", reason, undoes,
    written_order AS "writtenOrder", created_at AS "createdAt"
  `);

  const toStored = Effect.fnUntraced(function* (rows: ReadonlyArray<unknown>) {
    const decoded = yield* decodeRows(rows);
    return yield* Effect.forEach(decoded, ({ sequence, issueKey, writtenOrder, ...row }) =>
      decodeAction(row).pipe(
        Effect.map((action): StoredAction => ({ action, sequence, issueKey, writtenOrder })),
      ),
    );
  });

  const load = Effect.fnUntraced(function* (id: AgentActionId) {
    const rows = yield* sql`SELECT ${columns} FROM agent_actions WHERE action_id = ${id}`.pipe(
      Effect.flatMap(toStored),
      Effect.mapError(storageError),
    );
    const row = rows[0];
    if (row === undefined) {
      return yield* new AgentActionError({
        reason: "not-found",
        actionId: id,
        detail: "No agent action has this id.",
      });
    }
    return row;
  });

  const insert = Effect.fnUntraced(function* (action: AgentAction, issueKey: string) {
    yield* sql`
      INSERT INTO agent_actions (
        action_id, agent, run_id, thread_id, mode, status, issue_json, issue_key, kind, event_key,
        before_json, after_json, reason, undoes, created_at
      ) VALUES (
        ${action.id}, ${action.agent}, ${action.runId}, ${action.threadId}, ${action.mode},
        ${action.status}, ${yield* encodeIssue(action.issue)}, ${issueKey}, ${action.kind},
        ${action.kind === "comment" ? action.event : null}, ${yield* encodeJson(action.before)},
        ${yield* encodeJson(action.after)}, ${action.reason}, ${action.undoes},
        ${action.createdAt}
      )
    `;
  }, Effect.mapError(storageError));

  const save = Effect.fnUntraced(function* (action: AgentAction) {
    yield* sql`
      UPDATE agent_actions SET status = ${action.status},
        before_json = ${yield* encodeJson(action.before)},
        after_json = ${yield* encodeJson(action.after)}
      WHERE action_id = ${action.id}
    `;
  }, Effect.mapError(storageError));

  const stampWrite = (id: AgentActionId) =>
    sql`
      UPDATE agent_actions
      SET written_order = (SELECT COALESCE(MAX(written_order), 0) + 1 FROM agent_actions)
      WHERE action_id = ${id}
    `.pipe(Effect.mapError(storageError));

  const publish = (action: AgentAction) => PubSub.publish(changes, action).pipe(Effect.as(action));

  /** The rows that share `action`'s comment: every non-undo row of its agent, issue and event. */
  const commentRows = (issueKey: string, agent: string, event: string) =>
    sql`
      SELECT ${columns} FROM agent_actions
      WHERE issue_key = ${issueKey} AND agent = ${agent} AND event_key = ${event}
        AND undoes IS NULL
      ORDER BY sequence
    `.pipe(Effect.flatMap(toStored), Effect.mapError(storageError));

  // ── Tracker ────────────────────────────────────────────────────────
  // Untraced helpers here share the enclosing `AgentActionLog.*` span.

  /** Reads past the cache, which would hide what a person just changed. */
  const readIssue = Effect.fnUntraced(function* (issue: IssueRef, kind: AgentAction["kind"]) {
    const detail = yield* issues.detail({ ...issue, refresh: true });
    if (!detail.writable) return yield* refused("This issue is read-only here.");
    const { capabilities } = detail;
    if (kind === "labels" && !capabilities.labels) {
      return yield* refused("This tracker cannot change labels.");
    }
    if (kind === "comment" && !(capabilities.comment && capabilities.editComments === true)) {
      return yield* refused(
        "This tracker cannot edit a comment, so a second pass would post it twice.",
      );
    }
    return detail;
  });

  const writeLabels = Effect.fnUntraced(function* (
    issue: IssueRef,
    detail: IssueDetail,
    added: ReadonlyArray<string>,
    removed: ReadonlyArray<string>,
  ) {
    const { change, missing } = labelKeys(detail);
    const before = detail.labels.map((label) => label.name);
    const after = change(before, added, removed);
    if (Math.max(before.length, after.length) > AGENT_ACTION_LABEL_LIMIT) {
      return yield* refused("This issue has too many labels to log a change to them.");
    }
    const unchanged = missing(before, after).length === 0 && missing(after, before).length === 0;
    return {
      before,
      after,
      write: unchanged ? Effect.void : issues.update({ ...issue, labels: after }),
    };
  });

  /** The viewer's own comment carrying `marker`: anyone may quote or copy one. */
  const findComment = Effect.fnUntraced(function* (
    issue: IssueRef,
    detail: IssueDetail,
    marker: string,
  ) {
    const viewer = detail.viewer?.toLowerCase();
    if (viewer === undefined || detail.commentsUnavailable === true) {
      return yield* refused("The issue's comments could not be read.");
    }
    const all: Array<IssueComment> = [...detail.comments];
    let cursor = detail.commentsCursor;
    for (let page = 0; cursor !== null; page++) {
      if (page === MAX_COMMENT_PAGES) {
        return yield* refused("This issue has too many comments to find the earlier one.");
      }
      const next = yield* issues.comments({ ...issue, cursor });
      all.push(...next.comments);
      cursor = next.nextCursor;
    }
    return all
      .filter(
        (entry) =>
          entry.author?.login.toLowerCase() === viewer && endsWithMarker(entry.body, marker),
      )
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt))[0];
  });

  const writeComment = (
    issue: IssueRef,
    existing: IssueComment | undefined,
    body: string,
  ): Effect.Effect<void, AgentActionFailure> => {
    if (existing === undefined) return issues.comment({ ...issue, body });
    if (unixLines(existing.body) === body) return Effect.void;
    return issues.editComment({ ...issue, commentId: existing.id, body });
  };

  /** Refuses a write that would replace text a later action put in the same comment. */
  const refuseSuperseded = Effect.fnUntraced(function* (
    rows: ReadonlyArray<StoredAction>,
    isLater: (other: StoredAction) => boolean,
    current: string | null,
  ) {
    const superseded = rows.some(
      (other) =>
        other.writtenOrder !== null &&
        isLater(other) &&
        // A failed write may or may not have landed; the comment says which.
        (other.action.status !== "failed" || other.action.after === current),
    );
    if (superseded) {
      return yield* refused("A newer action has since written this comment.");
    }
  });

  /**
   * Marks the row as a write in flight, writes, and settles it. The row reads `failed` until the
   * tracker answers, so a crash in between leaves evidence. An undo settles `undoing` in the same
   * transaction, so the log never holds an applied undo of an action that still reads `applied`.
   */
  const commit = Effect.fn("AgentActionLog.commit")(function* (
    action: AgentAction,
    write: Effect.Effect<void, AgentActionFailure>,
    undoing?: AgentAction,
  ) {
    yield* save({ ...action, status: "failed" });
    yield* stampWrite(action.id);
    yield* write.pipe(Effect.tapError(() => publish({ ...action, status: "failed" })));
    const applied: AgentAction = { ...action, status: "applied" };
    const settled: ReadonlyArray<AgentAction> =
      undoing === undefined ? [applied] : [applied, { ...undoing, status: "undone" }];
    yield* sql
      .withTransaction(Effect.forEach(settled, save, { discard: true }))
      .pipe(Effect.catchTags({ SqlError: (cause) => Effect.fail(storageError(cause)) }));
    yield* Effect.forEach(settled, publish, { discard: true });
    return applied;
  }, Effect.uninterruptible);

  // ── Operations ─────────────────────────────────────────────────────

  const newId = random.uuidV4().pipe(
    Effect.map((uuid) => AgentActionId.make(uuid)),
    Effect.mapError(storageError),
  );
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const record: AgentActionLog["Service"]["record"] = Effect.fn("AgentActionLog.record")(
    function* (raw) {
      const input = yield* decodeRecordInput(raw).pipe(
        Effect.mapError(() => refused("The action is not valid.")),
      );
      const { change, issue } = input;
      if (change.kind === "comment" && change.body.toLowerCase().includes(MARKER_PREFIX)) {
        return yield* refused("A comment cannot carry an agent action marker.");
      }
      if (change.kind === "labels" && change.add.length + change.remove.length === 0) {
        return yield* refused("There is no label to add or remove.");
      }
      return yield* withIssueLock(
        issue,
        Effect.gen(function* () {
          const detail = yield* readIssue(issue, change.kind);
          const ref: IssueRef = { ...issue, host: detail.host };
          const issueKey = `${detail.host.toLowerCase()} ${lockKeyOf(ref)}`;
          const id = yield* newId;
          const fields = {
            id,
            agent: input.agent,
            runId: input.runId,
            threadId: input.threadId,
            mode: input.mode,
            status: input.mode === "shadow" ? ("proposed" as const) : ("failed" as const),
            issue: ref,
            reason: input.reason,
            createdAt: yield* now,
            undoes: null,
          };

          let action: AgentAction;
          let write: Effect.Effect<void, AgentActionFailure>;
          if (change.kind === "labels") {
            const next = yield* writeLabels(ref, detail, change.add, change.remove);
            action = { ...fields, kind: "labels", before: next.before, after: next.after };
            write = next.write;
          } else {
            const rows = yield* commentRows(issueKey, input.agent, change.event);
            const marker = markerOf(input.agent, rows[0]?.action.id ?? id);
            const existing = yield* findComment(ref, detail, marker);
            action = {
              ...fields,
              kind: "comment",
              event: change.event,
              before: existing === undefined ? null : textOf(existing.body, marker),
              after: change.body,
            };
            write = writeComment(ref, existing, `${change.body}\n\n${marker}`);
          }

          yield* insert(action, issueKey);
          return input.mode === "shadow" ? yield* publish(action) : yield* commit(action, write);
        }),
      );
    },
  );

  const list: AgentActionLog["Service"]["list"] = Effect.fn("AgentActionLog.list")(
    function* (input) {
      const limit = input.limit ?? AGENT_ACTION_PAGE_DEFAULT;
      const rows = yield* sql`
        SELECT ${columns} FROM agent_actions
        ${input.cursor === undefined ? sql`` : sql`WHERE sequence < ${input.cursor}`}
        ORDER BY sequence DESC
        LIMIT ${limit + 1}
      `.pipe(NodeSqliteClient.readOnly, Effect.flatMap(toStored), Effect.mapError(storageError));
      const page = rows.slice(0, limit);
      return {
        actions: page.map((row) => row.action),
        nextCursor: rows.length > limit ? (page.at(-1)?.sequence ?? null) : null,
      };
    },
  );

  /** Runs `body` on the row as it stands once nothing else is writing to its issue. */
  const transition = Effect.fn("AgentActionLog.transition")(function* (
    verb: Verb,
    id: AgentActionId,
    body: (row: StoredAction) => Effect.Effect<AgentAction, AgentActionFailure>,
  ) {
    const found = yield* load(id);
    return yield* withIssueLock(
      found.action.issue,
      Effect.gen(function* () {
        const row = yield* load(id);
        const { status, undoes } = row.action;
        if (undoes !== null && (verb === "undo" || verb === "apply")) {
          return yield* new AgentActionError({
            reason: "invalid-transition",
            actionId: id,
            status,
            detail: "This row is an undo. Apply the action it undid instead.",
          });
        }
        if (!ALLOWED_FROM[verb].includes(status)) {
          return yield* new AgentActionError({
            reason: "invalid-transition",
            actionId: id,
            status,
            detail: `Cannot ${verb} an action that is ${status}.`,
          });
        }
        return yield* body(row);
      }),
    );
  });

  const apply: AgentActionLog["Service"]["apply"] = Effect.fn("AgentActionLog.apply")((id) =>
    transition("apply", id, (row) =>
      Effect.gen(function* () {
        const { action } = row;
        const { issue } = action;
        const detail = yield* readIssue(issue, action.kind);
        // A failed write may have landed, so a retry keeps the change it first set out to make.
        const retry = action.status === "failed";
        if (action.kind === "labels") {
          const { missing } = labelKeys(detail);
          const next = yield* writeLabels(
            issue,
            detail,
            missing(action.after, action.before),
            missing(action.before, action.after),
          );
          return yield* commit(
            retry ? action : { ...action, before: next.before, after: next.after },
            next.write,
          );
        }
        const rows = yield* commentRows(row.issueKey, action.agent, action.event);
        const marker = markerOf(action.agent, rows[0]?.action.id ?? action.id);
        const existing = yield* findComment(issue, detail, marker);
        const current = existing === undefined ? null : textOf(existing.body, marker);
        yield* refuseSuperseded(rows, (other) => other.sequence > row.sequence, current);
        return yield* commit(
          retry ? action : { ...action, before: current },
          writeComment(issue, existing, `${action.after}\n\n${marker}`),
        );
      }),
    ),
  );

  const move = (verb: "dismiss" | "restore", status: AgentActionStatus) =>
    Effect.fn(`AgentActionLog.${verb}`)((id: AgentActionId) =>
      transition(verb, id, ({ action }) => {
        const next: AgentAction = { ...action, status };
        return save(next).pipe(Effect.andThen(publish(next)));
      }),
    );

  const undo: AgentActionLog["Service"]["undo"] = Effect.fn("AgentActionLog.undo")((id) =>
    transition("undo", id, (row) =>
      Effect.gen(function* () {
        const { action } = row;
        const { issue } = action;
        const detail = yield* readIssue(issue, action.kind);
        const fields = {
          ...action,
          id: yield* newId,
          mode: "visible" as const,
          status: "failed" as const,
          createdAt: yield* now,
          undoes: action.id,
        };

        let reverse: AgentAction;
        let write: Effect.Effect<void, AgentActionFailure>;
        if (action.kind === "labels") {
          const { missing } = labelKeys(detail);
          const next = yield* writeLabels(
            issue,
            detail,
            missing(action.before, action.after),
            missing(action.after, action.before),
          );
          reverse = { ...fields, kind: "labels", before: next.before, after: next.after };
          write = next.write;
        } else {
          const rows = yield* commentRows(row.issueKey, action.agent, action.event);
          const marker = markerOf(action.agent, rows[0]?.action.id ?? action.id);
          const existing = yield* findComment(issue, detail, marker);
          const current = existing === undefined ? null : textOf(existing.body, marker);
          yield* refuseSuperseded(
            rows,
            (other) => (other.writtenOrder ?? 0) > (row.writtenOrder ?? 0),
            current,
          );
          reverse = {
            ...fields,
            kind: "comment",
            event: action.event,
            before: current,
            after: UNDONE_NOTE,
          };
          // A comment a person deleted stays deleted.
          write =
            existing === undefined
              ? Effect.void
              : writeComment(issue, existing, `${UNDONE_NOTE}\n\n${marker}`);
        }

        yield* insert(reverse, row.issueKey);
        return yield* commit(reverse, write, action);
      }),
    ),
  );

  return AgentActionLog.of({
    record,
    list,
    apply,
    dismiss: move("dismiss", "dismissed"),
    restore: move("restore", "proposed"),
    undo,
    subscribe: () => Stream.fromPubSub(changes),
  });
});

export const layer = Layer.effect(AgentActionLog, make);
