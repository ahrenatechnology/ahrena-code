// The Argos round budgets in the server's database.
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import {
  ArgosRoundStore,
  ArgosRoundStoreError,
  type BudgetDecision,
  type BudgetKey,
} from "../argosRounds/ArgosRoundStore.ts";
import { Finding } from "../argosRounds/finding.ts";
import { ArgosRound, type BudgetRecord, type RoundReset } from "../argosRounds/roundBudget.ts";

const Key = Schema.Struct({ repository: Schema.String, branch: Schema.String });
const RoundRow = Schema.Struct({
  ...ArgosRound.fields,
  findings: Schema.fromJsonString(Schema.Array(Finding)),
});
const ResetRow = Schema.Struct({ resetAt: Schema.String, resetBy: Schema.String });

const failedTo = (operation: string) =>
  Effect.mapError((cause: unknown) => new ArgosRoundStoreError({ operation, cause }));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const roundRows = SqlSchema.findAll({
    Request: Key,
    Result: RoundRow,
    execute: ({ repository, branch }) => sql`
      SELECT
        head_sha AS "headSha",
        verdict,
        findings_json AS "findings",
        source,
        reviewed_at AS "reviewedAt"
      FROM argos_rounds
      WHERE repository = ${repository} AND branch = ${branch}
      ORDER BY reviewed_at, head_sha
    `,
  });

  const resetRows = SqlSchema.findAll({
    Request: Key,
    Result: ResetRow,
    execute: ({ repository, branch }) => sql`
      SELECT reset_at AS "resetAt", reset_by AS "resetBy"
      FROM argos_round_resets
      WHERE repository = ${repository} AND branch = ${branch}
      ORDER BY reset_at
    `,
  });

  // Every save appends a verdict. A head keeps the date it first had in the current budget; a
  // verdict from before the latest reset counts for nothing, so reviewing its head again dates it anew.
  const appendVerdict = SqlSchema.void({
    Request: Schema.Struct({ ...Key.fields, ...RoundRow.fields }),
    execute: (row) => sql`
      INSERT INTO argos_round_verdicts (
        repository, branch, head_sha, verdict, findings_json, source, reviewed_at
      ) VALUES (
        ${row.repository}, ${row.branch}, ${row.headSha}, ${row.verdict}, ${row.findings},
        ${row.source},
        COALESCE(
          (
            SELECT rounds.reviewed_at FROM argos_rounds AS rounds
            WHERE rounds.repository = ${row.repository}
              AND rounds.branch = ${row.branch}
              AND rounds.head_sha = ${row.headSha}
              AND NOT EXISTS (
                SELECT 1 FROM argos_round_resets AS resets
                WHERE resets.repository = rounds.repository
                  AND resets.branch = rounds.branch
                  AND resets.reset_at >= rounds.reviewed_at
              )
          ),
          ${row.reviewedAt}
        )
      )
    `,
  });

  const read = Effect.fnUntraced(function* (key: BudgetKey) {
    const record: BudgetRecord = { rounds: yield* roundRows(key), resets: yield* resetRows(key) };
    return record;
  });
  const write = ({ repository, branch }: BudgetKey, round: ArgosRound) =>
    appendVerdict({ repository, branch, ...round });

  return ArgosRoundStore.of({
    // One transaction, so the rounds and the resets are of the same moment.
    load: Effect.fn("ArgosRoundStore.load")(function* (key: BudgetKey) {
      return yield* sql
        .withTransaction(read(key))
        .pipe(NodeSqliteClient.readOnly, failedTo("load"));
    }),
    saveRound: Effect.fn("ArgosRoundStore.saveRound")(function* (
      key: BudgetKey,
      round: ArgosRound,
    ) {
      yield* write(key, round).pipe(failedTo("save a round of"));
    }),
    // The client opens a write transaction with BEGIN IMMEDIATE: the write lock is held from
    // the read on, so another connection waits and then reads what this one saved.
    transact: Effect.fn("ArgosRoundStore.transact")(function* <A>(
      key: BudgetKey,
      decide: (record: BudgetRecord) => BudgetDecision<A>,
    ) {
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const { result, save } = decide(yield* read(key));
            if (save !== undefined) yield* write(key, save);
            return result;
          }),
        )
        .pipe(failedTo("decide on"));
    }),
    saveReset: Effect.fn("ArgosRoundStore.saveReset")(function* (
      { repository, branch }: BudgetKey,
      { resetAt, resetBy }: RoundReset,
    ) {
      yield* sql`
        INSERT INTO argos_round_resets (repository, branch, reset_at, reset_by)
        VALUES (${repository}, ${branch}, ${resetAt}, ${resetBy})
      `.pipe(failedTo("reset"));
    }),
  });
});

export const layer = Layer.effect(ArgosRoundStore, make);
