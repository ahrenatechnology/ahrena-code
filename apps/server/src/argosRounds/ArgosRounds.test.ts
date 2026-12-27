import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { ArgosRoundStore, ArgosRoundStoreError } from "./ArgosRoundStore.ts";
import { inMemoryRoundStore } from "./ArgosRoundStore.testkit.ts";
import * as ArgosRounds from "./ArgosRounds.ts";
import type { Finding } from "./finding.ts";

const key = { repository: "me/app", branch: "feat/1" };
const head = (n: number) => ({ ...key, headSha: `h${n}`, source: "workflow" });
const finding = (severity: Finding["severity"]): Finding => ({
  severity,
  file: "src/a.ts",
  line: 3,
  condition: "promises.md 1",
  problem: "a promessa não é aguardada",
  correction: "await it",
});
const open = [finding("blocking"), finding("deferrable")];

const layer = () =>
  ArgosRounds.layer.pipe(Layer.provide(Layer.sync(ArgosRoundStore, () => inMemoryRoundStore())));

/** Claim a head and publish its verdict, a second apart from what came before. */
const reviewed = Effect.fnUntraced(function* (n: number) {
  const rounds = yield* ArgosRounds.ArgosRounds;
  yield* TestClock.adjust("1 second");
  const grant = yield* rounds.claim(head(n));
  yield* rounds.publish({ ...head(n), verdict: "request-changes", findings: open });
  return grant;
});

it.effect("#704/AC-8 three heads are rounds 1 to 3, and a head asked again is no new round", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    const judged = { verdict: "request-changes" as const, findings: open };
    assert.deepStrictEqual(yield* reviewed(1), { granted: true, round: 1 });
    assert.deepStrictEqual(yield* reviewed(1), { granted: true, round: 1, reviewed: judged });
    assert.deepStrictEqual(yield* reviewed(2), { granted: true, round: 2 });
    assert.deepStrictEqual(yield* reviewed(3), { granted: true, round: 3 });
    assert.deepStrictEqual(yield* rounds.claim(head(1)), {
      granted: true,
      round: 1,
      reviewed: judged,
    });
    const status = yield* rounds.status(key);
    assert.deepStrictEqual([status.used, status.max, status.heads], [3, 3, ["h1", "h2", "h3"]]);
    assert.strictEqual(status.lastVerdict?.headSha, "h3");
  }).pipe(Effect.provide(layer())),
);

it.effect(
  "#834/AC-3 a claim on a head already judged returns its verdict and counts no round",
  () =>
    Effect.gen(function* () {
      const rounds = yield* ArgosRounds.ArgosRounds;
      for (const n of [1, 2, 3]) yield* reviewed(n);
      // The budget is spent, and a head it already judged still gets its verdict back.
      const again = yield* rounds.claim({ ...head(2), source: "codex" });
      assert.deepStrictEqual(again, {
        granted: true,
        round: 2,
        reviewed: { verdict: "request-changes", findings: open },
      });
      assert.strictEqual((yield* rounds.status(key)).used, 3);
    }).pipe(Effect.provide(layer())),
);

