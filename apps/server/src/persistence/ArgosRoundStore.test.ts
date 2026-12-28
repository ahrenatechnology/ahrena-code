import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { ArgosRoundStore } from "../argosRounds/ArgosRoundStore.ts";
import * as ArgosRounds from "../argosRounds/ArgosRounds.ts";
import type { ArgosRound } from "../argosRounds/roundBudget.ts";
import * as ArgosRoundStoreSql from "./ArgosRoundStore.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const key = { repository: "me/app", branch: "feat/1" };
const round = (n: number, reviewedAt = `2026-12-26T00:00:0${n}.000Z`): ArgosRound => ({
  headSha: `h${n}`,
  verdict: "request-changes",
  findings: [
    {
      severity: "blocking",
      file: "src/a.ts",
      line: 3,
      condition: "promises.md 1",
      problem: "a promessa não é aguardada",
      correction: "await it",
    },
  ],
  source: "workflow",
  reviewedAt,
});

const layer = () =>
  ArgosRoundStoreSql.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

it.effect("#704/AC-8 a head saved again keeps its first date and takes the new verdict", () =>
  Effect.gen(function* () {
    const store = yield* ArgosRoundStore;
    yield* store.saveRound(key, round(1));
    const again: ArgosRound = {
      ...round(1, "2026-12-26T09:00:00.000Z"),
      verdict: "approve",
      findings: [],
      source: "codex",
    };
    yield* store.saveRound(key, again);

    assert.deepStrictEqual(yield* store.load(key), {
      rounds: [{ ...again, reviewedAt: round(1).reviewedAt }],
      resets: [],
    });
  }).pipe(Effect.provide(layer())),
);

it.effect(
  "#807/AC-2 every verdict saved on a head stays in the log, before and after a reset",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ArgosRoundStore;
      yield* store.saveRound(key, round(1));
      yield* store.saveRound(key, { ...round(1), verdict: "approve", findings: [] });
      yield* store.saveReset(key, { resetAt: "2026-12-26T01:00:00.000Z", resetBy: "a person" });
      yield* store.saveRound(key, round(1, "2026-12-26T02:00:00.000Z"));

      const logged = yield* sql<{ readonly verdict: string; readonly reviewedAt: string }>`
      SELECT verdict, reviewed_at AS "reviewedAt" FROM argos_round_verdicts ORDER BY id
    `;
      assert.deepStrictEqual(logged, [
        { verdict: "request-changes", reviewedAt: round(1).reviewedAt },
        { verdict: "approve", reviewedAt: round(1).reviewedAt },
        { verdict: "request-changes", reviewedAt: "2026-12-26T02:00:00.000Z" },
      ]);
      assert.deepStrictEqual((yield* store.load(key)).rounds, [
        round(1, "2026-12-26T02:00:00.000Z"),
      ]);
    }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 a head reviewed again after a reset takes its new date", () =>
  Effect.gen(function* () {
    const store = yield* ArgosRoundStore;
    yield* store.saveRound(key, round(1));
    yield* store.saveReset(key, { resetAt: "2026-12-26T01:00:00.000Z", resetBy: "a person" });
    yield* store.saveRound(key, round(1, "2026-12-26T02:00:00.000Z"));

    assert.strictEqual((yield* store.load(key)).rounds[0]?.reviewedAt, "2026-12-26T02:00:00.000Z");
  }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 every reset is kept and loaded", () =>
  Effect.gen(function* () {
    const store = yield* ArgosRoundStore;
    const resets = [
      { resetAt: "2026-12-26T01:00:00.000Z", resetBy: "a person" },
      { resetAt: "2026-12-26T02:00:00.000Z", resetBy: "another person" },
    ];
    for (const reset of resets) yield* store.saveReset(key, reset);

    assert.deepStrictEqual((yield* store.load(key)).resets, resets);
  }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 a budget loads only its own repository and branch", () =>
  Effect.gen(function* () {
    const store = yield* ArgosRoundStore;
    yield* store.saveRound(key, round(1));
    yield* store.saveReset(key, { resetAt: "2026-12-26T01:00:00.000Z", resetBy: "a person" });

    for (const other of [
      { ...key, branch: "feat/2" },
      { ...key, repository: "me/other" },
    ]) {
      assert.deepStrictEqual(yield* store.load(other), { rounds: [], resets: [] });
    }
  }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 a decision saves the round it names, or nothing", () =>
  Effect.gen(function* () {
    const store = yield* ArgosRoundStore;
    assert.strictEqual(
      yield* store.transact(key, (record) => ({ result: record.rounds.length })),
      0,
    );
    assert.strictEqual(
      yield* store.transact(key, () => ({ result: "saved", save: round(1) })),
      "saved",
    );

    assert.deepStrictEqual((yield* store.load(key)).rounds, [round(1)]);
  }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 two connections deciding at once store no fourth head", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "argos-rounds-" });
    const dbPath = path.join(directory, "state.sqlite");
    const connect = Effect.map(
      Layer.build(
        Layer.fresh(
          ArgosRoundStoreSql.layer.pipe(Layer.provide(SqlitePersistence.layerFromPath(dbPath))),
        ),
      ),
      (context) => ArgosRoundStore.pipe(Effect.provide(context)),
    ).pipe(Effect.flatten);
    const stores = [yield* connect, yield* connect];

    const saved = yield* Effect.forEach(
      [1, 2, 3, 4, 5, 6],
      (n) =>
        stores[n % 2]!.transact(key, (record) =>
          record.rounds.length < 3 ? { result: true, save: round(n) } : { result: false },
        ),
      { concurrency: "unbounded" },
    );

    assert.strictEqual(saved.filter(Boolean).length, 3);
    assert.strictEqual((yield* stores[0]!.load(key)).rounds.length, 3);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("#704/AC-8 the budget survives in the database and hides the database's own error", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rounds = yield* ArgosRounds.ArgosRounds;
    for (const n of [1, 2, 3]) {
      yield* TestClock.adjust("1 second");
      yield* rounds.publish({ ...key, ...round(n) });
    }
    assert.isFalse((yield* rounds.claim({ ...key, headSha: "h4", source: "codex" })).granted);

    yield* sql`DROP VIEW argos_rounds`;
    const error = yield* Effect.flip(rounds.status(key));
    assert.match(String(error.cause), /^correlation id [0-9a-z]+$/);
    assert.notInclude(`${error.message} ${String(error.cause)}`, "argos_rounds");
  }).pipe(Effect.provide(ArgosRounds.layer.pipe(Layer.provideMerge(layer())))),
);
