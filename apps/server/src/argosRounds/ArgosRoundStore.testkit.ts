// The in-memory stand-in for the store port, for the tests of what consumes the budget.
import * as Effect from "effect/Effect";

import { ArgosRoundStore, type BudgetKey } from "./ArgosRoundStore.ts";
import type { ArgosRound, BudgetRecord } from "./roundBudget.ts";

export const inMemoryRoundStore = () => {
  const records = new Map<string, BudgetRecord>();
  const at = (key: BudgetKey) => `${key.repository}\n${key.branch}`;
  const read = (key: BudgetKey): BudgetRecord => records.get(at(key)) ?? { rounds: [], resets: [] };
  const upsert = (key: BudgetKey, round: ArgosRound) => {
    const { rounds, resets } = read(key);
    const first = rounds.find(
      (known) =>
        known.headSha === round.headSha &&
        !resets.some((reset) => reset.resetAt >= known.reviewedAt),
    );
    records.set(at(key), {
      rounds: [
        ...rounds.filter((known) => known.headSha !== round.headSha),
        first === undefined ? round : { ...round, reviewedAt: first.reviewedAt },
      ],
      resets,
    });
  };
  return ArgosRoundStore.of({
    // Yields, as a real read does, so concurrent callers interleave.
    load: (key) =>
      Effect.andThen(
        Effect.yieldNow,
        Effect.sync(() => read(key)),
      ),
    saveRound: (key, round) => Effect.sync(() => upsert(key, round)),
    // Decides and saves in one synchronous step, which is what makes it atomic here.
    transact: (key, decide) =>
      Effect.andThen(
        Effect.yieldNow,
        Effect.sync(() => {
          const { result, save } = decide(read(key));
          if (save !== undefined) upsert(key, save);
          return result;
        }),
      ),
    saveReset: (key, reset) =>
      Effect.sync(() => {
        const { rounds, resets } = read(key);
        records.set(at(key), { rounds, resets: [...resets, reset] });
      }),
  });
};