it.effect("#834/AC-3 a head claimed but not yet published carries no verdict", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    yield* reviewed(1);
    yield* rounds.claim(head(2));
    assert.deepStrictEqual(yield* rounds.claim({ ...head(2), source: "codex" }), {
      granted: true,
      round: 2,
    });
  }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 the fourth head is refused with the open findings, on claim and publish", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    for (const n of [1, 2, 3]) yield* reviewed(n);
    const refused = {
      granted: false as const,
      lastHeadSha: "h3",
      openFindings: [finding("blocking")],
    };
    assert.deepStrictEqual(yield* rounds.claim(head(4)), refused);
    assert.deepStrictEqual(
      yield* rounds.publish({ ...head(4), verdict: "approve", findings: [] }),
      refused,
    );
    assert.strictEqual((yield* rounds.status(key)).used, 3);
  }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 a person's reset makes the next head round 1", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    for (const n of [1, 2, 3]) yield* reviewed(n);
    yield* TestClock.adjust("1 second");
    yield* rounds.reset({ ...key, by: "a person" });
    assert.strictEqual((yield* rounds.status(key)).used, 0);
    assert.deepStrictEqual(yield* reviewed(4), { granted: true, round: 1 });
  }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 two new heads asking at once for the last round get one grant", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    for (const n of [1, 2]) yield* reviewed(n);
    const grants = yield* Effect.all([rounds.claim(head(3)), rounds.claim(head(4))], {
      concurrency: "unbounded",
    });
    assert.deepStrictEqual(
      grants.map((grant) => grant.granted),
      [true, false],
    );
  }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 a claim released unpublished gives its round back", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    for (const n of [1, 2]) yield* reviewed(n);
    yield* rounds.claim(head(3));
    yield* rounds.release(head(3));
    assert.deepStrictEqual(yield* rounds.claim(head(4)), { granted: true, round: 3 });
  }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 a claim not published within an hour stops counting", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    for (const n of [1, 2]) yield* reviewed(n);
    yield* rounds.claim(head(3));
    yield* TestClock.adjust("59 minutes");
    assert.isFalse((yield* rounds.claim(head(4))).granted);
    yield* TestClock.adjust("1 minute");
    assert.deepStrictEqual(yield* rounds.claim(head(4)), { granted: true, round: 3 });
  }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 one repository under two spellings has one budget", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    for (const n of [1, 2, 3]) yield* reviewed(n);
    const grant = yield* rounds.claim({ ...head(4), repository: "Me/App.git" });
    assert.isFalse(grant.granted);
  }).pipe(Effect.provide(layer())),
);

it.effect("#704/AC-8 two processes on one store never save a fourth head", () =>
  Effect.gen(function* () {
    const store = inMemoryRoundStore();
    const process = ArgosRounds.ArgosRounds.pipe(
      Effect.provide(
        Layer.fresh(ArgosRounds.layer).pipe(Layer.provide(Layer.succeed(ArgosRoundStore, store))),
      ),
    );
    const first = yield* process;
    const second = yield* process;
    for (const n of [1, 2]) {
      yield* TestClock.adjust("1 second");
      yield* first.publish({ ...head(n), verdict: "approve", findings: [] });
    }
    yield* TestClock.adjust("1 second");
    // Each process holds its own claim, so both may review.
    yield* first.claim(head(3));
    yield* second.claim(head(4));
    const grants = yield* Effect.all(
      [
        first.publish({ ...head(3), verdict: "approve", findings: [] }),
        second.publish({ ...head(4), verdict: "approve", findings: [] }),
      ],
      { concurrency: "unbounded" },
    );
    assert.deepStrictEqual(grants.map((grant) => grant.granted).toSorted(), [false, true]);
    assert.strictEqual((yield* first.status(key)).used, 3);
  }),
);

const broken = (operation: string) =>
  Effect.fail(
    new ArgosRoundStoreError({ operation, cause: new Error("SQLITE_ERROR near /srv/db") }),
  );

it.effect("#704/AC-8 a store failure reaches the caller without the store's own text", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    const failed = [
      yield* Effect.flip(rounds.claim(head(1))),
      yield* Effect.flip(rounds.publish({ ...head(1), verdict: "approve", findings: [] })),
      yield* Effect.flip(rounds.reset({ ...key, by: "a person" })),
      yield* Effect.flip(rounds.status(key)),
    ];
    for (const error of failed) {
      assert.match(String(error.cause), /^correlation id [0-9a-z]+$/);
      assert.notInclude(`${error.message} ${String(error.cause)}`, "SQLITE_ERROR");
    }
  }).pipe(
    Effect.provide(
      ArgosRounds.layer.pipe(
        Layer.provide(
          Layer.succeed(ArgosRoundStore, {
            load: () => broken("load"),
            saveRound: () => broken("save a round of"),
            saveReset: () => broken("reset"),
            transact: () => broken("decide on"),
          }),
        ),
      ),
    ),
  ),
);
